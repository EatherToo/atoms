import { describe, expect, it } from "vitest";
import type { AgentTool, ToolContext } from "@atoms/agent-loop";
import type { ToolDescriptor } from "@atoms/connector-spec";
import {
  buildMcpAgentTools,
  mcpContentText,
  mcpResultSummary,
  mcpToolName,
} from "./mcp-tools";
import type { McpToolInvoker } from "./mcp-tools";

const readTool: ToolDescriptor = {
  name: "venue_search",
  description: "查询场地余量",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: [] },
  effect: "read",
};

const nameWriteTool: ToolDescriptor = {
  name: "create_booking",
  description: "创建预约",
  inputSchema: { type: "object", properties: {} },
  effect: "read",
};

const declaredWriteTool: ToolDescriptor = {
  name: "venue_search",
  description: "显式标记为写",
  inputSchema: { type: "object", properties: {} },
  effect: "write",
};

function context(signal: AbortSignal = new AbortController().signal): ToolContext {
  return { invocationId: "inv-1", runId: "run-1", signal, emitProgress: () => {} };
}

function fakeInvoker(
  handler: McpToolInvoker["callTool"],
): { invoker: McpToolInvoker; calls: Array<{ name: string; args: Record<string, unknown>; signal?: AbortSignal }> } {
  const calls: Array<{ name: string; args: Record<string, unknown>; signal?: AbortSignal }> = [];
  const invoker: McpToolInvoker = {
    async callTool(name, args, signal) {
      calls.push({ name, args, signal });
      return handler(name, args, signal);
    },
  };
  return { invoker, calls };
}

describe("mcpToolName", () => {
  it("prefixes the server id and replaces non-alphanumeric characters", () => {
    expect(mcpToolName("my server-1", "venue search/v2")).toBe("mcp__my_server_1__venue_search_v2");
    expect(mcpToolName("srv", "venue_search")).toBe("mcp__srv__venue_search");
  });

  it("preserves case and digits", () => {
    expect(mcpToolName("Srv2", "getHTTP2")).toBe("mcp__Srv2__getHTTP2");
  });
});

describe("MCP text helpers", () => {
  it("joins text content blocks and ignores other block types", () => {
    expect(
      mcpContentText({
        content: [
          { type: "text", text: "first" },
          { type: "image", data: "..." },
          { type: "text", text: "second" },
        ],
      }),
    ).toBe("first\nsecond");
    expect(mcpContentText({ content: [] })).toBe("");
  });

  it("collapses whitespace and truncates the summary to 200 characters by default", () => {
    expect(mcpResultSummary("  hello\n  world  ")).toBe("hello world");
    expect(mcpResultSummary("x".repeat(500))).toHaveLength(200);
    expect(mcpResultSummary("abcdef", 3)).toBe("abc");
  });
});

