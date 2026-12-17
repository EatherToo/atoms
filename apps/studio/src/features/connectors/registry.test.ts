import { describe, expect, it } from "vitest";
import {
  CONNECTORS,
  CONNECTOR_GROUPS,
  CUSTOM_MCP_CONNECTOR,
  MCP_CONFIG_FIELDS,
  MCP_CONNECTOR,
  MODEL_BASE_URL_PLACEHOLDERS,
  MODEL_CONFIG_FIELDS,
  MODEL_CONNECTOR,
  PLANNED_CONNECTORS,
  deriveMcpServerName,
  findConnector,
  isPlannedConnector,
} from "./registry";

describe("connector registry cards", () => {
  it("exposes the three usable definitions in a stable order", () => {
    expect(CONNECTORS.map((connector) => connector.id)).toEqual([
      "model.openai-compatible",
      "mcp.http",
      "mcp.custom",
    ]);
    expect(CONNECTORS.map((connector) => connector.kind)).toEqual(["model", "mcp", "mcp"]);
    expect(CONNECTORS).toEqual([MODEL_CONNECTOR, MCP_CONNECTOR, CUSTOM_MCP_CONNECTOR]);
  });

  it("uses the documented copy for the model and MCP cards", () => {
    expect(MODEL_CONNECTOR).toMatchObject({
      name: "模型服务",
      subtitle: "Model Service",
      description:
        "填写 API URL 与 Key，连接 OpenAI 兼容、Responses 或 Anthropic 端点；Agent 在你的浏览器里直连。",
    });
    expect(MCP_CONNECTOR).toMatchObject({
      name: "MCP 服务",
      subtitle: "MCP Server",
      description: "连接 Streamable HTTP MCP 服务器，把工具挂到 Agent 上（生成时调用）。",
    });
    expect(CUSTOM_MCP_CONNECTOR.name).toBe("自定义 MCP 服务");
    expect(CUSTOM_MCP_CONNECTOR.description).toContain("URL");
    for (const connector of CONNECTORS) {
      expect(typeof connector.icon).toBe("string");
      expect(connector.icon.length).toBeGreaterThan(0);
      expect(typeof connector.test).toBe("function");
    }
  });

  it("defines the model config fields from doc 10 §4.1", () => {
    expect(MODEL_CONNECTOR.configSchema).toBe(MODEL_CONFIG_FIELDS);
    expect(MODEL_CONFIG_FIELDS.map((field) => field.key)).toEqual([
      "protocol",
      "baseUrl",
      "apiKey",
      "model",
    ]);

    const protocol = MODEL_CONFIG_FIELDS.find((field) => field.key === "protocol")!;
    expect(protocol.type).toBe("select");
    expect(protocol.required).toBe(true);
    expect(protocol.defaultValue).toBe("openai-chat");
    expect(protocol.options?.map((option) => option.value)).toEqual([
      "openai-chat",
      "openai-responses",
      "anthropic",
    ]);
    expect(protocol.options?.map((option) => option.label)).toEqual([
      "OpenAI 兼容（Chat Completions）",
      "OpenAI Responses",
      "Anthropic",
    ]);

    const baseUrl = MODEL_CONFIG_FIELDS.find((field) => field.key === "baseUrl")!;
    expect(baseUrl).toMatchObject({ type: "url", required: true });

    const apiKey = MODEL_CONFIG_FIELDS.find((field) => field.key === "apiKey")!;
    expect(apiKey).toMatchObject({ type: "password", required: true, secret: true });
    expect(apiKey.help).toContain("IndexedDB");
    expect(apiKey.help).toContain("不会上传到任何服务器");

    const model = MODEL_CONFIG_FIELDS.find((field) => field.key === "model")!;
    expect(model).toMatchObject({ type: "text", required: true });
    expect(model.suggestions?.length).toBeGreaterThan(0);
    expect(model.suggestions).toContain("gpt-4o-mini");
  });

  it("provides a per-protocol Base URL placeholder map", () => {
    expect(MODEL_BASE_URL_PLACEHOLDERS).toEqual({
      "openai-chat": "https://api.openai.com/v1",
      "openai-responses": "https://api.openai.com/v1",
      anthropic: "https://api.anthropic.com",
    });
  });

  it("defines the MCP fields with optional name, required url and optional headers JSON", () => {
    expect(MCP_CONNECTOR.configSchema).toBe(MCP_CONFIG_FIELDS);
    expect(CUSTOM_MCP_CONNECTOR.configSchema).toBe(MCP_CONFIG_FIELDS);
    expect(MCP_CONFIG_FIELDS.map((field) => field.key)).toEqual(["name", "url", "headers"]);

    const url = MCP_CONFIG_FIELDS.find((field) => field.key === "url")!;
    expect(url).toMatchObject({ type: "url", required: true });
    expect(url.placeholder).toContain("/mcp");

    const name = MCP_CONFIG_FIELDS.find((field) => field.key === "name")!;
    expect(name.required).toBe(false);
    const headers = MCP_CONFIG_FIELDS.find((field) => field.key === "headers")!;
    expect(headers.required).toBe(false);
    expect(headers.type).toBe("text");
  });
});

