import type { ConnectorTestResult, ToolDescriptor, ToolEffect } from "@atoms/connector-spec";
import { toolRequiresConfirmation } from "@atoms/connector-spec";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_CLIENT_INFO = { name: "atoms-studio", version: "0.1.0" } as const;
export const MCP_TIMEOUT_MS = 10_000;

export type McpErrorCode =
  | "INVALID_URL"
  | "CORS"
  | "NETWORK"
  | "TIMEOUT"
  | "ABORTED"
  | "HTTP"
  | "JSON_RPC"
  | "PROTOCOL";

export interface McpServerInfo {
  name?: string;
  version?: string;
  [key: string]: unknown;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo?: McpServerInfo;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  content: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpClientOptions {
  url: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
  protocolVersion?: string;
  clientInfo?: { name: string; version: string };
}

export class McpClientError extends Error {
  readonly code: McpErrorCode;
  readonly status?: number;
  readonly rpcCode?: number;
  readonly rpcData?: unknown;
  readonly hint?: string;

  constructor(
    code: McpErrorCode,
    message: string,
    options: { status?: number; rpcCode?: number; rpcData?: unknown; hint?: string } = {},
  ) {
    super(message);
    this.name = "McpClientError";
    this.code = code;
    this.status = options.status;
    this.rpcCode = options.rpcCode;
    this.rpcData = options.rpcData;
    this.hint = options.hint;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeTimeout(timeoutMs: number): string {
  return timeoutMs >= 1000 ? `${Math.round(timeoutMs / 100) / 10} 秒` : `${timeoutMs} 毫秒`;
}

function parseResponseMessages(text: string, contentType: string): unknown[] {
  const trimmed = text.trim();
  if (!trimmed) throw new McpClientError("PROTOCOL", "MCP 服务器返回了空响应");

  const isSse =
    contentType.toLowerCase().includes("text/event-stream") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("event:");
  if (!isSse) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      throw new McpClientError("PROTOCOL", "MCP 服务器返回了无效的 JSON", {
        hint: "确认 URL 指向支持 Streamable HTTP 的 MCP 端点",
      });
    }
  }

  const messages: unknown[] = [];
  for (const block of trimmed.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const parsed: unknown = JSON.parse(data);
      if (Array.isArray(parsed)) messages.push(...parsed);
      else messages.push(parsed);
    } catch {
      throw new McpClientError("PROTOCOL", "MCP 服务器返回了无效的 SSE 数据", {
        hint: "确认 URL 指向支持 Streamable HTTP 的 MCP 端点",
      });
    }
  }
  if (messages.length === 0) {
    throw new McpClientError("PROTOCOL", "MCP 服务器返回了空的 SSE 响应");
  }
  return messages;
}

function normalizeTool(raw: unknown): ToolDescriptor {
  if (!isPlainObject(raw) || typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new McpClientError("PROTOCOL", "tools/list 返回了无效的工具定义");
  }
  const declaredEffect: ToolEffect | undefined =
    raw.effect === "write" ? "write" : raw.effect === "read" ? "read" : undefined;
  const annotations = isPlainObject(raw.annotations) ? raw.annotations : undefined;
  const effect: ToolEffect =
    toolRequiresConfirmation(raw.name, declaredEffect) || annotations?.readOnlyHint === false
      ? "write"
      : "read";

  return {
    name: raw.name,
    description: typeof raw.description === "string" ? raw.description : "",
    inputSchema:
      raw.inputSchema === undefined ? { type: "object", properties: {} } : raw.inputSchema,
    effect,
  };
}

export class McpClient {
  private readonly url: string;
  private readonly customHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly requestedProtocolVersion: string;
  private readonly clientInfo: { name: string; version: string };
  private nextId = 0;
  private sessionId: string | undefined;
  private negotiatedProtocolVersion: string | undefined;

