import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import * as Select from "@radix-ui/react-select";
import { ArrowLeft, Check, ChevronDown, Eye, EyeOff, Loader2, RefreshCw, X } from "lucide-react";
import type { ModelSetting, Protocol } from "../../store/types";
import {
  clearModelConfig,
  readModelConfig,
  writeModelConfig,
} from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { maskSecret } from "../../lib/redact";
import { MODEL_BASE_URL_PLACEHOLDERS, MODEL_CONFIG_FIELDS } from "./registry";
import { testModelConfig } from "./model-test";
import { fetchModelList } from "./model-list";
import type { ConnectorTestResult } from "@atoms/connector-spec";

const PROTOCOL_LABELS: Record<Protocol, string> = {
  "openai-chat": "OpenAI 兼容（Chat Completions）",
  "openai-responses": "OpenAI Responses",
  anthropic: "Anthropic",
};

const PROTOCOL_ORDER: Protocol[] = ["openai-chat", "openai-responses", "anthropic"];

function suggestionsForModel(): string[] {
  const field = MODEL_CONFIG_FIELDS.find((item) => item.key === "model");
  return field && "suggestions" in field && Array.isArray(field.suggestions) ? [...field.suggestions] : [];
}

export function ModelConfigContent({
  onBack,
  onDone,
}: {
  onBack?: (() => void) | undefined;
  onDone?: (() => void) | undefined;
}) {
  const existing = useLiveQuery(() => readModelConfig(), []);
  const [protocol, setProtocol] = useState<Protocol>("openai-chat");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [reveal, setReveal] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectorTestResult | null>(null);
  const [message, setMessage] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsMessage, setModelsMessage] = useState("");
  const [modelsHint, setModelsHint] = useState("");
  const modelsAbort = useRef<AbortController | null>(null);
  const suggestions = useMemo(suggestionsForModel, []);

  useEffect(() => {
    if (!existing) return;
    setProtocol(existing.protocol);
    setBaseUrl(existing.baseUrl);
    setModel(existing.model);
    setApiKey("");
  }, [existing?.updatedAt]);

  const effectiveKey = apiKey.trim() || existing?.apiKey || "";
  const modelOptions = models.length > 0 ? models : suggestions;

  const loadModels = useCallback(async () => {
    const base = baseUrl.trim();
    if (!base || !effectiveKey) {
      setModels([]);
      setModelsMessage("");
      setModelsHint("");
      setLoadingModels(false);
      return;
    }
    try {
      const parsed = new URL(base);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    } catch {
      return;
    }
    modelsAbort.current?.abort();
    const controller = new AbortController();
    modelsAbort.current = controller;
    setLoadingModels(true);
    setModelsMessage("");
    setModelsHint("");
    const next = await fetchModelList(
      { protocol, baseUrl: base, apiKey: effectiveKey },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setLoadingModels(false);
    if (!next.ok) {
      setModels([]);
      setModelsMessage(next.message);
      setModelsHint(next.hint ?? "");
      return;
    }
    setModels(next.models);
    if (next.models.length === 0) {
      setModelsMessage("端点未返回任何模型，可手动填写模型名称");
      return;
    }
    setModelsMessage(`已自动获取 ${next.models.length} 个模型，可从输入框下拉选择`);
    setModel((current) => (current.trim() === "" ? next.models[0]! : current));
  }, [protocol, baseUrl, effectiveKey]);

  // Auto-fetch once the URL and key form a valid request; debounce while typing.
  useEffect(() => {
    const timer = setTimeout(() => void loadModels(), 600);
    return () => {
      clearTimeout(timer);
      modelsAbort.current?.abort();
    };
  }, [loadModels]);

  useEffect(() => () => modelsAbort.current?.abort(), []);

  const draft = (): ModelSetting => ({
    connectorId: "model.openai-compatible",
    protocol,
    baseUrl: baseUrl.trim(),
    apiKey: effectiveKey,
    model: model.trim(),
    updatedAt: new Date().toISOString(),
    verified: false,
  });

  const validate = (): string | null => {
    if (!baseUrl.trim()) return "请填写 Base URL";
    try {
      const parsed = new URL(baseUrl.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Base URL 需以 http(s):// 开头";
    } catch {
      return "Base URL 格式不正确";
    }
    if (!effectiveKey) return "请填写 API Key";
    if (!model.trim()) return "请填写模型名称";
    return null;
  };

  const save = async (verified: boolean) => {
    const issue = validate();
    if (issue) {
      setMessage(issue);
      return;
    }
    const setting = { ...draft(), verified };
    await writeModelConfig(setting);
    useUiStore.getState().pushToast({ message: verified ? "模型已保存并验证" : "模型已保存（未验证）" });
    onDone?.();
  };

  const test = async () => {
    const issue = validate();
    if (issue) {
      setMessage(issue);
      return;
    }
    setTesting(true);
    setMessage("");
    setResult(null);
    try {
      const next = await testModelConfig(draft());
      setResult(next);
      if (next.ok) {
        await writeModelConfig({ ...draft(), verified: true });
        useUiStore.getState().pushToast({ message: "模型连接成功" });
      }
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : "测试失败" });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        {onBack ? (
          <button
            type="button"
            aria-label="返回 Connectors"
            onClick={onBack}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <ArrowLeft size={15} strokeWidth={1.75} />
          </button>
        ) : null}
        <div>
          <Dialog.Title className="text-[16px] font-semibold">模型服务</Dialog.Title>
          <p className="text-[11.5px] text-ink-3">Model Service · 浏览器直连</p>
        </div>
      </div>

      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-[12px] text-ink-2">协议</span>
          <Select.Root value={protocol} onValueChange={(value) => setProtocol(value as Protocol)}>
            <Select.Trigger className="flex h-9 w-full items-center justify-between rounded-input border border-line bg-panel px-3 text-[12.5px]">
              <Select.Value />
              <Select.Icon>
                <ChevronDown size={13} strokeWidth={1.75} />
              </Select.Icon>
            </Select.Trigger>
            <Select.Portal>
              <Select.Content
                position="popper"
                sideOffset={4}
                className="z-[60] w-[var(--radix-select-trigger-width)] rounded-card border border-line bg-panel p-1 shadow-dialog"
              >
                <Select.Viewport>
                  {PROTOCOL_ORDER.map((value) => (
                    <Select.Item
                      key={value}
                      value={value}
                      className="cursor-pointer rounded-button px-2 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-line-soft"
                    >
                      <Select.ItemText>{PROTOCOL_LABELS[value]}</Select.ItemText>
                    </Select.Item>
                  ))}
                </Select.Viewport>
              </Select.Content>
            </Select.Portal>
          </Select.Root>
        </label>

        <label className="block">
          <span className="mb-1 block text-[12px] text-ink-2">Base URL</span>
          <input
            type="url"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={MODEL_BASE_URL_PLACEHOLDERS[protocol]}
            className="h-9 w-full rounded-input border border-line px-3 text-[12.5px] outline-none focus:border-brand/60"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-[12px] text-ink-2">API Key</span>
          <div className="relative">
            <input
              type={reveal ? "text" : "password"}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={existing?.apiKey ? maskSecret(existing.apiKey) : "sk-…"}
              autoComplete="off"
              className="h-9 w-full rounded-input border border-line px-3 pr-10 text-[12.5px] outline-none focus:border-brand/60"
            />
            <button
              type="button"
              aria-label={reveal ? "隐藏 API Key" : "显示 API Key"}
              onClick={() => setReveal((value) => !value)}
              className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded text-ink-3 hover:bg-line-soft"
            >
              {reveal ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
            </button>
          </div>
          {existing?.apiKey ? (
            <span className="mt-1 block text-[11px] text-ink-3">已保存：只显示末 4 位；留空则沿用已保存的 Key</span>
          ) : null}
        </label>

        <div className="block">
          <div className="mb-1 flex items-center justify-between">
            <label htmlFor="atoms-model-input" className="block text-[12px] text-ink-2">
              模型
            </label>
            <button
              type="button"
              onClick={() => void loadModels()}
              disabled={loadingModels}
              className="inline-flex items-center gap-1 text-[11.5px] text-brand hover:underline disabled:opacity-50"
            >
              <RefreshCw size={11} strokeWidth={1.75} className={loadingModels ? "atoms-spin" : undefined} />
              {loadingModels ? "获取中…" : "自动获取模型"}
            </button>
          </div>
          <input
            id="atoms-model-input"
            list="atoms-model-suggestions"
            value={model}
            onChange={(event) => {
              setModel(event.target.value);
              setMessage("");
            }}
            placeholder="例如 gpt-4o-mini"
            className="h-9 w-full rounded-input border border-line px-3 text-[12.5px] outline-none focus:border-brand/60"
          />
          <datalist id="atoms-model-suggestions">
            {modelOptions.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
          <p
            className={`mt-1 min-h-[16px] text-[11px] ${
              modelsMessage && modelsHint ? "text-danger" : "text-ink-3"
            }`}
            role="status"
          >
            {loadingModels
              ? "正在从端点自动获取模型列表…"
              : modelsMessage ||
                (baseUrl.trim() && effectiveKey
                  ? "将自动获取该端点的可用模型"
                  : "填写 Base URL 与 API Key 后自动获取模型")}
          </p>
          {modelsHint ? <p className="text-[11px] leading-relaxed text-ink-3">{modelsHint}</p> : null}
        </div>

        <p className="text-[11.5px] leading-relaxed text-ink-3">
          浏览器直连需要端点支持跨域（CORS）。OpenAI 官方端点不支持；Anthropic 由本应用自动附加浏览器访问头；本地 Ollama 需设置 OLLAMA_ORIGINS=*。
        </p>
        <p className="rounded-button border border-line bg-sidebar px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-2">
          Key 仅保存在此浏览器的本地存储（IndexedDB），不会上传到任何服务器；请只在你自己的设备上使用。
        </p>

        {message ? <p className="text-[12px] text-danger">{message}</p> : null}
        {result ? (
          <div
            role="status"
            className={`rounded-button border px-3 py-2 text-[12px] ${
              result.ok ? "border-ok/30 bg-ok/5 text-ok" : "border-danger/40 bg-danger/5 text-danger"
            }`}
          >
            {result.ok ? <Check size={13} className="mr-1 inline" strokeWidth={2} /> : null}
            {result.message}
            {result.detail && !result.ok ? <div className="mt-1 text-[11px] text-ink-3">{result.detail}</div> : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => void test()}
            disabled={testing}
            className="inline-flex h-8 items-center gap-1.5 rounded-button border border-line bg-panel px-3 text-[12px] text-ink-2 hover:bg-line-soft disabled:opacity-50"
          >
            {testing ? <Loader2 size={13} className="atoms-spin" /> : null}
            测试连接
          </button>
          <button
            type="button"
            onClick={() => void save(Boolean(result?.ok))}
            className="h-8 rounded-button bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-hover"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => {
              void clearModelConfig().then(() => {
                setBaseUrl("");
                setApiKey("");
                setModel("");
                setResult(null);
                setMessage("");
                setModels([]);
                setModelsMessage("");
                setModelsHint("");
                modelsAbort.current?.abort();
                useUiStore.getState().pushToast({ message: "已清除模型配置" });
              });
            }}
            className="ml-auto h-8 rounded-button px-2 text-[12px] text-danger hover:bg-danger/5"
          >
            清除配置
          </button>
          {onDone ? null : (
            <Dialog.Close asChild>
              <button
                type="button"
                className="grid h-8 w-8 place-items-center rounded-button text-ink-3 hover:bg-line-soft"
                aria-label="关闭"
              >
                <X size={15} strokeWidth={1.75} />
              </button>
            </Dialog.Close>
          )}
        </div>
      </div>
    </div>
  );
}

export function ModelDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="atoms-scroll fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[520px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-dialog bg-panel p-5 shadow-dialog">
          <Dialog.Description className="sr-only">填写模型服务的协议、地址、Key 与模型</Dialog.Description>
          <ModelConfigContent onDone={() => onOpenChange(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