describe("planned connector cards", () => {
  it("shows three grey, non-interactive cards with the documented descriptions", () => {
    expect(PLANNED_CONNECTORS).toHaveLength(3);
    expect(PLANNED_CONNECTORS.map((card) => card.name)).toEqual([
      "Stripe 支付",
      "GitHub 同步",
      "Supabase 后端",
    ]);
    expect(PLANNED_CONNECTORS.map((card) => card.description)).toEqual([
      "收取付款与订阅；financial 契约已预留（per-call 授权 + 金额上限），本期未接入。",
      "把生成的单文件应用导出为仓库并同步。",
      "为应用接入数据库、登录与存储。",
    ]);
    for (const card of PLANNED_CONNECTORS) {
      expect(card.planned).toBe(true);
      expect(typeof card.icon).toBe("string");
      expect(card).not.toHaveProperty("test");
      expect(card).not.toHaveProperty("configSchema");
    }
    expect(new Set(PLANNED_CONNECTORS.map((card) => card.id)).size).toBe(3);
  });

  it("groups available, custom and planned cards without overlap", () => {
    expect(CONNECTOR_GROUPS.map((group) => group.id)).toEqual(["available", "custom", "planned"]);
    expect(CONNECTOR_GROUPS.map((group) => group.items.length)).toEqual([2, 1, 3]);
    expect(CONNECTOR_GROUPS[0]?.items.map((card) => card.id)).toEqual([
      "model.openai-compatible",
      "mcp.http",
    ]);
    expect(CONNECTOR_GROUPS[1]?.items[0]).toBe(CUSTOM_MCP_CONNECTOR);
    expect(CONNECTOR_GROUPS[2]?.items).toBe(PLANNED_CONNECTORS);
    const ids = CONNECTOR_GROUPS.flatMap((group) => group.items.map((card) => card.id));
    expect(new Set(ids).size).toBe(6);
  });
});

describe("registry helpers", () => {
  it("finds connectors by id and reports unknown ids as undefined", () => {
    expect(findConnector("model.openai-compatible")).toBe(MODEL_CONNECTOR);
    expect(findConnector("mcp.http")).toBe(MCP_CONNECTOR);
    expect(findConnector("mcp.custom")).toBe(CUSTOM_MCP_CONNECTOR);
    expect(findConnector("planned.stripe")).toBeUndefined();
  });

  it("narrows planned cards", () => {
    expect(isPlannedConnector(PLANNED_CONNECTORS[0]!)).toBe(true);
    expect(isPlannedConnector(MODEL_CONNECTOR)).toBe(false);
    expect(isPlannedConnector(CUSTOM_MCP_CONNECTOR)).toBe(false);
  });

  it("derives a default MCP server name from the host", () => {
    expect(deriveMcpServerName("https://atoms-mcp-demo.foo.workers.dev/mcp")).toBe(
      "atoms-mcp-demo.foo.workers.dev",
    );
    expect(deriveMcpServerName("http://localhost:8788/mcp")).toBe("localhost:8788");
    expect(deriveMcpServerName("not a url")).toBe("MCP Server");
  });
});

describe("connector test wiring", () => {
  it("rejects invalid model config before touching the network", async () => {
    const result = await MODEL_CONNECTOR.test({
      protocol: "openai-chat",
      baseUrl: "not-a-url",
      apiKey: "secret",
      model: "gpt-4o-mini",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("配置");
  });

  it("rejects invalid MCP headers JSON before touching the network", async () => {
    const result = await MCP_CONNECTOR.test({
      url: "https://mcp.example/mcp",
      headers: "{not json",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Headers");
  });

  it("rejects incomplete MCP config before touching the network", async () => {
    const result = await CUSTOM_MCP_CONNECTOR.test({});
    expect(result.ok).toBe(false);
    expect(result.message).toContain("配置");
  });
});
