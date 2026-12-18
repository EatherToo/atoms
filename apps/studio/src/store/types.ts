export interface Project {
  id: string;
  name: string;
  accent: string;
  createdAt: string;
  updatedAt: string;
  /** 当前工程快照号；0/undefined = 尚未生成 */
  sourceRevision?: number;
  sourceTemplate?: ProjectTemplate;
  clarification?: Clarification;
  publishedSlug?: string;
  /** 最近发布对应的 sourceRevision */
  publishedVersion?: number;
  publishedAt?: string;
  ownerToken?: string;
}

export type MessageRole = "user" | "assistant";

export type ProjectTemplate = "frontend" | "fullstack";

export interface Clarification {
  invocationId: string;
  questions: { id: string; question: string; options: { label: string }[] }[];
}

export interface SourceMetadata {
  projectId: string;
  template: ProjectTemplate;
  templateVersion: string;
  revision: number;
  parentRevision: number;
  sourceHash: string;
  sourceSize: number;
  bytes: number;
  createdAt: string;
  label: string;
}

export interface SourceManifest extends SourceMetadata {
  entries: { path: string; hash: string }[];
  pins: Record<string, number>;
}

export interface SourceBlob {
  projectId: string;
  hash: string;
  content: string;
}

export interface MessageImage {
  id: string;
  mime: string;
  dataUrl: string;
}

export type StepPhase = "understand" | "plan" | "write" | "verify";

export interface Step {
  id: string;
  kind: "phase" | "tool";
  phase?: StepPhase;
  status: "running" | "done" | "error";
  startedAt: number;
  endedAt?: number;
  toolName?: string;
  argsPreview?: string;
  resultPreview?: string;
  error?: string;
}

export interface MessageError {
  code: string;
  message: string;
  hint?: string;
}

export interface Message {
  id: string;
  projectId: string;
  role: MessageRole;
  text: string;
  images?: MessageImage[];
  steps?: Step[];
  sourceRevision?: number;
  error?: MessageError;
  createdAt: string;
  /** 生成中入队的消息 */
  queued?: boolean;
}

export interface Setting {
  key: string;
  value: unknown;
}

export type UsageKind = "llm" | "tool";

export interface Usage {
  /** 本地时区 'YYYY-MM-DD' */
  day: string;
  kind: UsageKind;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  toolCalls: number;
}

export interface WorkspaceSetting {
  id: string;
  name: string;
}

export type Protocol = "openai-chat" | "openai-responses" | "anthropic";

export interface ModelSetting {
  connectorId: "model.openai-compatible";
  protocol: Protocol;
  baseUrl: string;
  /** secret：永不进入 messages / 工程快照 / 导出 / 日志 */
  apiKey: string;
  model: string;
  updatedAt: string;
  verified?: boolean;
}

export interface McpServerSetting {
  id: string;
  name: string;
  url: string;
  headers?: Record<string, string>;
  enabled: boolean;
  tools?: { name: string; description: string; inputSchema: unknown; effect: "read" | "write" }[];
  lastTest?: { ok: boolean; message: string; latencyMs?: number; detail?: string };
}

export interface UiSetting {
  sidebarCollapsed: boolean;
  chatWidth: number;
  connectorsDismissed: boolean;
}

export interface SettingValues {
  workspace: WorkspaceSetting;
  model: ModelSetting;
  mcpServers: McpServerSetting[];
  publishKey: string;
  ui: UiSetting;
}

export type SettingKey = keyof SettingValues;
