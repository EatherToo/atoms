import type { Message, MessageImage } from "../store/types";

export const MAX_CONTEXT_CHARS = 200_000;
const MAX_HISTORY_MESSAGES = 8;
const MAX_HISTORY_TEXT = 2000;

export interface ContextInput {
  history: Pick<Message, "role" | "text" | "images">[];
  userText: string;
  /** 当前版本完整 HTML；draftVersion === 0 时为 null */
  currentHtml: string | null;
}

export interface ContextResult {
  /** 拼好的最后一条 user 文本（含 <current_app>） */
  text: string;
  history: { role: "user" | "assistant"; text: string; images?: MessageImage[] }[];
  trimmed: boolean;
  notice?: string;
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

function sizeOf(history: ContextResult["history"], text: string): number {
  return history.reduce((total, message) => total + message.text.length, 0) + text.length;
}

function composeUserText(userText: string, currentHtml: string | null): string {
  if (currentHtml === null) return userText;
  return `${userText}\n\n<current_app>\n以下是当前应用的完整 index.html（单文件），请在它基础上按本轮要求修改：\n${currentHtml}\n</current_app>`;
}

/** 上下文拼装与裁剪（04 §4）：HTML 不可裁，历史按 8 条 → 2 条 → 1 条逐级收敛。 */
export function buildContext(input: ContextInput): ContextResult {
  const text = composeUserText(input.userText, input.currentHtml);
  let history = projectHistory(input.history);
  let trimmed = false;

  if (sizeOf(history, text) > MAX_CONTEXT_CHARS) {
    trimmed = true;
    history = history.slice(-2);
  }
  if (sizeOf(history, text) > MAX_CONTEXT_CHARS) {
    history = history.slice(-1);
  }

  return {
    text,
    history,
    trimmed,
    ...(trimmed ? { notice: "上下文过长，已精简历史" } : {}),
  };
}
