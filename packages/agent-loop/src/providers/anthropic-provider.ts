import { SDKError } from "../contracts.js";
import type { ModelEvent, ModelRequest, JsonValue } from "../contracts.js";
import { parseSSE } from "../model.js";
import {
  contentParts,
  messageText,
  normalizeMessageContent,
  validateImageMessages,
} from "../images.js";
import type { MessageContent } from "../images.js";
import { ModelProvider } from "./model-provider.js";
import { requestStream } from "./http-transport.js";
import { finishReason } from "./finish-reason.js";

function anthropicContent(content: MessageContent): unknown[] {
  return contentParts(content).map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    return {
      type: "image",
      source:
        part.source.type === "url"
          ? { type: "url", url: part.source.url }
          : {
              type: "base64",
              media_type: part.source.mediaType,
              data: part.source.data,
            },
    };
  });
}
function anthropicMessages(request: ModelRequest): unknown[] {
  const result: Array<{ role: string; content: unknown[] }> = [];
  for (const message of request.messages.filter((m) => m.role !== "system")) {
    const role = message.role === "tool" ? "user" : message.role;
    const normalized = normalizeMessageContent(message.content, message.role);
    const content: unknown[] =
      message.role === "tool"
        ? [
            {
              type: "tool_result",
              tool_use_id: message.toolCallId,
              content:
                typeof normalized === "string"
                  ? normalized
                  : anthropicContent(normalized),
            },
          ]
        : [
            ...(message.native &&
            typeof message.native === "object" &&
            !Array.isArray(message.native) &&
            Array.isArray(message.native.thinking)
              ? message.native.thinking
              : []),
            ...anthropicContent(normalized),
            ...(message.toolCalls ?? []).map((c) => ({
              type: "tool_use",
              id: c.id,
              name: c.name,
              input: c.arguments.status === "valid" ? c.arguments.value : {},
            })),
          ];
    const previous = result.at(-1);
    if (previous?.role === role) previous.content.push(...content);
    else result.push({ role, content });
  }
  return result;
}
export class AnthropicProvider extends ModelProvider {
  readonly id = "anthropic";
  async *stream(
    request: ModelRequest,
    signal: AbortSignal,
  ): AsyncGenerator<ModelEvent> {
    const options = this.options;
    validateImageMessages(request.messages, options.supportsImages);
    const key = await options.apiKey();
    const response = await requestStream(
      `${(options.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`,
      {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        stream: true,
        system: request.messages
          .filter((m) => m.role === "system")
          .map((m) => messageText(normalizeMessageContent(m.content, "system")))
          .join("\n\n"),
        messages: anthropicMessages(request),
        ...(request.tools.length
          ? {
              tools: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.inputSchema,
              })),
            }
          : {}),
      },
      signal,
      options.fetch ?? globalThis.fetch,
    );
    const calls = new Map<number, string>();
    const thinking = new Map<number, Record<string, string>>();
    let reason: string | undefined,
      stopped = false,
      cacheRead = 0,
      cacheWrite = 0;
    for await (const frame of parseSSE(response.body!, signal)) {
      const data = JSON.parse(frame.data);
      if (data.type === "error")
        throw new SDKError(
          "PROVIDER_ERROR",
          String(data.error?.message ?? "Provider error"),
          data.error?.type === "overloaded_error",
        );
      if (data.type === "message_start" && data.message?.usage) {
        cacheRead = data.message.usage.cache_read_input_tokens ?? 0;
        cacheWrite = data.message.usage.cache_creation_input_tokens ?? 0;
        yield {
          type: "usage",
          usage: {
            inputTokens: data.message.usage.input_tokens,
            outputTokens: data.message.usage.output_tokens,
            cacheReadTokens: data.message.usage.cache_read_input_tokens,
            cacheWriteTokens: data.message.usage.cache_creation_input_tokens,
            contextTokens:
              (data.message.usage.input_tokens ?? 0) + cacheRead + cacheWrite,
          },
        };
      }
      if (data.type === "content_block_start") {
        const block = data.content_block;
        if (block.type === "tool_use") {
          calls.set(data.index, block.id);
          yield { type: "tool.start", id: block.id, name: block.name };
        }
        if (block.type === "thinking")
          thinking.set(data.index, {
            type: "thinking",
            thinking: block.thinking ?? "",
            signature: block.signature ?? "",
          });
        if (block.type === "redacted_thinking")
          thinking.set(data.index, {
            type: "redacted_thinking",
            data: block.data,
          });
      }
      if (data.type === "content_block_delta") {
        if (data.delta.type === "text_delta")
          yield { type: "text", delta: data.delta.text };
        if (data.delta.type === "input_json_delta") {
          const id = calls.get(data.index);
          if (!id)
            throw new SDKError(
              "INVALID_STREAM",
              "Unknown Anthropic tool index",
            );
          yield { type: "tool.delta", id, delta: data.delta.partial_json };
        }
        const block = thinking.get(data.index);
        if (block && data.delta.type === "thinking_delta") {
          block.thinking = (block.thinking ?? "") + data.delta.thinking;
          if (data.delta.thinking)
            yield {
              type: "reasoning.summary",
              id: `thinking:${data.index}`,
              delta: data.delta.thinking,
            };
        }
        if (block && data.delta.type === "signature_delta")
          block.signature = (block.signature ?? "") + data.delta.signature;
      }
      if (data.type === "message_delta") {
        reason = data.delta?.stop_reason ?? reason;
        if (data.usage)
          yield {
            type: "usage",
            usage: {
              inputTokens: data.usage.input_tokens,
              outputTokens: data.usage.output_tokens,
              ...(data.usage.input_tokens !== undefined
                ? {
                    contextTokens:
                      data.usage.input_tokens + cacheRead + cacheWrite,
                  }
                : {}),
            },
          };
      }
      if (data.type === "message_stop") stopped = true;
    }
    if (!stopped || !reason)
      throw new SDKError(
        "INCOMPLETE_STREAM",
        "Anthropic stream ended without terminal message",
        true,
      );
    if (thinking.size)
      yield {
        type: "native",
        value: { thinking: [...thinking.values()] } as JsonValue,
      };
    yield { type: "finish", reason: finishReason(reason) };
  }
}
