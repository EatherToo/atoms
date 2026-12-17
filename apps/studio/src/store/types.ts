// 全部本地实体类型（03 §2）。VersionMeta / Step 的形状分别来自 05 §6 与 04 §5.3。

export interface Project {
  id: string;
  name: string;
  accent: string;
  createdAt: string;
  updatedAt: string;
  /** 当前草稿版本号；0 = 尚无可运行版本 */
  draftVersion: number;
  publishedSlug?: string;
  publishedVersion?: number;
  publishedAt?: string;
  /** R1：首次发布成功后由服务端返回，唯一所有权凭据 */
  ownerToken?: string;
  templateId?: string;
}

export type MessageRole = "user" | "assistant";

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

export interface MessageArtifact {
  versionN: number;
  bytes: number;
  label: string;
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
  artifact?: MessageArtifact;
  error?: MessageError;
  createdAt: string;
  /** 生成中入队的消息 */
  queued?: boolean;
}

export interface CollectionSpec {
  name: string;
  unique: string[][];
  maxRows: number;
}

export interface ScanWarning {
  code: string;
  message: string;
}

export interface VersionMeta {
  title: string;
  pages: { name: string; index: number }[];
  accent: string;
  bytes: number;
  lines: number;
  fidCount: number;
  collections: CollectionSpec[];
  warnings: ScanWarning[];
  generatedAt: string;
  path: "generate" | "patch";
  patchNotes?: string[];
}

export type VersionSource = "generate" | "chat" | "l1" | "l2" | "restore" | "template";

export interface Version {
  /** `${projectId}:${n}` */
  id: string;
  projectId: string;
  n: number;
  html: string;
  label: string;
  source: VersionSource;
  meta: VersionMeta;
  createdAt: string;
}

export interface AppRecord {
  projectId: string;
  collection: string;
  id: string;
  /** 业务字段 JSON 字符串（不含 id/createdAt/updatedAt），≤4KB */
  data: string;
  createdAt: string;
  updatedAt: string;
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

export interface ImageRef {
  id: string;
  mime: string;
  dataUrl: string;
  bytes: number;
  createdAt: string;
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
  /** secret：永不进入 messages / versions / appData / 导出 / 日志 */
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
  deviceMode: "desktop" | "mobile";
  connectorsDismissed: boolean;
}

export interface SettingValues {
  workspace: WorkspaceSetting;
  model: ModelSetting;
  mcpServers: McpServerSetting[];
  /** R1：PUBLISH_KEY，secret */
  publishKey: string;
  ui: UiSetting;
}

export type SettingKey = keyof SettingValues;

export interface ProjectExport {
  format: "atoms-project";
  version: 1;
  exportedAt: string;
  project: Project;
  versions: Version[];
  messages: Message[];
  appData: AppRecord[];
}
