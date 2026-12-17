import { describe, expect, it, vi } from "vitest";
import { fetchModelList, modelsEndpoint } from "./model-list";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("modelsEndpoint", () => {
  it("normalizes OpenAI-compatible and Responses endpoints", () => {
    expect(modelsEndpoint("https://api.deepseek.com", "openai-chat")).toBe("https://api.deepseek.com/models");
    expect(modelsEndpoint("https://api.deepseek.com/v1/chat/completions", "openai-chat")).toBe(
      "https://api.deepseek.com/v1/models",
    );
    expect(modelsEndpoint("https://api.openai.com/v1/responses", "openai-responses")).toBe(
      "https://api.openai.com/v1/models",
    );
    expect(modelsEndpoint("https://api.openai.com/v1/models", "openai-chat")).toBe("https://api.openai.com/v1/models");
  });

  it("normalizes Anthropic endpoints to /v1/models and asks for more results", () => {
    expect(modelsEndpoint("https://api.anthropic.com", "anthropic")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(modelsEndpoint("https://api.anthropic.com/v1/messages", "anthropic")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(modelsEndpoint("https://api.anthropic.com/v1/models", "anthropic")).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(modelsEndpoint("", "openai-chat")).toBeNull();
  });
});

describe("fetchModelList", () => {
  it("requests the OpenAI models endpoint with a bearer token and dedupes ids", async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ object: "list", data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }, { id: "deepseek-chat" }] }),
    );
    const result = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://api.deepseek.com", apiKey: "sk-test-key" },
      { fetch: fetcher as typeof fetch },
    );
    expect(result).toEqual({ ok: true, models: ["deepseek-chat", "deepseek-reasoner"] });
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.deepseek.com/models",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer sk-test-key" }),
      }),
    );
  });

  it("uses Anthropic headers and parses its data shape", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ data: [{ id: "claude-sonnet-4-5" }], has_more: false }));
    const result = await fetchModelList(
      { protocol: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-secret" },
      { fetch: fetcher as typeof fetch },
    );
    expect(result).toEqual({ ok: true, models: ["claude-sonnet-4-5"] });
    const init = (fetcher.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(init.headers).toMatchObject({
      "x-api-key": "sk-ant-secret",
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    });
    expect(String((fetcher.mock.calls[0] as unknown[])[0])).toContain("/v1/models?limit=1000");
  });

  it("accepts alternate list shapes and ignores invalid entries", async () => {
    const result = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://example.com/v1", apiKey: "k" },
      { fetch: (async () => jsonResponse({ models: [{ name: "llama3" }, { id: "" }, 42] })) as unknown as typeof fetch },
    );
    expect(result).toEqual({ ok: true, models: ["llama3"] });
  });

  it("reports auth failures without leaking the key", async () => {
    const secret = "sk-super-secret-value";
    const result = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://example.com/v1", apiKey: secret },
      { fetch: (async () => jsonResponse({ error: "bad key" }, 401)) as unknown as typeof fetch },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("API Key");
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("explains a 404 /models endpoint and suggests manual entry", async () => {
    const result = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://example.com/v1", apiKey: "k" },
      { fetch: (async () => jsonResponse({}, 404)) as unknown as typeof fetch },
    );
    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.hint).toContain("手动填写模型名称");
  });

  it("maps network failures to a helpful CORS hint and times out", async () => {
    const network = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://example.com/v1", apiKey: "k" },
      { fetch: (async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch },
    );
    expect(network).toMatchObject({ ok: false });
    if (!network.ok) expect(network.message).toContain("跨域");

    const timed = await fetchModelList(
      { protocol: "openai-chat", baseUrl: "https://example.com/v1", apiKey: "k" },
      {
        timeoutMs: 20,
        fetch: ((_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          })) as unknown as typeof fetch,
      },
    );
    expect(timed).toMatchObject({ ok: false, message: "获取模型超时" });
  });
});
