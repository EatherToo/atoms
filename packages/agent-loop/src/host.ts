import { SDKError } from './contracts.js';
import type { AgentTool } from './contracts.js';
import { createSession, openSession } from './session.js';
import type { AgentSession, SessionOptions } from './session.js';
import type { JournalStore } from './journal.js';
import { SkillManager } from './skills.js';
import type { SkillScriptExecutor, SkillSource } from './skills.js';
import { McpClientManager } from './mcp.js';
import type { McpConnector, McpServerConfig } from './mcp.js';
import type { Workspace } from './workspace.js';
import { createWorkspaceTools } from './workspace-tools.js';

export interface HostSessionOptions extends Omit<SessionOptions, 'journal'> {
  skills?: { enabled: boolean; initialSkills?: readonly string[] };
  mcp?: { enabled: boolean; serverIds?: readonly string[] };
}
export interface HostOptions {
  kind: 'browser' | 'node';
  workspace: Workspace;
  journal: JournalStore;
  skillSources?: readonly SkillSource[];
  skillExecutor?: SkillScriptExecutor;
  mcpServers?: readonly McpServerConfig[];
  mcpConnector?: McpConnector;
  roots?: readonly string[];
  tools?: readonly AgentTool[];
  dispose?: () => void | Promise<void>;
}
export class AgentHost {
  readonly kind: HostOptions['kind'];
  readonly workspace: Workspace;
  private sessions = new Set<AgentSession>();
  private closing?: Promise<void>;
  constructor(private options: HostOptions) { this.kind = options.kind; this.workspace = options.workspace; }
  private async session(options: HostSessionOptions, resume: boolean): Promise<AgentSession> {
    if (this.closing) throw new SDKError('HOST_CLOSED', 'Host is closing');
    const extensions = [...(options.extensions ?? [])];
    let skills: SkillManager | undefined;
    if (options.skills?.enabled !== false && this.options.skillSources?.length) {
      skills = new SkillManager(this.options.skillSources, this.options.skillExecutor);
      extensions.push(skills);
    }
    if (options.mcp?.enabled !== false && this.options.mcpServers?.length) {
      const selected = options.mcp?.serverIds;
      const servers = this.options.mcpServers.filter(s => !selected || selected.includes(s.id));
      if (selected?.some(id => !servers.some(s => s.id === id))) throw new SDKError('MCP_NOT_CONFIGURED', 'Unknown selected MCP server');
      extensions.push(new McpClientManager({
        servers, ...(this.options.mcpConnector ? { connector: this.options.mcpConnector } : {}),
        ...(this.options.roots ? { roots: this.options.roots } : {})
      }));
    }
    const config: SessionOptions = {
      ...options, journal: this.options.journal, extensions,
      tools: [...createWorkspaceTools(this.workspace), ...(this.options.tools ?? []), ...(options.tools ?? [])]
    };
    const session = resume
      ? await openSession({ ...config, sessionId: options.sessionId!, journal: this.options.journal })
      : await createSession(config);
    try {
      if (skills) for (const id of options.skills?.initialSkills ?? []) await skills.load(id);
      if (this.closing) throw new SDKError('HOST_CLOSED', 'Host closed during session initialization');
      this.sessions.add(session);
      session.onClosed(() => { this.sessions.delete(session); });
      return session;
    } catch (error) { await session.close(); throw error; }
  }
  createSession(options: HostSessionOptions): Promise<AgentSession> { return this.session(options, false); }
  openSession(options: HostSessionOptions & { sessionId: string }): Promise<AgentSession> { return this.session(options, true); }
  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.sessions].map(s => s.close()));
      await this.options.dispose?.();
      const errors = results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason);
      if (errors.length) throw new AggregateError(errors, 'Host cleanup failed');
    });
    return this.closing;
  }
}
