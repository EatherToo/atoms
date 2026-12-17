import { describe, expect, it } from "vitest";
import type { ModelSetting } from "../../store/types";
import { testModelConfig } from "./model-test";

const config: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://gateway.example/v1",
  apiKey: "super-secret-key-98765",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function sseResponse(chunks: string[]): Response {
  const lines = chunks.map((chunk) => `data: ${chunk}`).join("\n\n");
  return new Response(`${lines}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function chatReply(text: string): Response {
  return sseResponse([
    JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

describe("testModelConfig", () => {
  it("sends a tiny ping through buildProvider and reports the reply with latency", async () => {
    let clock = 1000;
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      clock += 37;
      return chatReply("pong");
    };

    const result = await testModelConfig(config, { fetch: fetchImpl, now: () => clock });

    expect(capturedUrl).toBe("https://gateway.example/v1/chat/completions");
    expect(capturedInit?.method).toBe("POST");
    expect(new Headers(capturedInit?.headers).get("authorization")).toBe(
      `Bearer ${config.apiKey}`,
    );
    const body = JSON.parse(String(capturedInit?.body)) as any;
    expect(body.model).toBe("test-model");
    expect(body.max_tokens).toBe(8);
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([{ role: "user", content: "ping" }]);

    expect(result).toEqual({
      ok: true,
      message: '连接成功 · 37ms · 模型回复："pong"',
      latencyMs: 37,
      detail: "pong",
    });
    expect(result.message).not.toContain(config.apiKey);
    expect(result.detail).not.toContain(config.apiKey);
  });

  it("reports an empty but successful stream without failing", async () => {
    const fetchImpl: typeof fetch = async () => chatReply("");
    const result = await testModelConfig(config, { fetch: fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("连接成功");
  });

  it("maps HTTP 401 to a readable auth error", async () => {
    const fetchImpl: typeof fetch = async () => new Response("unauthorized", { status: 401 });
    const result = await testModelConfig(config, { fetch: fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).toBe("API Key 无效或无权限");
    expect(result.detail).toContain("打开模型设置检查 Key 与协议");
    expect(typeof result.latencyMs).toBe("number");
  });

  it("maps HTTP 404 to a readable base URL / model error", async () => {
    const fetchImpl: typeof fetch = async () => new Response("missing", { status: 404 });
    const result = await testModelConfig(config, { fetch: fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Base URL 或模型名错误");
    expect(result.detail).toContain("检查地址是否含多余路径");
  });

  it("maps a network / CORS failure and keeps the cross-origin hint", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const result = await testModelConfig(config, { fetch: fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("CORS");
    expect(result.detail).toContain("换用支持浏览器跨域的端点");
  });

  it("maps an HTTP 429 rate limit", async () => {
    const fetchImpl: typeof fetch = async () => new Response("slow down", { status: 429 });
    const result = await testModelConfig(config, { fetch: fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("触发限流，稍后再试");
  });

  it("times out a hanging request and maps it to a readable timeout", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      });
    const result = await testModelConfig(config, { fetch: fetchImpl, timeoutMs: 20 });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/超时/);
    expect(typeof result.latencyMs).toBe("number");
  });

  it("does not leak the apiKey when a provider error echoes it", async () => {
    const fetchImpl: typeof fetch = async () =>
      sseResponse([
        JSON.stringify({ error: { message: `Invalid API key ${config.apiKey}` } }),
      ]);
    const result = await testModelConfig(config, { fetch: fetchImpl });

    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(config.apiKey);
    expect(result.detail ?? "").not.toContain(config.apiKey);
  });

  it("reports a user abort as stopped", async () => {
    const controller = new AbortController();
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
    const pending = testModelConfig(config, { fetch: fetchImpl, signal: controller.signal, timeoutMs: 500 });
    controller.abort();
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.message).toBe("已停止");
  });
});
