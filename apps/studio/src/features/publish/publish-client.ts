import { publishUrl } from "../../lib/env";

export class PublishApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "PublishApiError";
    this.code = code;
    this.status = status;
  }
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${publishUrl()}${path}`, init);
  } catch (error) {
    throw new PublishApiError("NETWORK", error instanceof Error ? `网络请求失败：${error.message}` : "网络请求失败");
  }
  let body: Envelope<T> | null = null;
  try {
    body = (await response.json()) as Envelope<T>;
  } catch {
    body = null;
  }
  if (!body) throw new PublishApiError("NETWORK", `发布服务返回异常（HTTP ${response.status}）`, response.status);
  if (!response.ok || body.ok !== true || body.data === undefined) {
    const code = body.error?.code ?? (response.status === 429 ? "RATE_LIMITED" : "HTTP_ERROR");
    const message = body.error?.message ?? `请求失败（HTTP ${response.status}）`;
    throw new PublishApiError(code, message, response.status);
  }
  return body.data;
}
