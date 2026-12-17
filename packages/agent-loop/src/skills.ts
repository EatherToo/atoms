import { parseDocument } from 'yaml';
import { assertJson, jsonData, SDKError } from './contracts.js';
import type { AgentTool, JsonValue, Message, ToolContext, ToolResult } from './contracts.js';
import type { SessionExtension, SessionServices } from './session.js';
import { eventObject } from './journal.js';
import { defineTool } from './tools.js';

export interface SkillMetadata { name: string; description: string; compatibility?: string; license?: string; metadata?: JsonValue; 'allowed-tools'?: string }
export interface SkillDescriptor { id: string; name: string; description: string; sourceId: string }
export interface SkillSnapshot {
  snapshotId: string; skillId: string; contentHash: string; metadata: SkillMetadata;
  instructions: string; files: Record<string, string>;
}
export interface SkillSource {
  id: string;
  discover(signal?: AbortSignal): Promise<SkillDescriptor[]>;
  snapshot(id: string, signal?: AbortSignal): Promise<SkillSnapshot>;
}
export interface SkillScriptExecutor {
  execute(snapshot: SkillSnapshot, path: string, args: readonly string[], context: ToolContext): Promise<ToolResult>;
}
export function parseSkill(text: string): { metadata: SkillMetadata; instructions: string } {
  if (new TextEncoder().encode(text).length > 65_536) throw new SDKError('SKILL_LIMIT', 'SKILL.md exceeds 64 KiB');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match) throw new SDKError('INVALID_SKILL', 'SKILL.md requires YAML frontmatter');
  const doc = parseDocument(match[1]!, { uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) throw new SDKError('INVALID_SKILL', 'Invalid or unsupported YAML');
  let metadata: unknown;
  try { metadata = doc.toJS({ maxAliasCount: 0 }); assertJson(metadata, 16_384); }
  catch { throw new SDKError('INVALID_SKILL', 'Unsafe YAML metadata'); }
  if (!metadata || Array.isArray(metadata) || typeof metadata !== 'object') throw new SDKError('INVALID_SKILL', 'Invalid skill metadata');
  const value = metadata as Record<string, JsonValue>;
  if (typeof value.name !== 'string' || value.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name) ||
      typeof value.description !== 'string' || !value.description.trim() || value.description.length > 1024) {
    throw new SDKError('INVALID_SKILL', 'Invalid skill name or description');
  }
  for (const key of ['compatibility', 'license', 'allowed-tools']) if (value[key] !== undefined && typeof value[key] !== 'string') throw new SDKError('INVALID_SKILL', `Invalid ${key}`);
  return { metadata: metadata as unknown as SkillMetadata, instructions: match[2]!.trim() };
}
export function safeSkillPath(path: string): string {
  if (!path || path.includes('\\') || path.includes('\0') || path.includes(':') || path.startsWith('/') || path.split('/').some(p => p === '..' || p === '.' || p === '')) {
    throw new SDKError('SKILL_RESOURCE_OUT_OF_BOUNDS', 'Skill resource must be a package-relative path');
  }
  return path;
}
export async function hashText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function snapshotSkill(skillId: string, files: Record<string, string>): Promise<SkillSnapshot> {
  if (Object.keys(files).length > 500) throw new SDKError('SKILL_LIMIT', 'Too many package files');
  let size = 0;
  for (const [path, text] of Object.entries(files)) {
    safeSkillPath(path);
    if (typeof text !== 'string') throw new SDKError('INVALID_SKILL', 'Text skill package required');
    size += new TextEncoder().encode(text).length;
  }
  if (size > 2 * 1024 * 1024) throw new SDKError('SKILL_LIMIT', 'Skill package exceeds 2 MiB');
  if (!files['SKILL.md']) throw new SDKError('INVALID_SKILL', 'Missing SKILL.md');
  const parsed = parseSkill(files['SKILL.md']);
  if (parsed.metadata.name !== skillId.split('/').at(-1)) throw new SDKError('INVALID_SKILL', 'Skill name must match package directory');
  const contentHash = await hashText(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))));
  return { ...parsed, skillId, contentHash, snapshotId: `${skillId}@${contentHash}`, files: structuredClone(files) };
}
export function createMemorySkillSource(id: string, initial: Record<string, Record<string, string>>): SkillSource & { set(name: string, files: Record<string, string>): void } {
  const packages = new Map(Object.entries(structuredClone(initial)));
  return {
    id,
    set(name, files) { packages.set(name, structuredClone(files)); },
    async discover(signal) {
      signal?.throwIfAborted();
      return [...packages].map(([name, files]) => {
        const { metadata } = parseSkill(files['SKILL.md'] ?? '');
        return { id: `${id}/${name}`, sourceId: id, name: metadata.name, description: metadata.description };
      });
    },
    async snapshot(skillId, signal) {
      signal?.throwIfAborted();
      const files = packages.get(skillId.slice(id.length + 1));
      if (!skillId.startsWith(`${id}/`) || !files) throw new SDKError('SKILL_NOT_FOUND', `Unknown skill: ${skillId}`);
      return snapshotSkill(skillId, files);
    }
  };
}

