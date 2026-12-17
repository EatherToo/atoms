import type { ModelAdapter } from "@atoms/agent-loop";
import type { AiChatMessage } from "@atoms/app-runtime/protocol";
import { buildProvider } from "../agent/provider";
import { mapProviderError } from "../agent/errors";
import { readModelConfig } from "../store/settingsStore";

export const PREVIEW_AI_TIMEOUT_MS = 180_000;
export const PREVIEW_AI_MAX_OUTPUT_TOKENS = 16_384;
export const PREVIEW_AI_MAX_MESSAGES = 32;
export const PREVIEW_AI_MAX_TOTAL_CHARS = 32_000;

export interface PreviewAiRequest {
  messages: readonly AiChatMessage[];
}

export type PreviewAiResponse =
  | { ok: true; text: string }
  | { ok: false; error: { code: string; message: string } };

export interface PreviewAiHandlerOptions {
  signal?: AbortSignal;
  /** Test seam; production uses the saved Studio model configuration. */
  adapter?: ModelAdapter;
}

function invalid(message: string): PreviewAiResponse {
  return { ok: false, error: { code: "AI_INVALID_REQUEST", message } };
}

export async function handlePreviewAiRequest(
  _projectId: string,
  request: PreviewAiRequest,
  options: PreviewAiHandlerOptions = {},
): Promise<PreviewAiResponse> {
  const messages = request.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > PREVIEW_AI_MAX_MESSAGES) {
    return invalid(`消息数量需在 1–${PREVIEW_AI_MAX_MESSAGES} 条之间`);
  }
  let totalChars = 0;
  for (const message of messages) {
    if (!message || !["system", "user", "assistant"].includes(message.role) || typeof message.content !== "string") {
      return invalid("消息必须是 system / user / assistant 文本");
    }
    if (message.content.length > PREVIEW_AI_MAX_TOTAL_CHARS) return invalid("单条消息过长");
    totalChars += message.content.length;
  }
  if (totalChars > PREVIEW_AI_MAX_TOTAL_CHARS) {
    return invalid(`对话内容不能超过 ${PREVIEW_AI_MAX_TOTAL_CHARS} 字符`);
  }

  const config = await readModelConfig();
  if (!config) {
    return {
      ok: false,
      error: { code: "AI_NOT_CONFIGURED", message: "尚未配置模型，请先到 Studio 的 Connectors → 模型服务 配置" },
    };
  }

  const adapter = options.adapter ?? buildProvider(config);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, PREVIEW_AI_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let text = "";
  try {
    for await (const event of adapter.stream(
      {
        model: config.model,
        messages: messages.map((message) => ({ role: message.role, content: message.content })),
        tools: [],
        maxOutputTokens: PREVIEW_AI_MAX_OUTPUT_TOKENS,
        purpose: "auxiliary",
      },
      signal,
    )) {
      if (event.type === "text") text += event.delta;
      if (event.type === "error") throw event.error;
      if (event.type === "finish") break;
    }
  } catch (error) {
    if (timedOut) {
      return { ok: false, error: { code: "AI_TIMEOUT", message: "模型响应超时，请稍后再试" } };
    }
    if (options.signal?.aborted) {
      return { ok: false, error: { code: "AI_ABORTED", message: "模型请求已取消" } };
    }
    const mapped = mapProviderError(error);
    return { ok: false, error: { code: "AI_PROVIDER_ERROR", message: mapped.message } };
  } finally {
    clearTimeout(timer);
  }
  if (!text.trim()) {
    return { ok: false, error: { code: "AI_EMPTY_REPLY", message: "模型没有返回文本内容" } };
  }
  return { ok: true, text };
}
