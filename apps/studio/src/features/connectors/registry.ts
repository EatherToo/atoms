import type {
  ConfigField,
  ConnectorDefinition,
  ConnectorTestResult,
} from "@atoms/connector-spec";
import { validateConnectorConfig } from "@atoms/connector-spec";
import type { Protocol } from "../../store/types";
import { parseMcpHeaders, testMcpConnection } from "./mcp-client";
import { testModelConfig } from "./model-test";

export const MODEL_BASE_URL_PLACEHOLDERS: Record<Protocol, string> = {
  "openai-chat": "https://api.openai.com/v1",
  "openai-responses": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
};

export const MODEL_CONFIG_FIELDS: ConfigField[] = [
  {
    key: "protocol",
    label: "协议",
    type: "select",
    required: true,
    defaultValue: "openai-chat",
    options: [
      { value: "openai-chat", label: "OpenAI 兼容（Chat Completions）" },
      { value: "openai-responses", label: "OpenAI Responses" },
      { value: "anthropic", label: "Anthropic" },
    ],
    help: "按端点支持的协议选择；默认 OpenAI 兼容（Chat Completions）。",
  },
  {
    key: "baseUrl",
    label: "Base URL",
    type: "url",
    required: true,
    placeholder: MODEL_BASE_URL_PLACEHOLDERS["openai-chat"],
    help: "可填任何兼容端点或中转。浏览器直连需要端点支持跨域（CORS）；OpenAI 官方端点不支持；Anthropic 会自动附加浏览器访问头；本地 Ollama 需设置 OLLAMA_ORIGINS=*。",
  },
  {
    key: "apiKey",
    label: "API Key",
    type: "password",
    required: true,
    secret: true,
    placeholder: "sk-...",
    help: "Key 仅保存在此浏览器的本地存储（IndexedDB），不会上传到任何服务器；请只在你自己的设备上使用。",
  },
  {
    key: "model",
    label: "模型",
    type: "text",
    required: true,
    placeholder: "gpt-4o-mini",
    suggestions: [
      "gpt-4o-mini",
      "gpt-4o",
      "claude-sonnet-4-5",
      "claude-haiku-4-5",
      "deepseek-chat",
      "qwen-plus",
    ],
    help: "可任意输入模型名；常见模型名仅作输入建议。",
  },
];

export const MCP_CONFIG_FIELDS: ConfigField[] = [
  {
    key: "name",
    label: "名称",
    type: "text",
    required: false,
    placeholder: "留空使用主机名",
    help: "用于在 Connectors 列表里区分不同服务器。",
  },
  {
    key: "url",
    label: "URL",
    type: "url",
    required: true,
    placeholder: "https://atoms-mcp-demo.<sub>.workers.dev/mcp",
    help: "Streamable HTTP MCP 端点地址，通常以 /mcp 结尾。",
  },
  {
    key: "headers",
    label: "Headers（JSON，可选）",
    type: "text",
    required: false,
    placeholder: '{"Authorization":"Bearer <token>"}',
    help: "可选的自定义请求头，JSON 对象；敏感值只保存在此浏览器本地。",
  },
];

function isProtocol(value: string): value is Protocol {
  return value === "openai-chat" || value === "openai-responses" || value === "anthropic";
}

function invalidMessage(title: string, errors: Record<string, string>): ConnectorTestResult {
  const detail = Object.values(errors).join("；");
  return { ok: false, message: title, ...(detail === "" ? {} : { detail }) };
}

async function testModelConnector(config: Record<string, string>): Promise<ConnectorTestResult> {
  const validation = validateConnectorConfig(MODEL_CONFIG_FIELDS, config);
  if (!validation.ok) return invalidMessage("模型配置不完整", validation.errors);
  const protocol = validation.data.protocol ?? "";
  if (!isProtocol(protocol)) return { ok: false, message: "模型协议无效" };

  return testModelConfig({
    connectorId: "model.openai-compatible",
    protocol,
    baseUrl: validation.data.baseUrl ?? "",
    apiKey: validation.data.apiKey ?? "",
    model: validation.data.model ?? "",
    updatedAt: new Date().toISOString(),
  });
}

