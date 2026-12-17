import { describe, expect, it } from "vitest";
import {
  MCP_PROTOCOL_VERSION,
  McpClient,
  McpClientError,
  discoverMcpTools,
  parseMcpHeaders,
  testMcpConnection,
} from "./mcp-client";

const MCP_URL = "https://mcp.example/mcp";

interface RecordedCall {
  method: string;
  body: any;
  headers: Headers;
  url: string;
}

function makeFetch(
  responder: (body: any, init: any) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? "GET", body, headers, url: String(input) });
    return responder(body, init);
  };
  return { fetchImpl, calls };
}

const fixtureTools = [
  {
    name: "venue_search",
    description: "查询场地余量",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
    effect: "read",
  },
  {
    name: "delete_booking",
    description: "取消预约",
    inputSchema: { type: "object" },
  },
  {
    name: "send_report",
    description: "发送报告",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: false },
  },
  {
    name: "write_note",
    description: "",
    inputSchema: { type: "object" },
    effect: "write",
  },
];

function mcpServer(tools: any[] = fixtureTools) {
  return makeFetch((body) => {
    switch (body?.method) {
      case "initialize":
        return Response.json(
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: "fixture-mcp", version: "1.2.3" },
            },
          },
          { headers: { "mcp-session-id": "session-1" } },
        );
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "tools/list":
        return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools } });
      case "tools/call":
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] },
        });
      default:
        throw new Error(`unexpected method ${String(body?.method)}`);
    }
  });
}

async function expectMcpError(promise: Promise<unknown>): Promise<McpClientError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(McpClientError);
    return error as McpClientError;
  }
  throw new Error("expected the MCP call to reject");
}

describe("McpClient", () => {
  it("runs initialize → notifications/initialized → tools/list → tools/call", async () => {
    const server = mcpServer();
    const client = new McpClient({
      url: MCP_URL,
      headers: { Authorization: "Bearer secret-token", "X-Trace": "abc" },
      fetch: server.fetchImpl,
    });

    const init = await client.initialize();
    expect(init.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.serverInfo).toEqual({ name: "fixture-mcp", version: "1.2.3" });
    await client.notifyInitialized();
    const tools = await client.listTools();
    const call = await client.callTool("venue_search", { query: "杭州" });

    expect(server.calls.map((call) => call.body.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
    ]);

    const initCall = server.calls[0]!;
    expect(initCall.method).toBe("POST");
    expect(initCall.url).toBe(MCP_URL);
    expect(initCall.headers.get("authorization")).toBe("Bearer secret-token");
    expect(initCall.headers.get("x-trace")).toBe("abc");
    expect(initCall.headers.get("content-type")).toContain("application/json");
    expect(initCall.headers.get("accept")).toContain("application/json");
    expect(initCall.headers.get("accept")).toContain("text/event-stream");
    expect(initCall.body).toMatchObject({
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "atoms-studio", version: "0.1.0" },
      },
    });
    expect(typeof initCall.body.id).toBe("number");

    const notificationCall = server.calls[1]!;
    expect(notificationCall.body.id).toBeUndefined();
    expect(notificationCall.headers.get("mcp-session-id")).toBe("session-1");
    expect(notificationCall.headers.get("mcp-protocol-version")).toBe(MCP_PROTOCOL_VERSION);

    const listCall = server.calls[2]!;
    expect(listCall.headers.get("mcp-session-id")).toBe("session-1");
    expect(listCall.body.id).toBe(2);
    expect(listCall.body.params).toEqual({});

    const toolCall = server.calls[3]!;
    expect(toolCall.body).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "venue_search", arguments: { query: "杭州" } },
    });

    expect(tools.map((tool) => tool.name)).toEqual(["venue_search", "delete_booking", "send_report", "write_note"]);
    expect(tools.map((tool) => tool.effect)).toEqual(["read", "write", "write", "write"]);
    expect(tools[0]?.inputSchema).toEqual(fixtureTools[0]!.inputSchema);
    expect(tools[1]?.description).toBe("取消预约");
    expect(call.content).toEqual([{ type: "text", text: JSON.stringify({ ok: true }) }]);
  });

  it("uses a non-default protocol version and client info when configured", async () => {
    const server = mcpServer([]);
    const client = new McpClient({
      url: MCP_URL,
      fetch: server.fetchImpl,
      protocolVersion: "2025-11-25",
      clientInfo: { name: "custom-client", version: "9.9.9" },
    });

    const init = await client.initialize();
    expect(server.calls[0]?.body.params.protocolVersion).toBe("2025-11-25");
    expect(server.calls[0]?.body.params.clientInfo).toEqual({ name: "custom-client", version: "9.9.9" });
    expect(init.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
  });

  it("accepts JSON-RPC results delivered as text/event-stream", async () => {
    const sse = [
      "event: message",
      'data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}',
      "",
      "event: message",
      'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"sse_tool","description":"from sse","inputSchema":{"type":"object"}}]}}',
      "",
    ].join("\n");
    const server = makeFetch(() => new Response(sse, { headers: { "content-type": "text/event-stream" } }));

    const tools = await new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools();
    expect(tools).toEqual([
      { name: "sse_tool", description: "from sse", inputSchema: { type: "object" }, effect: "read" },
    ]);
  });

  it("rejects an invalid URL with INVALID_URL", () => {
    expect(() => new McpClient({ url: "ftp://mcp.example/mcp" })).toThrowError(McpClientError);
    try {
      new McpClient({ url: "not a url" });
      throw new Error("expected constructor to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(McpClientError);
      expect((error as McpClientError).code).toBe("INVALID_URL");
    }
  });

  it("classifies a failed no-cors probe as a CORS failure", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (init?.mode === "no-cors") return new Response(null, { status: 200 });
      throw new TypeError("Failed to fetch");
    };
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: fetchImpl }).listTools());
    expect(error.code).toBe("CORS");
    expect(error.message).toContain("预检失败（CORS）");
  });

  it("classifies a transport failure whose probe also fails as a network failure", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: fetchImpl }).listTools());
    expect(error.code).toBe("NETWORK");
    expect(error.message).toContain("网络失败");
  });

  it.each([
    [-32601, /方法不存在/],
    [-32602, /参数错误/],
    [-32700, /解析失败/],
  ] as const)("maps JSON-RPC error %i to a readable client error", async (rpcCode, pattern) => {
    const server = makeFetch((body) =>
      Response.json({ jsonrpc: "2.0", id: body.id, error: { code: rpcCode, message: "server says no" } }),
    );
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools());
    expect(error.code).toBe("JSON_RPC");
    expect(error.rpcCode).toBe(rpcCode);
    expect(error.message).toMatch(pattern);
  });

  it("maps an unknown JSON-RPC error code without losing the code", async () => {
    const server = makeFetch((body) =>
      Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "boom" } }),
    );
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools());
    expect(error.code).toBe("JSON_RPC");
    expect(error.rpcCode).toBe(-32000);
    expect(error.message).toContain("boom");
  });

  it("times out a request after the configured timeout", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    const error = await expectMcpError(
      new McpClient({ url: MCP_URL, fetch: fetchImpl, timeoutMs: 20 }).listTools(),
    );
    expect(error.code).toBe("TIMEOUT");
    expect(error.message).toContain("超时");
  });

  it("reports an external abort as ABORTED", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    const controller = new AbortController();
    const pending = new McpClient({ url: MCP_URL, fetch: fetchImpl, timeoutMs: 500 }).listTools(controller.signal);
    controller.abort();
    const error = await expectMcpError(pending);
    expect(error.code).toBe("ABORTED");
  });

  it("reports non-2xx responses as HTTP errors with their status", async () => {
    const server = makeFetch(() => new Response("nope", { status: 503 }));
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools());
    expect(error.code).toBe("HTTP");
    expect(error.status).toBe(503);
    expect(error.message).toContain("503");
  });

  it("reports a non-JSON 200 response as a protocol error", async () => {
    const server = makeFetch(() => new Response("<html>hi</html>", { status: 200 }));
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools());
    expect(error.code).toBe("PROTOCOL");
  });

  it("reports a response with a mismatched id as a protocol error", async () => {
    const server = makeFetch(() =>
      Response.json({ jsonrpc: "2.0", id: 99, result: { tools: [] } }),
    );
    const error = await expectMcpError(new McpClient({ url: MCP_URL, fetch: server.fetchImpl }).listTools());
    expect(error.code).toBe("PROTOCOL");
  });
});

