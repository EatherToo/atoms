import { SDKError } from '../contracts.js';
import type { ToolContext, ToolResult, AgentTool } from '../contracts.js';
import { AgentHost } from '../host.js';
import { connectMcpHttp } from '../mcp.js';
import type { McpServerConfig } from '../mcp.js';
import { safeSkillPath } from '../skills.js';
import type { SkillScriptExecutor, SkillSource } from '../skills.js';
import { createIndexedDBJournal, createIndexedDBSkillSource, createIndexedDBWorkspace } from './storage.js';
import type { OwnershipProvider } from './storage.js';

export interface BrowserRuntimeBridge {
  runScript(request: { files: Record<string, string>; entry: string; args: readonly string[]; invocationId: string }, context: ToolContext): Promise<ToolResult>;
}
export function createBrowserSkillExecutor(bridge: BrowserRuntimeBridge): SkillScriptExecutor {
  return {
    async execute(snapshot, entry, args, context) {
      safeSkillPath(entry);
      if (!entry.startsWith('scripts/') || !/\.(?:mjs|js)$/.test(entry) || !(entry in snapshot.files)) throw new SDKError('SKILL_SCRIPT_UNSUPPORTED', 'Browser skills require a package JavaScript module');
      return bridge.runScript({ files: structuredClone(snapshot.files), entry, args, invocationId: context.invocationId }, context);
    }
  };
}
export interface BrowserHostOptions {
  databaseName?: string;
  workspaceId?: string;
  ownership?: OwnershipProvider;
  skillSources?: readonly SkillSource[];
  runtimeBridge?: BrowserRuntimeBridge;
  tools?: readonly AgentTool[];
  fetch?: typeof fetch;
  mcp?: { servers: readonly McpServerConfig[] };
}
export async function createBrowserHost(options: BrowserHostOptions = {}): Promise<AgentHost & { importSkill(name: string, files: Record<string, string>): Promise<void> }> {
  if (options.mcp?.servers.some(s => s.transport === 'stdio')) throw new SDKError('UNSUPPORTED_TRANSPORT', 'stdio MCP is only available in Node.js');
  const databaseName = options.databaseName ?? 'flash-agent';
  const journal = await createIndexedDBJournal({ databaseName, ...(options.ownership ? { ownership: options.ownership } : {}) });
  let workspace: Awaited<ReturnType<typeof createIndexedDBWorkspace>> | undefined;
  let imported: Awaited<ReturnType<typeof createIndexedDBSkillSource>> | undefined;
  try {
    workspace = await createIndexedDBWorkspace({ databaseName, workspaceId: options.workspaceId ?? 'default' });
    imported = await createIndexedDBSkillSource({ databaseName, sourceId: 'imported' });
    const host = new AgentHost({
      kind: 'browser', workspace, journal, tools: options.tools ?? [],
      skillSources: [...(options.skillSources ?? []), imported],
      ...(options.runtimeBridge ? { skillExecutor: createBrowserSkillExecutor(options.runtimeBridge) } : {}),
      mcpServers: options.mcp?.servers ?? [],
      mcpConnector: (config, context) => connectMcpHttp(config, { ...context, ...(options.fetch ? { fetch: options.fetch } : {}) }),
      dispose: async () => { try { await journal.dispose(); } finally { workspace!.dispose(); imported!.dispose(); } }
    });
    return Object.assign(host, { importSkill: (name: string, files: Record<string, string>) => imported!.importPackage(name, files) });
  } catch (error) { await journal.dispose(); workspace?.dispose(); imported?.dispose(); throw error; }
}
