import { openSession } from "@atoms/agent-loop";
import type { AgentTool, ImagePart, ModelAdapter } from "@atoms/agent-loop";
import { imageFromDataUrl } from "@atoms/agent-loop";
import { createMemoryJournal } from "@atoms/agent-loop";
import { newId } from "../lib/id";
import { appendMessage, listMessages, updateMessage } from "../store/messageStore";
import { getProject } from "../store/projectStore";
import { readModelConfig } from "../store/settingsStore";
import type { MessageError, MessageImage, Step, VersionMeta, VersionSource } from "../store/types";
import { recordUsage } from "../store/usageStore";
import { commitVersion, getDraftVersion } from "../store/versionStore";
import { buildContext } from "./context";
import { mapProviderError } from "./errors";
import { buildSystemPrompt } from "./prompt";
import type { PromptMode } from "./prompt";
import { buildProvider } from "./provider";
import { PhaseTracker } from "./steps";

/** DeepSeek V4.1 Flash (deepseek-flash) allows up to 384K output tokens. */
export const MODEL_MAX_OUTPUT_TOKENS = 393_216;
/** Claude models allow up to 64K output tokens through the Anthropic Messages API. */
export const ANTHROPIC_MAX_OUTPUT_TOKENS = 64_000;
/** Long-form code output at the maximum budget can exceed 20 minutes. */
export const MODEL_REQUEST_TIMEOUT_MS = 1_800_000;
export const RUN_MAX_DURATION_MS = 3_600_000;

export interface ArtifactInput {
  text: string;
  mode: PromptMode;
  baseHtml: string | null;
  targetFids?: string[];
  label?: string;
}

export type ArtifactResult =
  | { ok: true; kind: "none" }
  | {
      ok: true;
      kind: "html";
      html: string;
      meta: VersionMeta;
      label: string;
      source: VersionSource;
    }
  | { ok: false; error: MessageError };

function stoppedFailure(result: { status: string; reason: string }): MessageError | null {
  if (result.status !== "stopped") return null;
  if (result.reason === "output_limit") {
    return {
      code: "OUTPUT_LIMIT",
      message: "模型输出达到长度上限，内容被截断，未生成完整 HTML",
      hint: "请换用支持更长输出的模型，或简化需求后重试",
    };
  }
  if (result.reason === "content_filter") {
    return {
      code: "CONTENT_FILTERED",
      message: "模型输出被安全策略过滤，未生成可用内容",
      hint: "请调整需求后重试",
    };
  }
  if (result.reason === "model_request_timeout" || result.reason === "time_limit") {
    return { code: "TIMEOUT", message: "生成超时", hint: "点「再试一次」" };
  }
  return null;
}

/** 产物管线（模块 05）：提取 / 校验 / 后处理 / 元信息。04 只编排，不重复实现。 */
export type ArtifactProcessor = (input: ArtifactInput) => Promise<ArtifactResult>;

export interface RunInput {
  projectId: string;
  text: string;
  mode: PromptMode;
  targetFids?: string[];
  label?: string;
  images?: MessageImage[];
}

export interface RunResult {
  ok: boolean;
  versionN?: number;
  error?: MessageError;
  aborted?: boolean;
}

export interface RunHooks {
  /** 测试与降级用：直接指定模型适配器，跳过 buildProvider */
  adapter?: ModelAdapter;
  artifact: ArtifactProcessor;
  tools?: readonly AgentTool[];
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolDraftStart?: (id: string, name: string) => void;
  onToolDraftDelta?: (id: string, delta: string) => void;
  onToolDraftClear?: () => void;
  onSteps?: (steps: Step[]) => void;
}

const running = new Set<string>();

/**
 * SDK 把流内异常压成 `run.result.error` 字符串，丢失 code（无法区分 401 / CORS / 超时）。
 * 包一层适配器保留原始错误对象，映射错误卡时用它（不改 vendored SDK）。
 */
function captureErrors(adapter: ModelAdapter): { adapter: ModelAdapter; lastError: () => unknown } {
  let failure: unknown;
  const wrapped: ModelAdapter = {
    id: adapter.id,
    ...(adapter.supportsImages === undefined ? {} : { supportsImages: adapter.supportsImages }),
    ...(adapter.contextWindowTokens === undefined ? {} : { contextWindowTokens: adapter.contextWindowTokens }),
    async *stream(request, signal) {
      try {
        yield* adapter.stream(request, signal);
      } catch (error) {
        failure = error;
        throw error;
      }
    },
  };
  return { adapter: wrapped, lastError: () => failure };
}