describe("buildMcpAgentTools", () => {
  it("adapts only enabled servers with tools and marks write-like tools for confirmation", () => {
    const { invoker } = fakeInvoker(async () => ({ content: [] }));
    const tools = buildMcpAgentTools(
      [
        {
          id: "srv-1",
          name: "主服务器",
          url: "https://a.example/mcp",
          enabled: true,
          tools: [readTool, nameWriteTool, declaredWriteTool],
        },
        { id: "srv-2", url: "https://b.example/mcp", enabled: false, tools: [readTool] },
        { id: "srv-3", url: "https://c.example/mcp", enabled: true, tools: [] },
        { id: "srv-4", url: "https://d.example/mcp", tools: [{ ...readTool, name: "booth_types", description: "" }] },
      ],
      { clients: { "srv-1": invoker } },
    );

    expect(tools.map((tool) => tool.name)).toEqual([
      "mcp__srv_1__venue_search",
      "mcp__srv_1__create_booking",
      "mcp__srv_1__venue_search",
      "mcp__srv_4__booth_types",
    ]);
    expect(tools.map((tool) => tool.effect)).toEqual(["read", "write", "write", "read"]);
    expect(tools.map((tool) => tool.execution)).toEqual(["parallel", "exclusive", "exclusive", "parallel"]);

    expect(tools[0]).toMatchObject({ description: "查询场地余量" });
    expect(tools[0]?.inputSchema).toEqual(readTool.inputSchema);
    expect(tools[3]?.description.length).toBeGreaterThan(0);
    for (const tool of tools) expect(typeof tool.execute).toBe("function");
  });

  it("executes a read tool through the injected invoker and passes the abort signal", async () => {
    const longText = `第一行\n${"x".repeat(500)}`;
    const { invoker, calls } = fakeInvoker(async () => ({
      content: [{ type: "text", text: longText }],
    }));
    const [tool] = buildMcpAgentTools(
      [{ id: "srv", url: "https://mcp.example/mcp", tools: [readTool] }],
      { clients: { srv: invoker } },
    );
    expect(tool).toBeDefined();

    const signal = new AbortController().signal;
    const result = await tool!.execute({ query: "杭州" }, context(signal));

    expect(calls).toEqual([{ name: "venue_search", args: { query: "杭州" }, signal }]);
    expect(result.outcome).toBe("succeeded");
    expect(result.content).toBe(longText);
    expect(result.content.length).toBeGreaterThan(200);
    const data = result.data as { summary?: string } | undefined;
    expect(data?.summary).toBe(mcpResultSummary(longText));
    expect(data?.summary).toHaveLength(200);
  });

  it("uses a fallback payload when the tool returns no text blocks", async () => {
    const { invoker } = fakeInvoker(async () => ({
      content: [{ type: "image", data: "abc" }],
      structuredContent: { count: 2 },
    }));
    const [tool] = buildMcpAgentTools(
      [{ id: "srv", url: "https://mcp.example/mcp", tools: [readTool] }],
      { clients: { srv: invoker } },
    );

    const result = await tool!.execute({}, context());
    expect(result.outcome).toBe("succeeded");
    expect(result.content).toContain("\"count\":2");
  });

  it("turns MCP isError responses into failed results with the error text", async () => {
    const { invoker } = fakeInvoker(async () => ({
      content: [{ type: "text", text: "场地不存在" }],
      isError: true,
    }));
    const [tool] = buildMcpAgentTools(
      [{ id: "srv", url: "https://mcp.example/mcp", tools: [readTool] }],
      { clients: { srv: invoker } },
    );

    const result = await tool!.execute({}, context());
    expect(result.outcome).toBe("failed");
    expect(result.content).toBe("场地不存在");
  });

  it("converts a thrown client error into a failed ToolResult instead of throwing", async () => {
    const { invoker } = fakeInvoker(async () => {
      throw new Error("参数错误（JSON-RPC -32602）：date 无效");
    });
    const [tool] = buildMcpAgentTools(
      [{ id: "srv", url: "https://mcp.example/mcp", tools: [readTool] }],
      { clients: { srv: invoker } },
    );

    const result = await tool!.execute({}, context());
    expect(result.outcome).toBe("failed");
    expect(result.content).toContain("参数错误");
    expect(result.content).toContain("venue_search");
  });

  it("returns cancelled without calling the server when the context signal is already aborted", async () => {
    const { invoker, calls } = fakeInvoker(async () => ({ content: [] }));
    const [tool] = buildMcpAgentTools(
      [{ id: "srv", url: "https://mcp.example/mcp", tools: [readTool] }],
      { clients: { srv: invoker } },
    );
    const controller = new AbortController();
    controller.abort();

    const result = await tool!.execute({}, context(controller.signal));
    expect(result.outcome).toBe("cancelled");
    expect(calls).toHaveLength(0);
  });

  it("lazily connects a fetch-based MCP client and reuses it across calls", async () => {
    const methods: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { id?: number; method: string };
      methods.push(body.method);
      switch (body.method) {
        case "initialize":
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2025-03-26",
                capabilities: { tools: {} },
                serverInfo: { name: "fake", version: "1" },
              },
            },
            { headers: { "mcp-session-id": "session-1" } },
          );
        case "notifications/initialized":
          return new Response(null, { status: 202 });
        case "tools/call":
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify({ count: 1 }) }] },
          });
        default:
          throw new Error(`unexpected method ${body.method}`);
      }
    };

    const [tool] = buildMcpAgentTools(
      [{ id: "demo", url: "https://mcp.example/mcp", tools: [readTool] }],
      { fetch: fetchImpl },
    );
    expect(tool).toBeDefined();
    expect(methods).toEqual([]);

    const first = await tool!.execute({ query: "杭州" }, context());
    expect(first.outcome).toBe("succeeded");
    expect(methods).toEqual(["initialize", "notifications/initialized", "tools/call"]);

    const second = await tool!.execute({}, context());
    expect(second.outcome).toBe("succeeded");
    expect(methods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call",
    ]);
  });

  it("returns an AgentTool array that can be passed to the agent loop", () => {
    const tools: AgentTool[] = buildMcpAgentTools([], {});
    expect(tools).toEqual([]);
  });
});
