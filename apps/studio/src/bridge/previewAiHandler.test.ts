// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModelAdapter } from "@atoms/agent-loop";
import type { ModelSetting } from "../store/types";
import { db } from "../store/dexie";
import { clearModelConfig, writeModelConfig } from "../store/settingsStore";
import { handlePreviewAiRequest } from "./previewAiHandler";

const MODEL: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function replyAdapter(text: string, requests: unknown[] = []): ModelAdapter {
  return {
    id: "ai-test",
    async *stream(request) {
      requests.push(request);
      yield { type: "text", delta: text };
      yield { type: "finish", reason: "stop" };
    },
  };
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await writeModelConfig(MODEL);
});

describe("handlePreviewAiRequest", () => {
  it("rejects invalid message shapes before calling the model", async () => {
    const requests: unknown[] = [];
    const empty = await handlePreviewAiRequest("p1", { messages: [] }, { adapter: replyAdapter("x", requests) });
    expect(empty).toMatchObject({ ok: false, error: { code: "AI_INVALID_REQUEST" } });
    const tooLong = await handlePreviewAiRequest(
      "p1",
      { messages: [{ role: "user", content: "x".repeat(32_001) }] },
      { adapter: replyAdapter("x", requests) },
    );
    expect(tooLong).toMatchObject({ ok: false, error: { code: "AI_INVALID_REQUEST" } });
    expect(requests).toHaveLength(0);
  });

  it("reports AI_NOT_CONFIGURED instead of calling a model", async () => {
    await clearModelConfig();
    const requests: unknown[] = [];
    const result = await handlePreviewAiRequest(
      "p1",
      { messages: [{ role: "user", content: "你好" }] },
      { adapter: replyAdapter("hi", requests) },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "AI_NOT_CONFIGURED" } });
    expect(requests).toHaveLength(0);
  });

  it("calls the configured model with the app messages and returns text", async () => {
    const requests: unknown[] = [];
    const result = await handlePreviewAiRequest(
      "p1",
      {
        messages: [
          { role: "system", content: "你是温柔的助手" },
          { role: "user", content: "你好" },
          { role: "assistant", content: "你好呀" },
          { role: "user", content: "今天怎么样" },
        ],
      },
      { adapter: replyAdapter("很好，谢谢你！", requests) },
    );
    expect(result).toEqual({ ok: true, text: "很好，谢谢你！" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: "test-model",
      messages: [
        { role: "system", content: "你是温柔的助手" },
        { role: "user", content: "你好" },
        { role: "assistant", content: "你好呀" },
        { role: "user", content: "今天怎么样" },
      ],
      tools: [],
      maxOutputTokens: 16384,
      purpose: "auxiliary",
    });
  });

  it("maps model failures to AI_PROVIDER_ERROR and empty replies separately", async () => {
    const failing: ModelAdapter = {
      id: "fail",
      async *stream() {
        yield { type: "error", error: Object.assign(new Error("boom"), { code: "HTTP_500" }) };
      },
    };
    const failed = await handlePreviewAiRequest(
      "p1",
      { messages: [{ role: "user", content: "你好" }] },
      { adapter: failing },
    );
    expect(failed).toMatchObject({ ok: false, error: { code: "AI_PROVIDER_ERROR" } });

    const empty = await handlePreviewAiRequest(
      "p1",
      { messages: [{ role: "user", content: "你好" }] },
      { adapter: replyAdapter("   ") },
    );
    expect(empty).toMatchObject({ ok: false, error: { code: "AI_EMPTY_REPLY" } });
  });
});