function seedJournal(
  history: { role: "user" | "assistant"; text: string; images?: MessageImage[] }[],
) {
  const journal = createMemoryJournal();
  const sessionId = newId();
  const events = [
    { type: "session.created", payload: { protocolVersion: 1 } },
    ...history.map((message) => {
      const content =
        message.images && message.images.length > 0
          ? [{ type: "text" as const, text: message.text }, ...message.images.map((image) => imageFromDataUrl(image.dataUrl))]
          : message.text;
      return {
        type: "message.committed",
        payload: { message: { id: newId(), role: message.role, content } },
      };
    }),
  ];
  return { journal, sessionId, events };
}

export async function runAgent(input: RunInput, hooks: RunHooks): Promise<RunResult> {
  if (running.has(input.projectId)) {
    return { ok: false, error: { code: "BUSY", message: "该项目正在生成中，请稍候" } };
  }
  // 占位必须在第一个 await 之前完成，否则两个并发调用都能通过守卫。
  running.add(input.projectId);
  try {
    const config = await readModelConfig();
    if (!config && !hooks.adapter) {
      return { ok: false, error: { code: "NO_MODEL", message: "尚未配置模型", hint: "打开模型设置填写 API URL 与 Key" } };
    }
    return await execute(input, hooks, config);
  } finally {
    running.delete(input.projectId);
  }
}