describe("MCP connection helpers", () => {
  it("discovers tools with server metadata", async () => {
    const server = mcpServer();
    const discovery = await discoverMcpTools({ url: MCP_URL, fetch: server.fetchImpl });

    expect(discovery.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(discovery.serverInfo).toEqual({ name: "fixture-mcp", version: "1.2.3" });
    expect(discovery.tools).toHaveLength(4);
    expect(server.calls.map((call) => call.body.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
  });

  it("returns a successful test result with latency and tool detail, without headers", async () => {
    const server = mcpServer([
      { name: "venue_search", description: "查场地", inputSchema: { type: "object" }, effect: "read" },
      { name: "booth_types", description: "查类型", inputSchema: { type: "object" }, effect: "read" },
    ]);
    const result = await testMcpConnection({
      url: MCP_URL,
      headers: { Authorization: "Bearer super-secret-token" },
      fetch: server.fetchImpl,
    });

    expect(result.ok).toBe(true);
    expect(result.message).toContain("2 个工具");
    expect(typeof result.latencyMs).toBe("number");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.detail).toContain("venue_search");
    expect(`${result.message}\n${result.detail ?? ""}`).not.toContain("super-secret-token");
  });

  it("returns a readable CORS failure without leaking custom headers", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (init?.mode === "no-cors") return new Response(null, { status: 200 });
      throw new TypeError("Failed to fetch");
    };
    const result = await testMcpConnection({
      url: MCP_URL,
      headers: { Authorization: "Bearer super-secret-token" },
      fetch: fetchImpl,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("预检失败（CORS）");
    expect(typeof result.latencyMs).toBe("number");
    expect(`${result.message}\n${result.detail ?? ""}`).not.toContain("super-secret-token");
  });

  it("returns a readable timeout result", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    const result = await testMcpConnection({ url: MCP_URL, fetch: fetchImpl, timeoutMs: 20 });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/超时/);
  });
});

describe("parseMcpHeaders", () => {
  it("treats empty input as no headers", () => {
    expect(parseMcpHeaders(undefined)).toEqual({ ok: true, headers: {} });
    expect(parseMcpHeaders("   ")).toEqual({ ok: true, headers: {} });
  });

  it("parses a JSON object of string headers", () => {
    expect(parseMcpHeaders('{"Authorization":"Bearer abc","X-Trace":"1"}')).toEqual({
      ok: true,
      headers: { Authorization: "Bearer abc", "X-Trace": "1" },
    });
  });

  it("rejects invalid JSON, non-objects and non-string values", () => {
    expect(parseMcpHeaders("not json").ok).toBe(false);
    expect(parseMcpHeaders("[]").ok).toBe(false);
    expect(parseMcpHeaders('{"X-Trace":1}').ok).toBe(false);
    expect(parseMcpHeaders("null").ok).toBe(false);
  });
});
