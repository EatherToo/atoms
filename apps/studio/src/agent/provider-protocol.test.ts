import { describe, expect, it } from "vitest";
import { buildProvider } from "./provider";
import type { ModelSetting } from "../store/types";

const base: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test-key-value",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function sseResponse(frames: string[]): Response {
  const body = frames.map((frame) => `data: ${frame}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const request = {
  model: "test-model",
  messages: [{ role: "user" as const, content: "ping" }],
  tools: [],
  maxOutputTokens: 16,
};

async function collect(adapter: ReturnType<typeof buildProvider>) {
  const events: { type: string; [key: string]: unknown }[] = [];
  for await (const event of adapter.stream(request as never, new AbortController().signal)) {
    events.push(event as { type: string });
  }
  return events;
}

describe("buildProvider · openai-chat", () => {
  it("posts to /chat/completions with a bearer key and streams text", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = init?.headers as Record<string, string>;
      seenBody = JSON.parse(String(init?.body));
      return sseResponse([
        JSON.stringify({ choices: [{ index: 0, delta: { content: "pong" } }] }),
        JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
        "[DONE]",
      ]);
    };

    const events = await collect(buildProvider(base, { fetch: fetcher }));

    expect(seenUrl).toBe("https://api.example.com/v1/chat/completions");
    expect(seenHeaders.authorization).toBe("Bearer sk-test-key-value");
    expect(seenBody.stream).toBe(true);
    expect(events.filter((event) => event.type === "text")).toEqual([{ type: "text", delta: "pong" }]);
  });

  it("surfaces an HTTP status so the error card can classify it", async () => {
    const fetcher: typeof globalThis.fetch = async () => new Response("nope", { status: 401 });

    await expect(collect(buildProvider(base, { fetch: fetcher }))).rejects.toMatchObject({ code: "HTTP_401" });
  });
});

describe("buildProvider · openai-responses", () => {
  it("posts to /responses with store disabled", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body));
      return sseResponse([
        JSON.stringify({ type: "response.output_text.delta", delta: "pong" }),
        JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 1 } } }),
      ]);
    };

    await collect(buildProvider({ ...base, protocol: "openai-responses" }, { fetch: fetcher }));

    expect(seenUrl).toBe("https://api.example.com/v1/responses");
    expect(seenBody.store).toBe(false);
  });
});

describe("buildProvider · anthropic", () => {
  it("posts to /v1/messages with the browser direct-access header", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      seenUrl = String(input);
      seenHeaders = init?.headers as Record<string, string>;
      return sseResponse([
        JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 3 } } }),
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } }),
        JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }),
        JSON.stringify({ type: "message_stop" }),
      ]);
    };

    const events = await collect(
      buildProvider({ ...base, protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1" }, { fetch: fetcher }),
    );

    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(seenHeaders["x-api-key"]).toBe("sk-test-key-value");
    expect(seenHeaders["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(events.some((event) => event.type === "text" && event.delta === "pong")).toBe(true);
  });
});

describe("buildProvider · abort", () => {
  it("stops the stream when the signal aborts", async () => {
    const controller = new AbortController();
    const fetcher: typeof globalThis.fetch = async (_input, init) => {
      controller.abort();
      void init?.signal;
      return sseResponse([JSON.stringify({ choices: [{ index: 0, delta: { content: "x" }, finish_reason: "stop" }] }), "[DONE]"]);
    };

    const adapter = buildProvider(base, { fetch: fetcher });
    await expect(
      (async () => {
        for await (const _event of adapter.stream(request as never, controller.signal)) {
          // 消费直到 abort 生效
        }
      })(),
    ).rejects.toBeTruthy();
  });
});
