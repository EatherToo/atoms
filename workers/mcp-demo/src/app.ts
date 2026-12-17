import { InvalidParamsError, MOCK_TOOLS, callMockTool } from "./tools";

export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
export const SERVER_INFO = { name: "atoms-mcp-demo", version: "0.1.0" } as const;
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, accept, mcp-protocol-version, mcp-session-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

type RpcId = string | number | null;

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function emptyResponse(status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...CORS_HEADERS, ...extraHeaders } });
}

function rpcError(
  id: RpcId,
  code: number,
  message: string,
  status = 200,
  data?: unknown,
): Response {
  return jsonResponse(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        ...(data === undefined ? {} : { data }),
      },
    },
    status,
  );
}

function rpcResult(id: RpcId, result: unknown): Response {
  return jsonResponse({ jsonrpc: "2.0", id, result });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeId(value: unknown): RpcId | undefined {
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  return undefined;
}

function initialize(params: Record<string, unknown>): Record<string, unknown> {
  const requested = params.protocolVersion;
  if (requested !== undefined && typeof requested !== "string") {
    throw new InvalidParamsError("protocolVersion 必须为字符串");
  }
  const protocolVersion =
    typeof requested === "string" && requested.trim() !== ""
      ? requested.trim()
      : DEFAULT_PROTOCOL_VERSION;
  return {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: SERVER_INFO,
  };
}

async function handleMcpPost(request: Request): Promise<Response> {
  let message: unknown;
  try {
    message = await request.json();
  } catch {
    return rpcError(null, -32700, "Parse error", 400);
  }

  if (!isRecord(message)) {
    return rpcError(null, -32600, "Invalid Request", 400);
  }

  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  const id = normalizeId(message.id);
  if (hasId && id === undefined) {
    return rpcError(null, -32600, "Invalid Request", 400);
  }
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return rpcError(hasId ? (id ?? null) : null, -32600, "Invalid Request", 400);
  }

  const method = message.method;

  // Notifications get no JSON-RPC response; initialized specifically is 202 with an empty body.
  if (method === "notifications/initialized" || !hasId) {
    return emptyResponse(202);
  }

  const rpcId = id ?? null;
  let params: Record<string, unknown>;
  if (message.params === undefined) {
    params = {};
  } else if (isRecord(message.params)) {
    params = message.params;
  } else {
    return rpcError(rpcId, -32602, "Invalid params", 200);
  }

  try {
    switch (method) {
      case "initialize":
        return rpcResult(rpcId, initialize(params));
      case "ping":
        return rpcResult(rpcId, {});
      case "tools/list":
        return rpcResult(rpcId, { tools: MOCK_TOOLS });
      case "tools/call": {
        if (typeof params.name !== "string" || params.name.trim() === "") {
          return rpcError(rpcId, -32602, "Invalid params: name is required", 200);
        }
        const rawArgs = params.arguments === undefined ? {} : params.arguments;
        if (!isRecord(rawArgs)) {
          return rpcError(rpcId, -32602, "Invalid params: arguments must be an object", 200);
        }
        const payload = callMockTool(params.name, rawArgs);
        return rpcResult(rpcId, {
          content: [{ type: "text", text: JSON.stringify(payload) }],
        });
      }
      default:
        return rpcError(rpcId, -32601, `Method not found: ${method}`, 200);
    }
  } catch (error) {
    if (error instanceof InvalidParamsError) {
      return rpcError(rpcId, -32602, error.message, 200);
    }
    return rpcError(rpcId, -32603, "Internal error", 200);
  }
}

export async function handleRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return emptyResponse(204);

  const { pathname } = new URL(request.url);

  if (pathname === "/health") {
    if (request.method !== "GET") {
      return jsonResponse(
        { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "GET only" } },
        405,
        { allow: "GET, OPTIONS" },
      );
    }
    return jsonResponse({
      ok: true,
      data: {
        status: "ok",
        service: SERVER_INFO.name,
        version: SERVER_INFO.version,
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        tools: MOCK_TOOLS.map((tool) => tool.name),
      },
    });
  }

  if (pathname === "/mcp") {
    if (request.method !== "POST") {
      return jsonResponse(
        { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "POST only" } },
        405,
        { allow: "POST, OPTIONS" },
      );
    }
    return handleMcpPost(request);
  }

  return jsonResponse({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }, 404);
}
