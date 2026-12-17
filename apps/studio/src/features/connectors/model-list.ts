import type { Protocol } from "../../store/types";
import { normalizeBaseUrl } from "../../agent/provider";
import { mapProviderError } from "../../agent/errors";

export interface ModelListOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type ModelListResult =
  | { ok: true; models: string[] }
  | { ok: false; message: string; hint?: string };

export const MODEL_LIST_TIMEOUT_MS = 15_000;

/** Provider models endpoints: OpenAI-compatible `/models`, Anthropic `/v1/models`. */
export function modelsEndpoint(baseUrl: string, protocol: Protocol): string | null {
  if (!baseUrl.trim()) return null;
  let base = normalizeBaseUrl(baseUrl, protocol).replace(/\/models\/?$/, "");
  if (protocol === "anthropic") {
    base = base.replace(/\/v1$/, "");
    return `${base}/v1/models?limit=1000`;
  }
  return `${base}/models`;
}

function modelIdsFrom(body: unknown): string[] {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const raw = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : Array.isArray(body)
        ? body
        : [];
  const ids: string[] = [];
  for (const item of raw) {
    const value =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? ((item as Record<string, unknown>).id ??
            (item as Record<string, unknown>).name ??
            (item as Record<string, unknown>).model)
          : undefined;
    if (typeof value === "string" && value.trim() !== "") ids.push(value.trim());
  }
  return [...new Set(ids)];
}

export async function fetchModelList(
  config: { protocol: Protocol; baseUrl: string; apiKey: string },
  options: ModelListOptions = {},
): Promise<ModelListResult> {
  const endpoint = modelsEndpoint(config.baseUrl, config.protocol);
  if (!endpoint) return { ok: false, message: "请填写 Base URL 后再获取模型" };
  if (!config.apiKey.trim()) return { ok: false, message: "请填写 API Key 后再获取模型" };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? MODEL_LIST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const headers: Record<string, string> = { accept: "application/json" };
  if (config.protocol === "anthropic") {
    headers["x-api-key"] = config.apiKey.trim();
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  try {
    const response = await (options.fetch ?? globalThis.fetch)(endpoint, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      const mapped = mapProviderError(
        Object.assign(new Error(`HTTP ${response.status}`), {
          name: "SDKError",
          code: `HTTP_${response.status}`,
        }),
      );
      return {
        ok: false,
        message: `获取模型失败：${mapped.message}`,
        hint:
          response.status === 404
            ? "该端点可能不支持 /models：检查 Base URL，或直接在下方手动填写模型名称"
            : mapped.hint ?? "检查 Base URL、协议与 API Key",
      };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return {
        ok: false,
        message: "获取模型失败：端点返回了无法解析的数据",
        hint: "确认 Base URL 指向兼容 OpenAI/Anthropic 的 API 根路径",
      };
    }
    return { ok: true, models: modelIdsFrom(body) };
  } catch (error) {
    if (timedOut) {
      return {
        ok: false,
        message: "获取模型超时",
        hint: "检查网络或换一个支持浏览器跨域（CORS）的端点",
      };
    }
    if (options.signal?.aborted) return { ok: false, message: "已取消获取模型" };
    const mapped = mapProviderError(error);
    return {
      ok: false,
      message: `获取模型失败：${mapped.message}`,
      ...(mapped.hint ? { hint: mapped.hint } : {}),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export const listModels = fetchModelList;
