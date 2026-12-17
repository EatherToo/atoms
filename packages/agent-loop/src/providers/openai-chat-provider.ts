import { SDKError } from "../contracts.js";
import type { ModelEvent, ModelRequest, Message } from "../contracts.js";
import { parseSSE } from "../model.js";
import {
  messageImages,
  messageText,
  normalizeMessageContent,
  validateImageMessages,
} from "../images.js";
import type { ImagePart, MessageContent } from "../images.js";
import { ModelProvider } from "./model-provider.js";
import { requestStream } from "./http-transport.js";
import { finishReason } from "./finish-reason.js";

function openAIImage(image: ImagePart): unknown {
  return {
    type: "image_url",
    image_url: {
      url:
        image.source.type === "url"
          ? image.source.url
          : `data:${image.source.mediaType};base64,${image.source.data}`,
      ...(image.detail ? { detail: image.detail } : {}),
    },
  };
}
function openAIContent(content: MessageContent): unknown {
  return typeof content === "string"
    ? content
    : content.map((part) =>
        part.type === "text"
          ? { type: "text", text: part.text }
          : openAIImage(part),
      );
}
function openAIMessage(message: Message): unknown {
  return {
    role: message.role,
    content: openAIContent(
      normalizeMessageContent(message.content, message.role),
    ),
    ...(message.toolCalls?.length
      ? {
          tool_calls: message.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: {
              name: c.name,
              arguments:
                c.arguments.status === "valid"
                  ? JSON.stringify(c.arguments.value)
                  : "{}",
            },
          })),
        }
      : {}),
    ...(message.native &&
    typeof message.native === "object" &&
    !Array.isArray(message.native) &&
    message.native.reasoning_content
      ? { reasoning_content: message.native.reasoning_content }
      : {}),
  };
}
function openAIMessages(messages: readonly Message[]): unknown[] {
  const output: unknown[] = [];
  let pendingImages: unknown[] = [];
  const flushImages = () => {
    if (pendingImages.length)
      output.push({ role: "user", content: pendingImages });
    pendingImages = [];
  };
  for (const message of messages) {
    if (message.role !== "tool") {
      flushImages();
      output.push(openAIMessage(message));
      continue;
    }
    const content = normalizeMessageContent(message.content, "tool");
    const images = messageImages(content),
      text = messageText(content);
    output.push({
      role: "tool",
      tool_call_id: message.toolCallId,
      content:
        text ||
        (images.length
          ? `Tool returned ${images.length} image(s); see the following image content.`
          : ""),
    });
    if (images.length) {
      pendingImages.push(
        {
          type: "text",
          text: `Images returned by tool ${message.name ?? message.toolCallId ?? "output"}:`,
        },
        ...images.map(openAIImage),
      );
    }
  }
  flushImages();
  return output;
}
export class OpenAIChatProvider extends ModelProvider {
  readonly id = "openai";
  async *stream(
    request: ModelRequest,
    signal: AbortSignal,
  ): AsyncGenerator<ModelEvent> {
    const options = this.options;
    validateImageMessages(request.messages, options.supportsImages);
    const key = await options.apiKey();
    const response = await requestStream(
      `${(options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`,
      { authorization: `Bearer ${key}` },
      {
        model: request.model,
        messages: openAIMessages(request.messages),
        max_tokens: request.maxOutputTokens,
        ...(request.tools.length
          ? {
              tools: request.tools.map((t) => ({
                type: "function",
                function: {
                  name: t.name,
                  description: t.description,
                  parameters: t.inputSchema,
                },
              })),
            }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
      },
      signal,
      options.fetch ?? globalThis.fetch,
    );
    const calls = new Map<
      number,
      { id: string; name: string; started: boolean; pending: string }
    >();
    let reason: string | undefined,
      reasoning = "";
    for await (const frame of parseSSE(response.body!, signal)) {
      if (frame.data === "[DONE]") break;
      const data = JSON.parse(frame.data);
      if (data.error)
        throw new SDKError(
          "PROVIDER_ERROR",
          String(data.error.message ?? "Provider stream error"),
          false,
        );
      if (data.usage)
        yield {
          type: "usage",
          usage: {
            inputTokens: data.usage.prompt_tokens,
            outputTokens: data.usage.completion_tokens,
            contextTokens: data.usage.prompt_tokens,
            cacheReadTokens: data.usage.prompt_tokens_details?.cached_tokens,
            reasoningTokens:
              data.usage.completion_tokens_details?.reasoning_tokens,
          },
        };
      for (const choice of data.choices ?? []) {
        if (choice.index !== undefined && choice.index !== 0) continue;
        const delta = choice.delta ?? {};
        if (delta.content) yield { type: "text", delta: delta.content };
        if (delta.reasoning_content) {
          reasoning += delta.reasoning_content;
          yield {
            type: "reasoning.summary",
            id: "reasoning_content",
            delta: delta.reasoning_content,
          };
        }
        for (const raw of delta.tool_calls ?? []) {
          const call = calls.get(raw.index) ?? {
            id: "",
            name: "",
            started: false,
            pending: "",
          };
          if (raw.id) call.id = raw.id;
          if (raw.function?.name) call.name += raw.function.name;
          if (raw.function?.arguments) call.pending += raw.function.arguments;
          calls.set(raw.index, call);
          if (!call.started && call.id && call.name) {
            yield { type: "tool.start", id: call.id, name: call.name };
            call.started = true;
          }
          if (call.started && call.pending) {
            yield { type: "tool.delta", id: call.id, delta: call.pending };
            call.pending = "";
          }
        }
        if (choice.finish_reason) reason = choice.finish_reason;
      }
    }
    if (reasoning)
      yield { type: "native", value: { reasoning_content: reasoning } };
    if (!reason)
      throw new SDKError(
        "INCOMPLETE_STREAM",
        "OpenAI stream ended without finish_reason",
        true,
      );
    yield { type: "finish", reason: finishReason(reason) };
  }
}
