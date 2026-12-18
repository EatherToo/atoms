import type { Message, MessageImage } from "../store/types";

export const MAX_CONTEXT_CHARS = 200_000;
const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_TEXT = 2000;

export interface ContextInput {
  history: Pick<Message, "role" | "text" | "images">[];
  userText: string;
}

export interface ContextResult {
  text: string;
  history: { role: "user" | "assistant"; text: string; images?: MessageImage[] }[];
}

function projectHistory(history: ContextInput["history"]): ContextResult["history"] {
  return history
    .slice(-MAX_HISTORY_MESSAGES)
    .map((message) => ({
      role: message.role,
      text: message.text.slice(0, MAX_HISTORY_TEXT),
      ...(message.images && message.images.length > 0 ? { images: message.images } : {}),
    }));
}

/** 源码只通过工程工具读取，聊天上下文只带最近的历史文本。 */
export function buildContext(input: ContextInput): ContextResult {
  return { text: input.userText, history: projectHistory(input.history) };
}