async function execute(
  input: RunInput,
  hooks: RunHooks,
  config: Awaited<ReturnType<typeof readModelConfig>>,
): Promise<RunResult> {
  const draft = await getDraftVersion(input.projectId);
  const baseHtml = draft?.html ?? null;
  const history = (await listMessages(input.projectId))
    .filter((message) => message.queued !== true)
    .map((message) => ({
      role: message.role,
      text: message.text,
      ...(message.images && message.images.length > 0 ? { images: message.images } : {}),
    }));

  const context = buildContext({ history, userText: input.text, currentHtml: baseHtml });
  let imageParts: ImagePart[] = [];
  try {
    imageParts = (input.images ?? []).map((image) => imageFromDataUrl(image.dataUrl));
  } catch {
    return {
      ok: false,
      error: { code: "IMAGE_INVALID", message: "图片无效或超出限制，请重新添加后再试" },
    };
  }
  await appendMessage({
    projectId: input.projectId,
    role: "user",
    text: input.text,
    ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
  });

  const baseAdapter = hooks.adapter ?? buildProvider(config!, { signal: hooks.signal });
  const { adapter, lastError } = captureErrors(baseAdapter);
  const systemPrompt = buildSystemPrompt({
    mode: input.mode,
    hasCurrentApp: baseHtml !== null,
    ...(input.targetFids === undefined ? {} : { targetFids: input.targetFids }),
    hasTools: (hooks.tools?.length ?? 0) > 0,
  });

  const { journal, sessionId, events } = seedJournal(context.history);
  const writer = await journal.openWriter(sessionId);
  await writer.commit({ commandId: newId(), expectedSequence: 0, events: events as never });
  await writer.close();

  const tracker = new PhaseTracker();
  let text = "";
  let streamFailure: unknown;
  let toolCalls = 0;
  const publish = () => hooks.onSteps?.(tracker.steps());
  const tools = hooks.tools?.map((tool): AgentTool => ({
    ...tool,
    async execute(input, context) {
      hooks.onToolDraftClear?.();
      tracker.onToolStart(tool.name, JSON.stringify(input ?? {}), context.invocationId);
      toolCalls += 1;
      publish();
      try {
        const result = await tool.execute(input, context);
        if (result.outcome === "succeeded") {
          tracker.onToolEnd(tool.name, result.content, context.invocationId);
        } else {
          tracker.onToolError(tool.name, result.content || "工具调用失败", context.invocationId);
        }
        publish();
        return result;
      } catch (error) {
        tracker.onToolError(
          tool.name,
          error instanceof Error ? error.message : String(error),
          context.invocationId,
        );
        publish();
        throw error;
      }
    },
  }));

  const session = await openSession({
    sessionId,
    journal,
    model: adapter,
    modelId: config?.model ?? "test-model",
    systemPrompt,
    ...(tools === undefined ? {} : { tools }),
    // 内置文件 / 终端类工具不注册；只挂 MCP 工具
    context: false,
    limits: {
      maxOutputTokens:
        config?.protocol === "anthropic" && !config.model.toLowerCase().includes("deepseek")
          ? ANTHROPIC_MAX_OUTPUT_TOKENS
          : MODEL_MAX_OUTPUT_TOKENS,
      modelRequestTimeoutMs: MODEL_REQUEST_TIMEOUT_MS,
      maxRunDurationMs: RUN_MAX_DURATION_MS,
    },
  });

  publish();

  const run = await session.start({
    text: context.text,
    ...(imageParts.length > 0 ? { images: imageParts } : {}),
  });
  const abort = () => run.cancel("user_cancelled");
  hooks.signal?.addEventListener("abort", abort, { once: true });

  try {
    for await (const observation of run.events) {
      const event = (
        observation as { event?: { type?: string; delta?: string; id?: string; name?: string } }
      ).event;
      if (observation.type === "model.delta" && event?.type === "text" && typeof event.delta === "string") {
        text += event.delta;
        tracker.onDelta(event.delta);
        hooks.onDelta?.(event.delta);
        publish();
      } else if (
        observation.type === "model.delta" &&
        event?.type === "reasoning.summary" &&
        typeof event.delta === "string"
      ) {
        hooks.onReasoning?.(event.delta);
      } else if (
        observation.type === "model.delta" &&
        event?.type === "tool.start" &&
        typeof event.id === "string" &&
        typeof event.name === "string"
      ) {
        hooks.onToolDraftStart?.(event.id, event.name);
      } else if (
        observation.type === "model.delta" &&
        event?.type === "tool.delta" &&
        typeof event.id === "string" &&
        typeof event.delta === "string"
      ) {
        hooks.onToolDraftDelta?.(event.id, event.delta);
      }
    }
  } catch (error) {
    // SDK 通常把流内异常压进 run.result；这里只在事件流本身抛错时兜底，且不重复记用量。
    if (!hooks.signal?.aborted) {
      streamFailure = lastError() ?? error;
    }
  }

  let result = await run.result;
  let aborted = result.status === "cancelled" || hooks.signal?.aborted === true;

  if (toolCalls > 0) await recordUsage({ kind: "tool", toolCalls });
  publish();

  if (aborted) {
    tracker.onError("已停止");
    publish();
    await appendMessage({ projectId: input.projectId, role: "assistant", text: "已停止", steps: tracker.steps() });
    await session.close();
    return { ok: false, aborted: true };
  }

  tracker.onFinish();
  publish();

  const usage = {
    calls: Math.max(1, result.usage.attempts),
    promptTokens: result.usage.inputTokensKnown,
    completionTokens: result.usage.outputTokensKnown,
  };
  // 成功路径的用量由 commitVersion 统一累加（03 §4.1）；无版本产出的路径在这里补记一次。
  const recordUsageOnce = async () => {
    await recordUsage({ kind: "llm", ...usage });
  };

  if (result.status === "failed" || streamFailure !== undefined) {
    const mapped = mapProviderError(
      lastError() ?? streamFailure ?? Object.assign(new Error(result.error ?? "生成失败"), { code: "PROVIDER_ERROR" }),
    );
    tracker.onError(mapped.message);
    publish();
    await recordUsageOnce();
    await appendMessage({ projectId: input.projectId, role: "assistant", text: mapped.message, steps: tracker.steps(), error: mapped });
    await session.close();
    return { ok: false, error: mapped };
  }

  const stopped = stoppedFailure(result);
  if (stopped) {
    tracker.onError(stopped.message);
    publish();
    await recordUsageOnce();
    await appendMessage({
      projectId: input.projectId,
      role: "assistant",
      text: stopped.message,
      steps: tracker.steps(),
      error: stopped,
    });
    await session.close();
    return { ok: false, error: stopped };
  }

  const artifactFor = (candidate: string) =>
    hooks.artifact({
      text: candidate,
      mode: input.mode,
      baseHtml,
      ...(input.targetFids === undefined ? {} : { targetFids: input.targetFids }),
      ...(input.label === undefined ? {} : { label: input.label }),
    });
  let artifact = await artifactFor(text);
  let retried = false;

  // 05 §7: validation failures get one automatic retry with a fix instruction.
  while (!artifact.ok && !retried && !aborted) {
    retried = true;
    const fix = artifact.error.hint ?? `上一次输出未通过校验：${artifact.error.message}。请重新输出完整的 HTML 代码块。`;
    const retryRun = await session.start({ text: fix });
    const onAbort = () => retryRun.cancel("user_cancelled");
    hooks.signal?.addEventListener("abort", onAbort, { once: true });
    let retryText = "";
    let retryFailure: unknown;
    try {
      for await (const observation of retryRun.events) {
        const event = (
          observation as { event?: { type?: string; delta?: string; id?: string; name?: string } }
        ).event;
        if (observation.type === "model.delta" && event?.type === "text" && typeof event.delta === "string") {
          retryText += event.delta;
          tracker.onDelta(event.delta);
          hooks.onDelta?.(event.delta);
          publish();
        } else if (
          observation.type === "model.delta" &&
          event?.type === "reasoning.summary" &&
          typeof event.delta === "string"
        ) {
          hooks.onReasoning?.(event.delta);
        } else if (
          observation.type === "model.delta" &&
          event?.type === "tool.start" &&
          typeof event.id === "string" &&
          typeof event.name === "string"
        ) {
          hooks.onToolDraftStart?.(event.id, event.name);
        } else if (
          observation.type === "model.delta" &&
          event?.type === "tool.delta" &&
          typeof event.id === "string" &&
          typeof event.delta === "string"
        ) {
          hooks.onToolDraftDelta?.(event.id, event.delta);
        }
      }
    } catch (error) {
      if (!hooks.signal?.aborted) retryFailure = lastError() ?? error;
    }
    hooks.signal?.removeEventListener("abort", onAbort);
    result = await retryRun.result;
    aborted = result.status === "cancelled" || hooks.signal?.aborted === true;
    usage.calls += Math.max(1, result.usage.attempts);
    usage.promptTokens += result.usage.inputTokensKnown;
    usage.completionTokens += result.usage.outputTokensKnown;
    if (aborted) break;
    if (result.status === "failed" || retryFailure !== undefined) {
      streamFailure = retryFailure ?? streamFailure;
      break;
    }
    if (stoppedFailure(result)) break;
    text = retryText;
    artifact = await artifactFor(retryText);
  }
  await session.close();

  if (aborted) {
    tracker.onError("已停止");
    publish();
    await appendMessage({ projectId: input.projectId, role: "assistant", text: "已停止", steps: tracker.steps() });
    return { ok: false, aborted: true };
  }

  if (result.status === "failed" || streamFailure !== undefined) {
    const mapped = mapProviderError(
      lastError() ?? streamFailure ?? Object.assign(new Error(result.error ?? "生成失败"), { code: "PROVIDER_ERROR" }),
    );
    tracker.onError(mapped.message);
    publish();
    await recordUsageOnce();
    await appendMessage({ projectId: input.projectId, role: "assistant", text: mapped.message, steps: tracker.steps(), error: mapped });
    return { ok: false, error: mapped };
  }

  const stoppedRetry = stoppedFailure(result);
  if (stoppedRetry) {
    tracker.onError(stoppedRetry.message);
    publish();
    await recordUsageOnce();
    await appendMessage({
      projectId: input.projectId,
      role: "assistant",
      text: stoppedRetry.message,
      steps: tracker.steps(),
      error: stoppedRetry,
    });
    return { ok: false, error: stoppedRetry };
  }

  if (!artifact.ok) {
    tracker.onError(artifact.error.message);
    publish();
    await recordUsageOnce();
    await appendMessage({
      projectId: input.projectId,
      role: "assistant",
      text: artifact.error.message,
      steps: tracker.steps(),
      error: artifact.error,
    });
    return { ok: false, error: artifact.error };
  }

  if (artifact.kind === "none") {
    await recordUsageOnce();
    await appendMessage({ projectId: input.projectId, role: "assistant", text, steps: tracker.steps() });
    return { ok: true };
  }

  const assistant = await appendMessage({ projectId: input.projectId, role: "assistant", text, steps: tracker.steps() });
  const version = await commitVersion({
    projectId: input.projectId,
    html: artifact.html,
    label: artifact.label,
    source: artifact.source,
    meta: artifact.meta,
    messageId: assistant.id,
    usage,
  });
  tracker.onVerified();
  publish();
  await updateMessage(assistant.id, { steps: tracker.steps() });

  const project = await getProject(input.projectId);
  return { ok: true, versionN: version.n, ...(project ? {} : {}) };
}
