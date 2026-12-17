import type { ModelRequest } from "@atoms/agent-loop";
import type { ConnectorTestResult } from "@atoms/connector-spec";
import type { ModelSetting } from "../../store/types";
import { mapProviderError } from "../../agent/errors";
import { buildProvider } from "../../agent/provider";

export const TEST_MODEL_TIMEOUT_MS = 15_000;

export interface TestModelOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => number;
}

const TIMEOUT_CODE = "MODEL_REQUEST_TIMEOUT";
const DETAIL_LIMIT = 300;

function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

export async function testModelConfig(
  cfg: ModelSetting,
  options: TestModelOptions = {},
): Promise<ConnectorTestResult> {
  const now = options.now ?? Date.now;
  const started = now();
  const timeoutMs = options.timeoutMs ?? TEST_MODEL_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = false;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      externallyAborted = true;
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let reply = "";
  try {
    if (controller.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const provider = buildProvider(cfg, {
      signal: controller.signal,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    const request: ModelRequest = {
      model: cfg.model,
      messages: [{ role: "user", content: "ping" }],
      tools: [],
      maxOutputTokens: 8,
      purpose: "auxiliary",
    };

    for await (const event of provider.stream(request, controller.signal)) {
      if (event.type === "text") reply += event.delta;
      else if (event.type === "error") throw event.error;
    }

    if (timedOut) {
      throw Object.assign(new Error("model request timed out"), { code: TIMEOUT_CODE });
    }

    const latencyMs = Math.max(0, Math.round(now() - started));
    const detail = redactSecret(reply.trim(), cfg.apiKey);
    const preview = detail.length > 80 ? `${detail.slice(0, 80)}…` : detail;
    return {
      ok: true,
      message: `连接成功 · ${latencyMs}ms · 模型回复：${preview === "" ? "（无文本回复）" : `"${preview}"`}`,
      latencyMs,
      ...(detail === "" ? {} : { detail }),
    };
  } catch (error) {
    const latencyMs = Math.max(0, Math.round(now() - started));
    const effectiveError = timedOut
      ? Object.assign(new Error("model request timed out"), { code: TIMEOUT_CODE })
      : externallyAborted
        ? Object.assign(new Error("Aborted"), { name: "AbortError" })
        : error;
    const mapped = mapProviderError(effectiveError);
    const message = redactSecret(mapped.message, cfg.apiKey);

    const rawDetail = error instanceof Error ? error.message : String(error);
    const parts: string[] = [];
    if (mapped.hint) parts.push(mapped.hint);
    if (!timedOut && rawDetail !== "" && rawDetail !== mapped.message) parts.push(rawDetail);
    const detail = redactSecret(parts.join(" · "), cfg.apiKey).slice(0, DETAIL_LIMIT);

    return {
      ok: false,
      message,
      latencyMs,
      ...(detail === "" ? {} : { detail }),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
