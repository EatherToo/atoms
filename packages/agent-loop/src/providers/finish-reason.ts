import { SDKError } from "../contracts.js";

export function finishReason(
  reason: string,
): "stop" | "tool_calls" | "length" | "content_filter" {
  if (["end_turn", "stop", "stop_sequence"].includes(reason)) return "stop";
  if (["tool_use", "tool_calls", "function_call"].includes(reason))
    return "tool_calls";
  if (["max_tokens", "length"].includes(reason)) return "length";
  if (["content_filter", "refusal"].includes(reason)) return "content_filter";
  throw new SDKError("UNKNOWN_FINISH", `Unsupported finish reason: ${reason}`);
}
