import { lstat, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { errorMessage, SDKError } from '../contracts.js';
import { hashText, parseSkill, safeSkillPath, snapshotSkill } from '../skills.js';
import type { SkillSource } from '../skills.js';
import type { ChangeCommand, ChangeReceipt, FileSnapshot, Workspace } from '../workspace.js';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
async function atomicWrite(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.flash-${crypto.randomUUID()}`;
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    const { unlink } = await import('node:fs/promises');
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
export async function secureProjectPath(root: string, path: string): Promise<string> {
  safeSkillPath(path);
  if (path.split('/').some(p => p === '.git' || p === 'node_modules')) throw new SDKError('PATH_DENIED', 'Internal directory is not a project tool target');
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) throw new SDKError('PATH_DENIED', 'Path is outside workspace');
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try { if ((await lstat(current)).isSymbolicLink()) throw new SDKError('PATH_DENIED', 'Symlink traversal is disabled'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return target;
}
async function walk(root: string, base = '', limit = 1000): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(join(root, base), { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(entry.name) || entry.name.includes('.flash-')) continue;
    const path = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) result.push(...await walk(root, path, limit - result.length));
    else if (entry.isFile()) result.push(path);
    if (result.length > limit) throw new SDKError('FILE_LIMIT', 'Workspace file count limit exceeded');
  }
  return result.sort();
}
interface OperationPlan { fingerprint: string; command: ChangeCommand; written: string[]; receipt?: ChangeReceipt }
export class NodeWorkspace implements Workspace {
  private tail = Promise.resolve();
  private constructor(readonly root: string, private stateDirectory: string) {}
  static async create(root: string, stateDirectory: string): Promise<NodeWorkspace> {
    await mkdir(root, { recursive: true }); await mkdir(stateDirectory, { recursive: true });
    const actualRoot = await realpath(root), actualState = await realpath(stateDirectory);
    const rel = relative(actualRoot, actualState);
    if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) throw new SDKError('STATE_LOCATION', 'State directory must be outside the project');
    return new NodeWorkspace(actualRoot, actualState);
  }
  private operationPath(id: string): string { return join(this.stateDirectory, 'operations', `${digest(id)}.json`); }
  async readFiles(paths: readonly string[]): Promise<FileSnapshot[]> {
    if (paths.length > 20) throw new SDKError('FILE_LIMIT', 'Too many files in one read');
    return Promise.all(paths.map(async path => {
      const target = await secureProjectPath(this.root, path);
      const info = await lstat(target);
      if (!info.isFile() || info.size > 262_144) throw new SDKError('FILE_LIMIT', 'Only regular files up to 256 KiB can be read');
      const content = await readFile(target, 'utf8');
      return { path, content, hash: digest(content) };
    }));
  }
  async listFiles(): Promise<{ revision: string; files: string[] }> {
    const files = await walk(this.root);
    const hashes: Array<[string, string]> = [];
    for (const path of files) {
      const target = await secureProjectPath(this.root, path);
      const info = await lstat(target);
      if (info.size > 262_144) hashes.push([path, `size:${info.size}:mtime:${info.mtimeMs}`]);
      else hashes.push([path, digest(await readFile(target))]);
    }
    return { files, revision: digest(JSON.stringify(hashes)) };
  }
  async findOperation(id: string): Promise<ChangeReceipt | undefined> {
    try { return (JSON.parse(await readFile(this.operationPath(id), 'utf8')) as OperationPlan).receipt; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  }
  async applyChanges(command: ChangeCommand): Promise<ChangeReceipt> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(r => { release = r; });
    await previous;
    try {
      if (!command.operationId || command.files.length > 20 || !command.files.length) throw new SDKError('INVALID_WRITE', 'Invalid file write batch');
      if (new Set(command.files.map(f => f.path)).size !== command.files.length) throw new SDKError('INVALID_WRITE', 'Duplicate target paths');
      const fingerprint = digest(JSON.stringify(command));
      const planPath = this.operationPath(command.operationId);
      let existing: OperationPlan | undefined;
      try { existing = JSON.parse(await readFile(planPath, 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new SDKError('OPERATION_CONFLICT', 'Operation ID reused with changed parameters');
        if (!existing.receipt || existing.receipt.outcome !== 'succeeded') throw new SDKError('RECONCILIATION_REQUIRED', 'Interrupted or partial write requires inspection');
        return { ...existing.receipt, duplicate: true };
      }
      if ((await this.listFiles()).revision !== command.expectedRevision) throw new SDKError('REVISION_CONFLICT', 'Workspace revision changed');
      const targets: string[] = [];
      for (const file of command.files) {
        if (new TextEncoder().encode(file.content).length > 262_144) throw new SDKError('FILE_LIMIT', 'File exceeds 256 KiB');
        targets.push(await secureProjectPath(this.root, file.path));
      }
      const plan: OperationPlan = { command: structuredClone(command), fingerprint, written: [] };
      await atomicWrite(planPath, JSON.stringify(plan));
      let failure: string | undefined;
      try {
        for (let i = 0; i < command.files.length; i++) {
          const file = command.files[i]!;
          await secureProjectPath(this.root, file.path);
          await atomicWrite(targets[i]!, file.content);
          plan.written.push(file.path);
          await atomicWrite(planPath, JSON.stringify(plan));
        }
      } catch (error) { failure = errorMessage(error); }
      const receipt: ChangeReceipt = {
        operationId: command.operationId, revision: (await this.listFiles()).revision,
        duplicate: false, outcome: failure ? 'partial' : 'succeeded', written: plan.written,
        ...(failure ? { error: failure } : {})
      };
      plan.receipt = receipt;
      await atomicWrite(planPath, JSON.stringify(plan));
      return receipt;
    } finally { release(); }
  }
}

export function createNodeSkillSource(id: string, directory: string): SkillSource {
  return {
    id,
    async discover(signal) {
      signal?.throwIfAborted();
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
      const descriptors = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const root = await realpath(directory);
        const path = await secureProjectPath(root, `${entry.name}/SKILL.md`);
        try {
          const info = await lstat(path);
          if (info.size > 65_536) throw new SDKError('SKILL_LIMIT', 'SKILL.md too large');
          const { metadata } = parseSkill(await readFile(path, 'utf8'));
          descriptors.push({ id: `${id}/${entry.name}`, name: metadata.name, description: metadata.description, sourceId: id });
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      return descriptors;
    },
    async snapshot(skillId, signal) {
      signal?.throwIfAborted();
      if (!skillId.startsWith(`${id}/`)) throw new SDKError('SKILL_NOT_FOUND', 'Unknown skill source');
      const name = skillId.slice(id.length + 1); safeSkillPath(name);
      if (name.includes('/')) throw new SDKError('SKILL_NOT_FOUND', 'Invalid skill name');
      const root = await realpath(directory);
      const packageRoot = await secureProjectPath(root, name);
      const files: Record<string, string> = {};
      for (const path of await walk(packageRoot, '', 500)) {
        const target = await secureProjectPath(packageRoot, path);
        if ((await lstat(target)).size > 262_144) throw new SDKError('SKILL_LIMIT', 'Skill resource too large');
        files[path] = await readFile(target, 'utf8');
      }
      // Snapshot hashes, rather than mtimes, define the executable package identity.
      await hashText(JSON.stringify(files));
      return snapshotSkill(skillId, files);
    }
  };
}
