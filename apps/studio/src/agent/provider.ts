import { AnthropicProvider, OpenAIChatProvider, OpenAIResponsesProvider } from "@atoms/agent-loop";
import type { ModelAdapter } from "@atoms/agent-loop";
import type { ModelSetting, Protocol } from "../store/types";

export type { Protocol };

/**
 * 用户可能把完整端点路径粘进来；SDK 的 Provider 只在 baseUrl 后拼固定后缀，
 * 所以这里剥离到 base，避免出现 /chat/completions/chat/completions 或 /v1/v1/messages。
 */
export function normalizeBaseUrl(baseUrl: string, protocol: Protocol): string {
  let url = baseUrl.trim().replace(/\/+$/, "");
  url = url.replace(/\/chat\/completions$/, "");
  url = url.replace(/\/responses$/, "");
  url = url.replace(/\/v1\/messages$/, "");
  url = url.replace(/\/+$/, "");
  if (protocol === "anthropic" && /\/v1$/.test(url)) url = url.slice(0, -3);
  return url;
}

export interface BuildProviderOptions {
  signal?: AbortSignal;
  /** 测试与降级用：替换底层 fetch */
  fetch?: typeof globalThis.fetch;
}

/**
 * 按用户设置构造 Provider。「测试连接」与 Agent 走同一个工厂，保证一致性。
 * 浏览器直连 Anthropic 需要 `anthropic-dangerous-direct-browser-access` 头，
 * vendored Provider 不发这个头，因此在 fetch 层补齐（不改 SDK）。
 */
export function buildProvider(config: ModelSetting, options: BuildProviderOptions = {}): ModelAdapter {
  const baseUrl = normalizeBaseUrl(config.baseUrl, config.protocol);
  const apiKey = () => config.apiKey;
  const base = options.fetch ?? globalThis.fetch;

  const fetcher: typeof globalThis.fetch =
    config.protocol === "anthropic"
      ? (input, init) =>
          base(input, {
            ...init,
            headers: { ...(init?.headers as Record<string, string> | undefined), "anthropic-dangerous-direct-browser-access": "true" },
          })
      : base;

  const providerOptions = { apiKey, baseUrl, fetch: fetcher };
  switch (config.protocol) {
    case "openai-chat":
      return new OpenAIChatProvider(providerOptions);
    case "openai-responses":
      return new OpenAIResponsesProvider(providerOptions);
    case "anthropic":
      return new AnthropicProvider(providerOptions);
  }
}
