import { describe, expect, it } from "vitest";
import { handleRequest } from "./app";
import worker from "./index";

const MCP_URL = "https://mcp-demo.example/mcp";
const HEALTH_URL = "https://mcp-demo.example/health";

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface RpcResponse {
  jsonrpc: string;
  id: string | number | null;
  result?: any;
  error?: RpcError;
}

function mcpRequest(body: unknown): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function rpc(method: string, params?: unknown, id: number | string = 1): Promise<{ response: Response; body: RpcResponse }> {
  const message = params === undefined
    ? { jsonrpc: "2.0", id, method }
    : { jsonrpc: "2.0", id, method, params };
  const response = await handleRequest(mcpRequest(message));
  return { response, body: (await response.json()) as RpcResponse };
}

async function callTool(name: string, args?: unknown, id = 1) {
  return rpc("tools/call", args === undefined ? { name } : { name, arguments: args }, id);
}

function toolPayload(body: RpcResponse): any {
  const text = body.result?.content?.[0]?.text;
  expect(typeof text).toBe("string");
  return JSON.parse(text);
}

describe("mcp-demo · routes and CORS", () => {
  it("serves health without a database", async () => {
    const response = await handleRequest(new Request(HEALTH_URL));
    const body = (await response.json()) as any;

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe("ok");
    expect(body.data.tools).toEqual(["venue_search", "booth_types", "event_almanac"]);
  });

  it("answers OPTIONS preflight with the documented CORS headers", async () => {
    const response = await handleRequest(new Request(MCP_URL, { method: "OPTIONS" }));

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "content-type, accept, mcp-protocol-version, mcp-session-id",
    );
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, GET, OPTIONS");
  });

  it("returns 404 for unknown paths and 405 for non-POST /mcp", async () => {
    const missing = await handleRequest(new Request("https://mcp-demo.example/nope"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("access-control-allow-origin")).toBe("*");

    const wrongMethod = await handleRequest(new Request(MCP_URL, { method: "GET" }));
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toContain("POST");
    expect(wrongMethod.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("exposes the worker entrypoint", async () => {
    const response = await worker.fetch(new Request(HEALTH_URL));
    expect(response.status).toBe(200);
  });
});

describe("mcp-demo · JSON-RPC lifecycle", () => {
  it("initializes with the client protocolVersion and required capabilities", async () => {
    const { response, body } = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "atoms-test", version: "1.0.0" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBe(1);
    expect(body.result.protocolVersion).toBe("2025-11-25");
    expect(body.result.capabilities).toEqual({ tools: {} });
    expect(body.result.serverInfo.name).toBe("atoms-mcp-demo");
    expect(typeof body.result.serverInfo.version).toBe("string");
  });

  it("defaults the echoed protocolVersion to 2025-03-26", async () => {
    const { body } = await rpc("initialize");
    expect(body.result.protocolVersion).toBe("2025-03-26");
  });

  it("accepts notifications/initialized with 202 and an empty body", async () => {
    const response = await handleRequest(mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }));

    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("answers ping with an empty result object", async () => {
    const { body } = await rpc("ping", undefined, "ping-1");
    expect(body.id).toBe("ping-1");
    expect(body.result).toEqual({});
  });

  it("echoes string and numeric request ids", async () => {
    const stringId = await rpc("ping", undefined, "abc");
    expect(stringId.body.id).toBe("abc");
    const numericId = await rpc("ping", undefined, 42);
    expect(numericId.body.id).toBe(42);
  });
});

describe("mcp-demo · tools/list", () => {
  it("lists three read tools with JSON schemas and optional-parameter descriptions", async () => {
    const { body } = await rpc("tools/list", {});
    const tools = body.result.tools as any[];

    expect(tools.map((tool) => tool.name)).toEqual(["venue_search", "booth_types", "event_almanac"]);
    for (const tool of tools) {
      expect(tool.effect).toBe("read");
      expect(typeof tool.description).toBe("string");
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe("object");
      expect(Array.isArray(tool.inputSchema.required)).toBe(true);
      expect(tool.inputSchema.required).toEqual([]);
      expect(tool.inputSchema.additionalProperties).toBe(false);
      for (const property of Object.values(tool.inputSchema.properties as Record<string, any>)) {
        expect(typeof property.description).toBe("string");
        expect(property.description.length).toBeGreaterThan(0);
      }
    }

    const venueSearch = tools.find((tool) => tool.name === "venue_search")!;
    expect(Object.keys(venueSearch.inputSchema.properties).sort()).toEqual(["date", "query", "type"]);
    expect(venueSearch.inputSchema.properties.date.pattern).toBe("^\\d{4}-\\d{2}-\\d{2}$");
    expect(venueSearch.inputSchema.properties.type.enum).toEqual(["handmade", "food", "vintage", "workshop"]);
    const almanac = tools.find((tool) => tool.name === "event_almanac")!;
    expect(almanac.inputSchema.properties.month.pattern).toBe("^\\d{4}-(0[1-9]|1[0-2])$");
  });
});

describe("mcp-demo · tools/call", () => {
  it("returns tools/call payloads as a single JSON text content block", async () => {
    const { body } = await callTool("venue_search", {});
    expect(body.result.content).toHaveLength(1);
    expect(body.result.content[0].type).toBe("text");
    const payload = toolPayload(body);
    expect(payload.count).toBeGreaterThan(0);
    expect(payload.results).toHaveLength(payload.count);
    for (const result of payload.results) {
      expect(typeof result.venue).toBe("string");
      expect(typeof result.remaining).toBe("number");
      expect(typeof result.boothType).toBe("string");
    }
  });

  it("filters venue_search by query, type and date", async () => {
    const all = toolPayload((await callTool("venue_search", {})).body);

    const byQuery = toolPayload((await callTool("venue_search", { query: "杭州" })).body);
    expect(byQuery.count).toBeGreaterThan(0);
    expect(byQuery.count).toBeLessThan(all.count);
    expect(byQuery.results.every((result: any) => result.city === "杭州")).toBe(true);

    const byType = toolPayload((await callTool("venue_search", { type: "food" })).body);
    expect(byType.count).toBeGreaterThan(0);
    expect(byType.results.every((result: any) => result.boothType === "food")).toBe(true);
    expect(byType.results.every((result: any) => result.boothTypeName === "轻食摊位")).toBe(true);

    const byDate = toolPayload((await callTool("venue_search", { date: "2026-03-21" })).body);
    expect(byDate.count).toBeGreaterThan(0);
    expect(byDate.results.every((result: any) => result.date === "2026-03-21")).toBe(true);

    const combined = toolPayload(
      (await callTool("venue_search", { query: "杭州", type: "handmade", date: "2026-03-21" })).body,
    );
    expect(combined.count).toBe(1);
    expect(combined.results[0]).toMatchObject({ city: "杭州", boothType: "handmade", date: "2026-03-21" });
  });

  it("returns an empty list rather than failing when no venue matches", async () => {
    const payload = toolPayload((await callTool("venue_search", { query: "不存在的关键词xyz" })).body);
    expect(payload).toMatchObject({ count: 0, results: [] });
  });

  it("lists booth types with prices and inclusions", async () => {
    const payload = toolPayload((await callTool("booth_types", {})).body);
    expect(payload.count).toBe(4);
    expect(payload.types.map((type: any) => type.id)).toEqual(["handmade", "food", "vintage", "workshop"]);
    for (const type of payload.types) {
      expect(type.price).toBeGreaterThan(0);
      expect(type.currency).toBe("CNY");
      expect(Array.isArray(type.includes)).toBe(true);
      expect(type.includes.length).toBeGreaterThan(0);
    }
  });

  it("filters event_almanac by month and lists all months when omitted", async () => {
    const all = toolPayload((await callTool("event_almanac", {})).body);
    expect(all.count).toBeGreaterThanOrEqual(3);
    expect(all.entries.map((entry: any) => entry.month)).toEqual(["2026-03", "2026-04", "2026-05"]);

    const march = toolPayload((await callTool("event_almanac", { month: "2026-03" })).body);
    expect(march.count).toBe(1);
    expect(march.entries[0].month).toBe("2026-03");
    expect(typeof march.entries[0].weather).toBe("string");
    expect(march.entries[0].events.length).toBeGreaterThan(0);
    expect(march.entries[0].tips.length).toBeGreaterThan(0);

    const empty = toolPayload((await callTool("event_almanac", { month: "2026-12" })).body);
    expect(empty).toMatchObject({ count: 0, entries: [] });
  });
});

describe("mcp-demo · JSON-RPC errors", () => {
  it("returns -32700 for invalid JSON and still sends CORS headers", async () => {
    const response = await handleRequest(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
    );
    const body = (await response.json()) as RpcResponse;

    expect(response.status).toBe(400);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(body.error?.code).toBe(-32700);
    expect(body.id).toBeNull();
  });

  it("returns -32601 for an unknown method", async () => {
    const { body } = await rpc("tools/nope", {});
    expect(body.error?.code).toBe(-32601);
    expect(body.error?.message).toMatch(/method/i);
    expect(body.id).toBe(1);
  });

  it("returns -32600 for malformed requests and batches", async () => {
    const invalidVersion = await rpcWith({ jsonrpc: "1.0", id: 1, method: "ping" });
    expect(invalidVersion.error?.code).toBe(-32600);

    const batch = await handleRequest(mcpRequest([{ jsonrpc: "2.0", id: 1, method: "ping" }]));
    const batchBody = (await batch.json()) as RpcResponse;
    expect(batchBody.error?.code).toBe(-32600);
  });

  it("returns -32602 for missing or unknown tool parameters", async () => {
    const missingName = await rpc("tools/call", {});
    expect(missingName.body.error?.code).toBe(-32602);

    const unknownTool = await callTool("does_not_exist", {});
    expect(unknownTool.body.error?.code).toBe(-32602);

    const notObject = await callTool("venue_search", []);
    expect(notObject.body.error?.code).toBe(-32602);
  });

  it("returns -32602 for invalid argument types, formats and values", async () => {
    const cases: Array<[string, unknown]> = [
      ["venue_search", { query: 42 }],
      ["venue_search", { date: "2026/03/14" }],
      ["venue_search", { date: "2026-02-30" }],
      ["venue_search", { type: "bogus" }],
      ["venue_search", { unknown: true }],
      ["booth_types", { extra: true }],
      ["event_almanac", { month: "2026-13" }],
    ];
    for (const [name, args] of cases) {
      const { body } = await callTool(name, args);
      expect(body.error, `${name} ${JSON.stringify(args)}`).toBeDefined();
      expect(body.error?.code, `${name} ${JSON.stringify(args)}`).toBe(-32602);
    }

    const invalidParams = await rpc("tools/call", "not-an-object");
    expect(invalidParams.body.error?.code).toBe(-32602);
  });

  it("keeps CORS headers on JSON-RPC error responses", async () => {
    const { response } = await rpc("tools/nope", {});
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("content-type")).toContain("application/json");
  });
});

async function rpcWith(message: unknown): Promise<RpcResponse> {
  const response = await handleRequest(mcpRequest(message));
  return (await response.json()) as RpcResponse;
}