async function testMcpConnector(config: Record<string, string>): Promise<ConnectorTestResult> {
  const validation = validateConnectorConfig(MCP_CONFIG_FIELDS, config);
  if (!validation.ok) return invalidMessage("MCP 配置不完整", validation.errors);
  const parsedHeaders = parseMcpHeaders(validation.data.headers);
  if (!parsedHeaders.ok) return { ok: false, message: parsedHeaders.message };

  const headers = parsedHeaders.headers;
  return testMcpConnection({
    url: validation.data.url ?? "",
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
  });
}

export const MODEL_CONNECTOR: ConnectorDefinition = {
  id: "model.openai-compatible",
  kind: "model",
  name: "模型服务",
  subtitle: "Model Service",
  description:
    "填写 API URL 与 Key，连接 OpenAI 兼容、Responses 或 Anthropic 端点；Agent 在你的浏览器里直连。",
  icon: "model",
  configSchema: MODEL_CONFIG_FIELDS,
  test: testModelConnector,
};

export const MCP_CONNECTOR: ConnectorDefinition = {
  id: "mcp.http",
  kind: "mcp",
  name: "MCP 服务",
  subtitle: "MCP Server",
  description: "连接 Streamable HTTP MCP 服务器，把工具挂到 Agent 上（生成时调用）。",
  icon: "mcp",
  configSchema: MCP_CONFIG_FIELDS,
  test: testMcpConnector,
};

export const CUSTOM_MCP_CONNECTOR: ConnectorDefinition = {
  id: "mcp.custom",
  kind: "mcp",
  name: "自定义 MCP 服务",
  subtitle: "Custom MCP Server",
  description: "添加服务器 URL，连接你自己的 Streamable HTTP MCP 服务器。",
  icon: "plus",
  configSchema: MCP_CONFIG_FIELDS,
  test: testMcpConnector,
};

export const CONNECTORS: readonly ConnectorDefinition[] = [
  MODEL_CONNECTOR,
  MCP_CONNECTOR,
  CUSTOM_MCP_CONNECTOR,
];

export interface PlannedConnector {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  icon: string;
  planned: true;
}

export type ConnectorCard = ConnectorDefinition | PlannedConnector;

export interface ConnectorGroup {
  id: "available" | "custom" | "planned";
  title: string;
  items: readonly ConnectorCard[];
}

export const PLANNED_CONNECTORS: readonly PlannedConnector[] = [
  {
    id: "planned.stripe",
    name: "Stripe 支付",
    subtitle: "Stripe Payments",
    description: "收取付款与订阅；financial 契约已预留（per-call 授权 + 金额上限），本期未接入。",
    icon: "stripe",
    planned: true,
  },
  {
    id: "planned.github",
    name: "GitHub 同步",
    subtitle: "GitHub Sync",
    description: "把生成的单文件应用导出为仓库并同步。",
    icon: "github",
    planned: true,
  },
  {
    id: "planned.supabase",
    name: "Supabase 后端",
    subtitle: "Supabase Backend",
    description: "为应用接入数据库、登录与存储。",
    icon: "supabase",
    planned: true,
  },
];

export const CONNECTOR_GROUPS: readonly ConnectorGroup[] = [
  { id: "available", title: "已可用", items: [MODEL_CONNECTOR, MCP_CONNECTOR] },
  { id: "custom", title: "自定义", items: [CUSTOM_MCP_CONNECTOR] },
  { id: "planned", title: "规划中", items: PLANNED_CONNECTORS },
];

export function findConnector(id: string): ConnectorDefinition | undefined {
  return CONNECTORS.find((connector) => connector.id === id);
}

export function isPlannedConnector(card: ConnectorCard): card is PlannedConnector {
  return "planned" in card && card.planned === true;
}

export function deriveMcpServerName(url: string): string {
  try {
    const host = new URL(url.trim()).host;
    return host === "" ? "MCP Server" : host;
  } catch {
    return "MCP Server";
  }
}