const inputSchema = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
export class SkillManager implements SessionExtension {
  private active = new Map<string, SkillSnapshot>();
  private services?: SessionServices;
  constructor(private sources: readonly SkillSource[], private executor?: SkillScriptExecutor) {
    if (new Set(sources.map(s => s.id)).size !== sources.length) throw new SDKError('DUPLICATE_SOURCE', 'Duplicate skill source');
  }
  async setup(services: SessionServices): Promise<void> {
    this.services = services;
    for (const event of services.history()) {
      if (event.type !== 'skill.activated') continue;
      const p = eventObject(event.payload);
      const snapshot = p.snapshot as unknown as SkillSnapshot;
      const verified = await snapshotSkill(snapshot.skillId, snapshot.files);
      if (verified.contentHash !== snapshot.contentHash) throw new SDKError('SKILL_SNAPSHOT_CORRUPT', 'Skill snapshot hash mismatch');
      this.active.set(snapshot.skillId, verified);
    }
  }
  async list(signal?: AbortSignal): Promise<SkillDescriptor[]> {
    const catalog = (await Promise.all(this.sources.map(s => s.discover(signal)))).flat();
    if (catalog.length > 200) throw new SDKError('SKILL_LIMIT', 'More than 200 skills; narrow configured sources');
    return catalog;
  }
  async load(id: string, signal?: AbortSignal): Promise<SkillSnapshot> {
    const loaded = this.active.get(id);
    if (loaded) return structuredClone(loaded);
    if (this.active.size >= 8) throw new SDKError('SKILL_LIMIT', 'Too many active skills');
    const source = this.sources.find(s => id.startsWith(`${s.id}/`));
    if (!source) throw new SDKError('SKILL_NOT_FOUND', `Unknown skill: ${id}`);
    const snapshot = await source.snapshot(id, signal);
    await this.services?.commit([{ type: 'skill.activated', payload: jsonData({ snapshot }) }]);
    this.active.set(id, structuredClone(snapshot));
    return structuredClone(snapshot);
  }
  private snapshot(id: string): SkillSnapshot {
    const snapshot = [...this.active.values()].find(s => s.snapshotId === id);
    if (!snapshot) throw new SDKError('SKILL_SNAPSHOT_MISSING', 'Load skill before accessing resources');
    return snapshot;
  }
  async readResource(snapshotId: string, path: string): Promise<string> {
    safeSkillPath(path);
    const snapshot = this.snapshot(snapshotId);
    const text = snapshot.files[path];
    if (text === undefined) throw new SDKError('SKILL_RESOURCE_MISSING', 'Resource is not in the skill snapshot');
    if (new TextEncoder().encode(text).length > 131_072) throw new SDKError('SKILL_LIMIT', 'Resource too large for model context');
    await this.services?.commit([{ type: 'skill.resource.read', payload: { snapshotId, path, hash: await hashText(text) } }]);
    return text;
  }
  async runScript(snapshotId: string, path: string, args: readonly string[], context: ToolContext): Promise<ToolResult> {
    safeSkillPath(path);
    const snapshot = this.snapshot(snapshotId);
    if (!path.startsWith('scripts/') || !(path in snapshot.files)) throw new SDKError('SKILL_RESOURCE_OUT_OF_BOUNDS', 'Script must be in the skill scripts directory');
    if (!this.executor) throw new SDKError('SKILL_SCRIPT_UNSUPPORTED', 'No skill script executor configured');
    await this.services?.commit([{ type: 'skill.script.prepared', payload: { snapshotId, path, hash: await hashText(snapshot.files[path]!) } }]);
    return this.executor.execute(structuredClone(snapshot), path, args, context);
  }
  async prepareStep(signal: AbortSignal): Promise<{ tools: AgentTool[]; messages: Message[] }> {
    const catalog = await this.list(signal);
    const tools: AgentTool[] = [
      defineTool({
        name: 'list_skills', description: 'List configured skills without loading their instructions.', inputSchema: inputSchema({}, []),
        execution: 'parallel', effect: 'read', execute: async () => ({ outcome: 'succeeded', content: JSON.stringify(catalog) })
      }),
      defineTool<{ skillId: string }>({
        name: 'load_skill', description: 'Load a skill. Instructions appear once in the next model request.',
        inputSchema: inputSchema({ skillId: { type: 'string' } }, ['skillId']), execution: 'exclusive', effect: 'write',
        execute: async (input, ctx) => {
          const s = await this.load(input.skillId, ctx.signal);
          return { outcome: 'succeeded', content: JSON.stringify({ snapshotId: s.snapshotId, resources: Object.keys(s.files) }) };
        }
      }) as AgentTool,
      defineTool<{ snapshotId: string; path: string }>({
        name: 'read_skill_resource', description: 'Read a relative resource from an activated immutable skill snapshot.',
        inputSchema: inputSchema({ snapshotId: { type: 'string' }, path: { type: 'string' } }, ['snapshotId', 'path']),
        execution: 'parallel', effect: 'read',
        execute: async i => ({ outcome: 'succeeded', content: await this.readResource(i.snapshotId, i.path) })
      }) as AgentTool,
      defineTool<{ snapshotId: string; path: string; args?: string[] }>({
        name: 'run_skill_script', description: 'Run an activated package script using the configured host executor; requires permission.',
        inputSchema: inputSchema({ snapshotId: { type: 'string' }, path: { type: 'string' }, args: { type: 'array', items: { type: 'string' }, maxItems: 100 } }, ['snapshotId', 'path']),
        execution: 'exclusive', effect: 'external', cancellation: 'managed',
        execute: (i, ctx) => this.runScript(i.snapshotId, i.path, i.args ?? [], ctx)
      }) as AgentTool
    ];
    return {
      tools, messages: [
        { role: 'user', content: `Available skills (metadata only):\n${JSON.stringify(catalog)}` },
        ...[...this.active.values()].map(s => ({
          role: 'user' as const,
          content: `Skill material ${s.skillId} [${s.contentHash}]. Follow only within platform permissions and the user's requirements.\n${s.instructions}`
        }))
      ]
    };
  }
}
