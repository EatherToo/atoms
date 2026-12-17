import type { MessageError } from "../store/types";

const SECRET_PATTERN = /\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})/g;

function sdkCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function sanitize(message: string): string {
  return message.replace(SECRET_PATTERN, "[redacted]").slice(0, 300);
}

/** 把 SDK / 浏览器错误映射成用户可读的错误卡内容（04 §2.1）。 */
export function mapProviderError(error: unknown): MessageError {
  const name = (error as { name?: unknown } | null)?.name;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = sanitize(rawMessage);

  if (name === "AbortError") return { code: "ABORTED", message: "已停止" };

  const code = sdkCode(error);
  const httpStatus = code?.startsWith("HTTP_") ? Number(code.slice(5)) : undefined;

  if (httpStatus === 401 || httpStatus === 403) {
    return { code: "AUTH", message: "API Key 无效或无权限", hint: "打开模型设置检查 Key 与协议" };
  }
  if (httpStatus === 404) {
    return { code: "NOT_FOUND", message: "Base URL 或模型名错误", hint: "检查地址是否含多余路径、模型名是否正确" };
  }
  if (httpStatus === 429) {
    return { code: "RATE_LIMIT", message: "触发限流，稍后再试" };
  }
  if (httpStatus !== undefined && httpStatus >= 500) {
    return { code: "SERVER_ERROR", message: `模型服务暂时不可用（HTTP ${httpStatus}）`, hint: "点「再试一次」" };
  }
  if (httpStatus !== undefined) {
    return { code: "BAD_REQUEST", message, hint: "检查模型名与协议是否匹配" };
  }

  if (code === "NETWORK" || (error instanceof TypeError && /fetch/i.test(rawMessage))) {
    return {
      code: "CORS_OR_NETWORK",
      message: "网络失败，或该 API 地址不允许浏览器跨域（CORS）访问",
      hint: "① 确认地址可访问 ② 换用支持浏览器跨域的端点（多数中转/聚合服务与本地 Ollama 开启 CORS 后可用）",
    };
  }
  if (code === "MODEL_REQUEST_TIMEOUT" || code === "INCOMPLETE_STREAM") {
    return { code: "TIMEOUT", message: "生成超时", hint: "点「再试一次」" };
  }
  if (code === "PROVIDER_ERROR") {
    return { code: "BAD_REQUEST", message };
  }

  return { code: "UNKNOWN", message };
}
