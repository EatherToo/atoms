import { SDKError } from "../contracts.js";
import type {
  ModelRequest,
  ModelEvent,
  Message,
  JsonValue,
} from "../contracts.js";
import {
  contentParts,
  messageImages,
  messageText,
  validateImageMessages,
} from "../images.js";
import { parseSSE } from "../model.js";
import { ModelProvider } from "./model-provider.js";

function inputMessages(messages: readonly Message[]): unknown[] {
  const input: unknown[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.toolCallId,
        output: messageText(message.content),
      });
      const images = messageImages(message.content);
      if (images.length)
        input.push({
          role: "user",
          content: images.map((image) => ({
            type: "input_image",
            image_url:
              image.source.type === "url"
                ? image.source.url
                : `data:${image.source.mediaType};base64,${image.source.data}`,
            ...(image.detail ? { detail: image.detail } : {}),
          })),
        });
      continue;
    }
    const native = message.native;
    if (
      message.role === "assistant" &&
      native &&
      typeof native === "object" &&
      !Array.isArray(native) &&
      Array.isArray(native.responses_items)
    ) {
      input.push(...native.responses_items);
    }
    const content = contentParts(message.content).map((part) =>
      part.type === "text"
        ? {
            type: message.role === "assistant" ? "output_text" : "input_text",
            text: part.text,
          }
        : {
            type: "input_image",
            image_url:
              part.source.type === "url"
                ? part.source.url
                : `data:${part.source.mediaType};base64,${part.source.data}`,
            ...(part.detail ? { detail: part.detail } : {}),
          },
    );
    if (
      content.length &&
      (message.role !== "assistant" || messageText(message.content))
    )
      input.push({ role: message.role, content });
    for (const call of message.toolCalls ?? [])
      input.push({
        type: "function_call",
        call_id: call.id,
        name: call.name,
        arguments:
          call.arguments.status === "valid"
            ? JSON.stringify(call.arguments.value)
            : call.arguments.raw,
      });
  }
  return input;
}
export class OpenAIResponsesProvider extends ModelProvider {
  readonly id = "openai-responses";
  async *stream(
    request: ModelRequest,
    signal: AbortSignal,
  ): AsyncGenerator<ModelEvent> {
    const options = this.options;
    validateImageMessages(request.messages, options.supportsImages);
    const key = await options.apiKey();
    let response: Response;
    try {
      response = await (options.fetch ?? globalThis.fetch)(
        `${(options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/responses`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
          },
          signal,
          body: JSON.stringify({
            model: request.model,
            input: inputMessages(request.messages),
            stream: true,
            store: false,
            include: ["reasoning.encrypted_content"],
            reasoning: { summary: "auto" },
            max_output_tokens: request.maxOutputTokens,
            ...(request.tools.length
              ? {
                  tools: request.tools.map((tool) => ({
                    type: "function",
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.inputSchema,
                    strict: false,
                  })),
                }
              : {}),
          }),
        },
      );
    } catch (error) {
      if (signal.aborted) throw error;
      throw new SDKError("NETWORK", "Model network request failed", true);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SDKError(
        `HTTP_${response.status}`,
        `Model API HTTP ${response.status}`,
        [429, 500, 502, 503, 529].includes(response.status),
      );
    }
    if (!response.body)
      throw new SDKError("INCOMPLETE_STREAM", "Empty Responses stream", true);
    const calls = new Map<
      string,
      { id: string; name: string; arguments: string }
    >();
    const indexes = new Map<number, string>();
    const native = new Map<string, JsonValue>();
    let text = "",
      terminal = false;
    for await (const frame of parseSSE(response.body, signal)) {
      if (frame.data === "[DONE]") break;
      const event = JSON.parse(frame.data),
        type = event.type ?? frame.event;
      if (type === "error" || type === "response.failed" || event.error) {
        throw new SDKError(
          "PROVIDER_ERROR",
          String(
            event.error?.message ??
              event.response?.error?.message ??
              event.message ??
              "Responses API request failed",
          ),
        );
      }
      if (type === "response.output_text.delta") {
        text += event.delta ?? "";
        yield { type: "text", delta: event.delta ?? "" };
      }
      if (
        type === "response.reasoning_summary_text.delta" &&
        typeof event.delta === "string"
      ) {
        yield {
          type: "reasoning.summary",
          id: `${event.item_id ?? event.output_index}:${event.summary_index ?? 0}`,
          delta: event.delta,
        };
      }
      if (
        type === "response.reasoning_text.delta" &&
        typeof event.delta === "string"
      ) {
        yield {
          type: "reasoning.summary",
          id: String(event.item_id ?? event.output_index ?? 0),
          delta: event.delta,
        };
      }
      const item = event.item;
      if (
        (type === "response.output_item.added" ||
          type === "response.output_item.done") &&
        item?.type === "function_call"
      ) {
        const itemId = item.id ?? `output-${event.output_index}`;
        indexes.set(event.output_index, itemId);
        let call = calls.get(itemId);
        if (!call && item.call_id && item.name) {
          call = { id: item.call_id, name: item.name, arguments: "" };
          calls.set(itemId, call);
          yield { type: "tool.start", id: call.id, name: call.name };
        }
        if (
          call &&
          typeof item.arguments === "string" &&
          item.arguments.startsWith(call.arguments) &&
          item.arguments.length > call.arguments.length
        ) {
          yield {
            type: "tool.delta",
            id: call.id,
            delta: item.arguments.slice(call.arguments.length),
          };
          call.arguments = item.arguments;
        }
      }
      if (
        type === "response.function_call_arguments.delta" ||
        type === "response.function_call_arguments.done"
      ) {
        const call = calls.get(
          event.item_id ?? indexes.get(event.output_index),
        );
        if (!call)
          throw new SDKError(
            "INVALID_STREAM",
            "Responses tool arguments have no function call",
          );
        if (type.endsWith(".delta")) {
          call.arguments += event.delta ?? "";
          yield { type: "tool.delta", id: call.id, delta: event.delta ?? "" };
        } else if (
          typeof event.arguments === "string" &&
          event.arguments.startsWith(call.arguments) &&
          event.arguments.length > call.arguments.length
        ) {
          yield {
            type: "tool.delta",
            id: call.id,
            delta: event.arguments.slice(call.arguments.length),
          };
          call.arguments = event.arguments;
        }
      }
      if (type === "response.output_item.done" && item?.type === "reasoning")
        native.set(item.id ?? `reasoning-${event.output_index}`, item);
      if (type === "response.completed" || type === "response.incomplete") {
        const result = event.response ?? {};
        if (
          result.error ||
          (result.status &&
            !["completed", "incomplete"].includes(result.status))
        ) {
          throw new SDKError(
            "PROVIDER_ERROR",
            String(result.error?.message ?? "Responses API did not complete"),
          );
        }
        for (const [index, output] of (result.output ?? []).entries()) {
          if (output.type === "reasoning")
            native.set(output.id ?? `reasoning-${index}`, output);
          if (output.type === "message" && !text) {
            for (const part of output.content ?? [])
              if (part.type === "output_text") {
                text += part.text;
                yield { type: "text", delta: part.text };
              }
          }
          if (
            output.type === "function_call" &&
            ![...calls.values()].some((call) => call.id === output.call_id)
          ) {
            const call = {
              id: output.call_id,
              name: output.name,
              arguments: output.arguments ?? "",
            };
            calls.set(output.id ?? output.call_id, call);
            yield { type: "tool.start", id: call.id, name: call.name };
            yield { type: "tool.delta", id: call.id, delta: call.arguments };
          }
        }
        if (result.usage)
          yield {
            type: "usage",
            usage: {
              inputTokens: result.usage.input_tokens,
              contextTokens: result.usage.input_tokens,
              outputTokens: result.usage.output_tokens,
              cacheReadTokens: result.usage.input_tokens_details?.cached_tokens,
              reasoningTokens:
                result.usage.output_tokens_details?.reasoning_tokens,
            },
          };
        if (native.size)
          yield {
            type: "native",
            value: { responses_items: [...native.values()] },
          };
        const reason = result.incomplete_details?.reason;
        if (type === "response.incomplete" || result.status === "incomplete") {
          if (reason === "max_output_tokens" || reason === "length")
            yield { type: "finish", reason: "length" };
          else if (reason === "content_filter")
            yield { type: "finish", reason: "content_filter" };
          else
            throw new SDKError(
              "UNKNOWN_FINISH",
              "Responses API returned an unsupported incomplete reason",
            );
        } else
          yield {
            type: "finish",
            reason: calls.size ? "tool_calls" : "stop",
          };
        terminal = true;
        break;
      }
    }
    if (!terminal)
      throw new SDKError(
        "INCOMPLETE_STREAM",
        "Responses stream ended without a terminal response",
        true,
      );
  }
}
