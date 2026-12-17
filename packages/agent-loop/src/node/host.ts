import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hashText } from '../skills.js';
import { AgentHost } from '../host.js';
import { createMemoryJournal } from '../journal.js';
import { createSQLiteJournal } from './sqlite.js';
import { NodeWorkspace, createNodeSkillSource, secureProjectPath } from './workspace.js';
import { createNodeSkillExecutor, runCommand } from './process.js';
import { createNodeMcpConnector } from './mcp.js';
import type { McpServerConfig } from '../mcp.js';
import type { AgentTool } from '../contracts.js';
import { jsonData, SDKError } from '../contracts.js';
import { defineTool } from '../tools.js';
import { imageFromFile } from './images.js';

export interface NodeHostOptions {
  projectRoot: string;
  cwd?: string;
  stateDirectory?: string;
  persistence?: 'memory' | 'sqlite';
  skills?: { directories?: readonly string[]; includeProjectDirectory?: boolean };
  process?: { mode: 'disabled' | 'trusted-host'; allowCommands?: readonly string[]; shell?: boolean; environment?: Record<string, string> };
  mcp?: { servers: readonly McpServerConfig[] };
}
export async function createNodeHost(options: NodeHostOptions): Promise<AgentHost> {
  const root = resolve(options.projectRoot);
  const state = resolve(options.stateDirectory ?? join(homedir(), '.flash-agent', (await hashText(root)).slice(0, 24)));
  const workspace = await NodeWorkspace.create(root, state);
  const journal = options.persistence === 'memory' ? createMemoryJournal() : createSQLiteJournal(join(state, 'sessions.sqlite'));
  const cwd = resolve(options.cwd ?? root);
  const sources = (options.skills?.directories ?? []).map((directory, index) => createNodeSkillSource(`local-${index}`, resolve(directory)));
  if (options.skills?.includeProjectDirectory) sources.push(createNodeSkillSource('project', join(root, '.agents', 'skills')));
  const tools: AgentTool[] = [];
  tools.push(defineTool<{ path: string }>({
    name: 'read_image', description: 'Read a PNG/JPEG/GIF/WebP project file as native image input for a vision model.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', maxLength: 200 } }, required: ['path'], additionalProperties: false },
    execution: 'parallel', effect: 'read', cancellation: 'managed',
    async execute(input, ctx) {
      const path = await secureProjectPath(workspace.root, input.path);
      const image = await imageFromFile(path, { signal: ctx.signal });
      return { outcome: 'succeeded', content: `Project image: ${input.path}`, images: [image] };
    }
  }) as AgentTool);
  if (options.process?.mode === 'trusted-host') {
    const allowed = [...(options.process.allowCommands ?? [])];
    if (allowed.length) tools.push(defineTool<{ command: string; args?: string[] }>({
      name: 'run_command', description: 'Run an explicitly allowed executable with argv. This is trusted-host execution, not an OS sandbox.',
      inputSchema: { type: 'object', properties: { command: { type: 'string', enum: allowed }, args: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 4096 } } }, required: ['command'], additionalProperties: false },
      execution: 'exclusive', effect: 'external', cancellation: 'managed',
      async execute(input, ctx) {
        if (!allowed.includes(input.command)) throw new SDKError('COMMAND_DENIED', 'Executable not allowed');
        const result = await runCommand({ command: input.command, args: input.args ?? [], cwd, env: options.process?.environment ?? {}, signal: ctx.signal, onOutput: text => ctx.emitProgress(text) });
        return { outcome: result.cleanup !== 'complete' || result.timedOut || result.cancelled ? 'unknown' : result.exitCode === 0 ? 'succeeded' : 'failed', content: result.stdout + result.stderr, data: jsonData(result), cleanup: result.cleanup };
      }
    }) as AgentTool);
    if (options.process.shell) tools.push(defineTool<{ command: string }>({
      name: 'run_shell', description: 'Execute shell code in explicitly enabled trusted-host mode; requires permission.',
      inputSchema: { type: 'object', properties: { command: { type: 'string', maxLength: 16_384 } }, required: ['command'], additionalProperties: false },
      execution: 'exclusive', effect: 'external', cancellation: 'managed',
      async execute(input, ctx) {
        const windows = process.platform === 'win32';
        const result = await runCommand({ command: windows ? process.env.COMSPEC ?? 'cmd.exe' : '/bin/sh', args: [windows ? '/c' : '-c', input.command], cwd, env: options.process?.environment ?? {}, signal: ctx.signal, onOutput: text => ctx.emitProgress(text) });
        return { outcome: result.cleanup !== 'complete' || result.timedOut || result.cancelled ? 'unknown' : result.exitCode === 0 ? 'succeeded' : 'failed', content: result.stdout + result.stderr, cleanup: result.cleanup };
      }
    }) as AgentTool);
  }
  return new AgentHost({
    kind: 'node', workspace, journal, tools, skillSources: sources,
    skillExecutor: createNodeSkillExecutor({ cwd, mode: options.process?.mode ?? 'disabled' }),
    mcpServers: options.mcp?.servers ?? [], mcpConnector: createNodeMcpConnector(),
    roots: [pathToFileURL(root).href],
    dispose: () => { if ('dispose' in journal) (journal as ReturnType<typeof createSQLiteJournal>).dispose(); }
  });
}
