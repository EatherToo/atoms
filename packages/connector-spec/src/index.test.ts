import { describe, expect, it } from "vitest";
import { toolRequiresConfirmation, validateConfig, validateConnectorConfig } from "./index";
import type { ConfigField } from "./index";

const fields: ConfigField[] = [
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
  },
  { key: "baseUrl", label: "Base URL", type: "url", required: true },
  { key: "apiKey", label: "API Key", type: "password", required: true, secret: true },
  { key: "model", label: "模型", type: "text", required: true },
  { key: "note", label: "备注", type: "text", required: false },
];

describe("validateConnectorConfig", () => {
  it("applies defaults, trims strings and returns only schema keys", () => {
    const result = validateConnectorConfig(fields, {
      baseUrl: "  https://api.example.com/v1  ",
      apiKey: "  sk-secret-value  ",
      model: "  gpt-4o-mini  ",
      unknownField: "ignored",
    });

    expect(result).toEqual({
      ok: true,
      data: {
        protocol: "openai-chat",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-secret-value",
        model: "gpt-4o-mini",
        note: "",
      },
    });
  });

  it("treats blank required fields as missing", () => {
    const result = validateConnectorConfig(fields, { protocol: "   ", model: "\t" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.protocol).toBeUndefined();
    expect(result.errors.model).toMatch(/模型/);
    expect(result.errors.baseUrl).toBeDefined();
    expect(result.errors.apiKey).toBeDefined();
  });

  it("uses a field default when the value is blank", () => {
    const result = validateConnectorConfig(fields, {
      protocol: "   ",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-secret-value",
      model: "gpt-4o-mini",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.protocol).toBe("openai-chat");
  });

  it("rejects a non-http(s) URL", () => {
    for (const baseUrl of ["not a url", "ftp://example.com/v1", "javascript:alert(1)"]) {
      const result = validateConnectorConfig(fields, {
        baseUrl,
        apiKey: "sk-secret-value",
        model: "gpt-4o-mini",
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.baseUrl).toMatch(/URL/);
    }
  });

  it("accepts http and https URLs with paths", () => {
    for (const baseUrl of ["http://localhost:11434/v1", "https://gateway.example.com/openai/v1"]) {
      const result = validateConnectorConfig(fields, {
        baseUrl,
        apiKey: "sk-secret-value",
        model: "gpt-4o-mini",
      });
      expect(result.ok).toBe(true);
    }
  });

  it("rejects a select value outside its options", () => {
    const result = validateConnectorConfig(fields, {
      protocol: "grpc",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-secret-value",
      model: "gpt-4o-mini",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.protocol).toMatch(/协议/);
  });

  it("rejects non-string values", () => {
    const result = validateConnectorConfig(fields, {
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-secret-value",
      model: 42,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.model).toBeDefined();
  });

  it("validates optional fields only when they have a value", () => {
    const optionalUrl: ConfigField = { key: "proxy", label: "代理", type: "url", required: false };
    expect(validateConnectorConfig([optionalUrl], {}).ok).toBe(true);

    const invalid = validateConnectorConfig([optionalUrl], { proxy: "nope" });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.errors.proxy).toBeDefined();
  });

  it("never puts a secret value into an error message", () => {
    const secret = "very-private-api-key-value";
    const result = validateConnectorConfig(fields, {
      baseUrl: "not-a-url",
      apiKey: secret,
      model: "",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(JSON.stringify(result.errors)).not.toContain(secret);
    }
  });

  it("reports all errors keyed by field", () => {
    const result = validateConnectorConfig(fields, {});

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors).sort()).toEqual(["apiKey", "baseUrl", "model"]);
    }
  });

  it("is exported under the validateConfig alias", () => {
    expect(validateConfig).toBe(validateConnectorConfig);
  });
});

describe("toolRequiresConfirmation", () => {
  it("requires confirmation for declared writes", () => {
    expect(toolRequiresConfirmation("venue_search", "write")).toBe(true);
  });

  it("does not require confirmation for declared read tools", () => {
    expect(toolRequiresConfirmation("venue_search", "read")).toBe(false);
  });

  it.each(["createBooking", "updateVenue", "deleteBooth", "writeNote", "postMessage", "sendMail"])(
    "requires confirmation for the write-like name %s",
    (name) => {
      expect(toolRequiresConfirmation(name, "read")).toBe(true);
    },
  );

  it("matches write-like names case-insensitively", () => {
    expect(toolRequiresConfirmation("SEND_EMAIL", "read")).toBe(true);
  });
});