  constructor(options: McpClientOptions) {
    const url = options.url.trim();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new McpClientError("INVALID_URL", "MCP 服务器 URL 无效，请填写 http(s) 地址", {
        hint: "例如 https://atoms-mcp-demo.example.workers.dev/mcp",
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new McpClientError("INVALID_URL", "MCP 服务器 URL 需以 http:// 或 https:// 开头", {
        hint: "例如 https://atoms-mcp-demo.example.workers.dev/mcp",
      });
    }
    this.url = url;
    this.customHeaders = { ...(options.headers ?? {}) };
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? MCP_TIMEOUT_MS;
    this.requestedProtocolVersion = options.protocolVersion ?? MCP_PROTOCOL_VERSION;
    this.clientInfo = options.clientInfo ?? { ...MCP_CLIENT_INFO };
  }

  private requestHeaders(): Headers {
    const headers = new Headers(this.customHeaders);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    if (!headers.has("accept")) headers.set("accept", "application/json, text/event-stream");
    if (this.sessionId) headers.set("mcp-session-id", this.sessionId);
    if (this.negotiatedProtocolVersion) headers.set("mcp-protocol-version", this.negotiatedProtocolVersion);
    return headers;
  }

  private async probeReachable(): Promise<boolean> {
    const controller = new AbortController();
    const limit = Math.max(1, Math.min(this.timeoutMs, 2000));
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      await this.fetchImpl(this.url, {
        method: "GET",
        mode: "no-cors",
        cache: "no-store",
        signal: controller.signal,
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async classifyTransportError(): Promise<McpClientError> {
    const reachable = await this.probeReachable();
    if (reachable) {
      return new McpClientError("CORS", "预检失败（CORS）：服务器未允许浏览器跨域访问", {
        hint: "确认服务器返回 Access-Control-Allow-Origin，并允许 content-type、accept、mcp-protocol-version、mcp-session-id 请求头",
      });
    }
    return new McpClientError("NETWORK", "网络失败：无法连接到 MCP 服务器", {
      hint: "检查 URL 是否正确、服务器是否在线以及网络连接",
    });
  }

  private async exchange(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; contentType: string; status: number }> {
    if (signal?.aborted) throw new McpClientError("ABORTED", "已取消");

    const controller = new AbortController();
    let timedOut = false;
    let externallyAborted = false;
    const onAbort = () => {
      externallyAborted = true;
      controller.abort();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const failure = async (): Promise<McpClientError> => {
      if (timedOut) {
        return new McpClientError(
          "TIMEOUT",
          `连接超时：${describeTimeout(this.timeoutMs)}内未收到响应`,
          { hint: "检查服务器是否可用，稍后重试" },
        );
      }
      if (externallyAborted || signal?.aborted) {
        return new McpClientError("ABORTED", "已取消");
      }
      return this.classifyTransportError();
    };

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.url, {
          method: "POST",
          headers: this.requestHeaders(),
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        throw await failure();
      }

      let text: string;
      try {
        text = await response.text();
      } catch {
        throw await failure();
      }

      const sessionId = response.headers.get("mcp-session-id");
      if (sessionId) this.sessionId = sessionId;

      if (!response.ok) {
        const hint =
          response.status === 401 || response.status === 403
            ? "检查自定义 Headers 中的认证信息或服务器访问策略"
            : "检查 URL 与服务器状态";
        throw new McpClientError("HTTP", `MCP 服务器返回 HTTP ${response.status}`, {
          status: response.status,
          hint,
        });
      }

      return { text, contentType: response.headers.get("content-type") ?? "", status: response.status };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private jsonRpcError(raw: unknown): McpClientError {
    const code = isPlainObject(raw) && typeof raw.code === "number" ? raw.code : undefined;
    const serverMessage =
      isPlainObject(raw) && typeof raw.message === "string" ? raw.message : "";
    const rpcData = isPlainObject(raw) ? raw.data : undefined;
    const suffix = serverMessage ? `：${serverMessage}` : "";
    const options = {
      ...(code === undefined ? {} : { rpcCode: code }),
      ...(rpcData === undefined ? {} : { rpcData }),
    };

    switch (code) {
      case -32601:
        return new McpClientError("JSON_RPC", `方法不存在（JSON-RPC -32601）${suffix}`, {
          ...options,
          hint: "确认服务器实现了该 MCP 方法",
        });
      case -32602:
        return new McpClientError("JSON_RPC", `参数错误（JSON-RPC -32602）${suffix}`, {
          ...options,
          hint: "检查工具名与参数是否符合工具声明的 inputSchema",
        });
      case -32700:
        return new McpClientError("JSON_RPC", `请求解析失败（JSON-RPC -32700）${suffix}`, {
          ...options,
          hint: "服务器未能解析请求体，请确认请求为合法 JSON-RPC",
        });
      default:
        return new McpClientError(
          "JSON_RPC",
          `MCP 服务器返回 JSON-RPC 错误${code === undefined ? "" : ` ${code}`}${suffix}`,
          { ...options, hint: "检查服务器实现与请求参数" },
        );
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const id = ++this.nextId;
    const payload = await this.exchange({ jsonrpc: "2.0", id, method, params }, signal);
    const messages = parseResponseMessages(payload.text, payload.contentType);
    const response = messages.find((candidate) => isPlainObject(candidate) && candidate.id === id);
    if (!isPlainObject(response)) {
      throw new McpClientError("PROTOCOL", "MCP 服务器响应缺少匹配的请求 id", {
        hint: "确认 URL 指向支持 Streamable HTTP 的 MCP 端点",
      });
    }
    if (response.error !== undefined) throw this.jsonRpcError(response.error);
    if (!("result" in response)) {
      throw new McpClientError("PROTOCOL", "MCP 服务器响应缺少 result", {
        hint: "确认 URL 指向支持 Streamable HTTP 的 MCP 端点",
      });
    }
    return response.result;
  }

  private async notify(
    method: string,
    params: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const payload = await this.exchange(
      { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) },
      signal,
    );
    if (!payload.text.trim()) return;
    for (const message of parseResponseMessages(payload.text, payload.contentType)) {
      if (isPlainObject(message) && message.error !== undefined) {
        throw this.jsonRpcError(message.error);
      }
    }
  }

  async initialize(signal?: AbortSignal): Promise<McpInitializeResult> {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: this.requestedProtocolVersion,
        capabilities: {},
        clientInfo: this.clientInfo,
      },
      signal,
    );
    if (!isPlainObject(result)) {
      throw new McpClientError("PROTOCOL", "initialize 响应格式无效", {
        hint: "确认 URL 指向支持 Streamable HTTP 的 MCP 端点",
      });
    }
    const protocolVersion =
      typeof result.protocolVersion === "string" && result.protocolVersion !== ""
        ? result.protocolVersion
        : this.requestedProtocolVersion;
    const capabilities = isPlainObject(result.capabilities) ? result.capabilities : {};
    const serverInfo = isPlainObject(result.serverInfo)
      ? (result.serverInfo as McpServerInfo)
      : undefined;

    this.negotiatedProtocolVersion = protocolVersion;
    return {
      ...result,
      protocolVersion,
      capabilities,
      ...(serverInfo === undefined ? {} : { serverInfo }),
    } as McpInitializeResult;
  }

  async notifyInitialized(signal?: AbortSignal): Promise<void> {
    await this.notify("notifications/initialized", undefined, signal);
  }

  async connect(signal?: AbortSignal): Promise<McpInitializeResult> {
    const initialization = await this.initialize(signal);
    await this.notifyInitialized(signal);
    return initialization;
  }

  async listTools(signal?: AbortSignal): Promise<ToolDescriptor[]> {
    const tools: ToolDescriptor[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    do {
      const params: Record<string, unknown> = cursor === undefined ? {} : { cursor };
      const result = await this.request("tools/list", params, signal);
      if (!isPlainObject(result) || !Array.isArray(result.tools)) {
        throw new McpClientError("PROTOCOL", "tools/list 响应缺少 tools 数组", {
          hint: "确认 URL 指向支持 MCP tools/list 的端点",
        });
      }
      for (const raw of result.tools) tools.push(normalizeTool(raw));

      const nextCursor =
        typeof result.nextCursor === "string" && result.nextCursor !== ""
          ? result.nextCursor
          : undefined;
      if (nextCursor === undefined) break;
      if (seenCursors.has(nextCursor)) {
        throw new McpClientError("PROTOCOL", "tools/list 返回了重复的分页游标");
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    } while (cursor !== undefined);

    return tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    const result = await this.request("tools/call", { name, arguments: args }, signal);
    if (!isPlainObject(result) || !Array.isArray(result.content)) {
      throw new McpClientError("PROTOCOL", "tools/call 响应缺少 content 数组", {
        hint: "确认 URL 指向支持 MCP tools/call 的端点",
      });
    }
    return result as McpToolCallResult;
  }
}

export type McpHeadersParseResult =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; message: string };

export function parseMcpHeaders(value: string | null | undefined): McpHeadersParseResult {
  const raw = (value ?? "").trim();
  if (!raw) return { ok: true, headers: {} };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "Headers 需为有效的 JSON 对象" };
  }
  if (!isPlainObject(parsed)) return { ok: false, message: "Headers 需为 JSON 对象" };

  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(parsed)) {
    if (key.trim() === "") return { ok: false, message: "Headers 的键不能为空" };
    if (typeof item !== "string") {
      return { ok: false, message: `Headers 的值必须为字符串：${key}` };
    }
    headers[key] = item;
  }
  return { ok: true, headers };
}

export interface McpDiscovery {
  tools: ToolDescriptor[];
  protocolVersion: string;
  serverInfo?: McpServerInfo;
}

export async function connectMcpClient(
  options: McpClientOptions,
  signal?: AbortSignal,
): Promise<{ client: McpClient; initialization: McpInitializeResult }> {
  const client = new McpClient(options);
  const initialization = await client.connect(signal);
  return { client, initialization };
}

export async function discoverMcpTools(
  options: McpClientOptions,
  signal?: AbortSignal,
): Promise<McpDiscovery> {
  const { client, initialization } = await connectMcpClient(options, signal);
  const tools = await client.listTools(signal);
  return {
    tools,
    protocolVersion: initialization.protocolVersion,
    ...(initialization.serverInfo === undefined ? {} : { serverInfo: initialization.serverInfo }),
  };
}

export async function testMcpConnection(
  options: McpClientOptions,
  signal?: AbortSignal,
): Promise<ConnectorTestResult> {
  const started = Date.now();
  try {
    const discovery = await discoverMcpTools(options, signal);
    const latencyMs = Math.max(0, Date.now() - started);
    const detail = discovery.tools
      .map((tool) => `${tool.name} [${tool.effect}] ${tool.description}`.trim())
      .join("\n");
    return {
      ok: true,
      message: `连接成功 · ${latencyMs}ms · ${discovery.tools.length} 个工具`,
      latencyMs,
      ...(detail === "" ? {} : { detail }),
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - started);
    const known =
      error instanceof McpClientError
        ? error
        : new McpClientError("PROTOCOL", "MCP 连接失败，请检查服务器地址与响应格式");
    return {
      ok: false,
      message: known.message,
      latencyMs,
      ...(known.hint === undefined ? {} : { detail: known.hint }),
    };
  }
}
