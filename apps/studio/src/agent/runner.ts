import { openSession } from "@atoms/agent-loop";
import type { AgentTool, ImagePart, ModelAdapter } from "@atoms/agent-loop";
import { imageFromDataUrl } from "@atoms/agent-loop";
import { createMemoryJournal } from "@atoms/agent-loop";
import { newId } from "../lib/id";
import { appendMessage, listMessages } from "../store/messageStore";
import { setClarification } from "../store/projectStore";
import { commitProjectSnapshot } from "../store/project-snapshot";
import { projectTurn, type ProjectHooks } from "./project-tools";
import { readModelConfig } from "../store/settingsStore";
import type { MessageError, MessageImage, Step } from "../store/types";
import { recordUsage } from "../store/usageStore";
import { buildContext } from "./context";
import { mapProviderError } from "./errors";
import { buildProvider } from "./provider";
import { PhaseTracker } from "./steps";

/** DeepSeek V4.1 Flash (deepseek-flash) allows up to 384K output tokens. */
export const MODEL_MAX_OUTPUT_TOKENS = 393_216;
/** Claude models allow up to 64K output tokens through the Anthropic Messages API. */
export const ANTHROPIC_MAX_OUTPUT_TOKENS = 64_000;
/** Long-form code output at the maximum budget can exceed 20 minutes. */
export const MODEL_REQUEST_TIMEOUT_MS = 1_800_000;
export const RUN_MAX_DURATION_MS = 3_600_000;

function stoppedFailure(result: { status: string; reason: string }): MessageError | null {
  if (result.status !== "stopped") return null;
  switch (result.reason) {
    case "output_limit":
      return {
        code: "OUTPUT_LIMIT",
        message: "模型本次输出达到长度上限，内容被截断，工程尚未完成，本次没有提交半成品。",
        hint: "请换用支持更长输出的模型，或简化需求后点「再试一次」。",
      };
    case "content_filter":
      return {
        code: "CONTENT_FILTERED",
        message: "模型输出被安全策略过滤，工程尚未完成，本次没有提交半成品。",
        hint: "请调整需求后点「再试一次」。",
      };
    case "model_request_timeout":
      return { code: "TIMEOUT", message: "单次模型请求超时，工程尚未完成，本次没有提交半成品。", hint: "点「再试一次」继续生成。" };
    case "time_limit":
      return { code: "TIMEOUT", message: "本轮生成超过最长运行时间，工程尚未完成，本次没有提交半成品。", hint: "点「再试一次」继续生成。" };
    case "tool_limit":
      return { code: "TOOL_LIMIT", message: "工具调用次数达到本轮上限，工程尚未完成，本次没有提交半成品。", hint: "点「再试一次」继续生成。" };
    case "step_limit":
      return { code: "STEP_LIMIT", message: "模型步骤达到本轮上限，工程尚未完成，本次没有提交半成品。", hint: "点「再试一次」继续生成。" };
    case "attempt_limit":
      return { code: "ATTEMPT_LIMIT", message: "模型请求尝试次数达到本轮上限，工程尚未完成，本次没有提交半成品。", hint: "点「再试一次」继续生成。" };
    case "context_limit":
      return { code: "CONTEXT_LIMIT", message: "对话上下文达到上限，自动压缩后仍无法继续，工程尚未完成，本次没有提交半成品。", hint: "请缩短需求或拆分任务后重试。" };
    case "budget_limit":
      return { code: "BUDGET_LIMIT", message: "本轮生成达到费用预算上限，工程尚未完成，本次没有提交半成品。", hint: "请调整预算后重试。" };
    case "budget_unverifiable":
      return { code: "BUDGET_UNVERIFIABLE", message: "无法确认本轮生成的费用预算用量，已停止，工程尚未完成，本次没有提交半成品。", hint: "请检查模型配置后重试。" };
    case "recovery_required":
      return { code: "RECOVERY_REQUIRED", message: "有工具调用的执行结果无法确认，为避免提交不完整工程已停止；本次没有提交半成品。", hint: "请检查当前版本后点「再试一次」。" };
    default:
      return { code: "RUN_STOPPED", message: `生成未完成，运行已停止（${result.reason}），本次没有提交半成品。`, hint: "点「再试一次」继续生成。" };
  }
}

export interface RunInput {
  projectId: string;
  text: string;
  images?: MessageImage[];
}

export interface RunResult {
  ok: boolean;
  awaitingAnswer?: boolean;
  sourceRevision?: number;
  error?: MessageError;
  aborted?: boolean;
}

export interface RunHooks {
  project: ProjectHooks;
  /** 测试与降级用：直接指定模型适配器，跳过 buildProvider */
  adapter?: ModelAdapter;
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
  const history = (await listMessages(input.projectId))
    .filter((message) => message.queued !== true)
    .map((message) => ({
      role: message.role,
      text: message.text,
      ...(message.images && message.images.length > 0 ? { images: message.images } : {}),
    }));

  const context = buildContext({ history, userText: input.text });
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
  const turn = await projectTurn(input.projectId, hooks.project);
  const systemPrompt = turn.prompt;

  const { journal, sessionId, events } = seedJournal(context.history);
  const writer = await journal.openWriter(sessionId);
  await writer.commit({ commandId: newId(), expectedSequence: 0, events: events as never });
  await writer.close();

  const tracker = new PhaseTracker();
  let text = "";
  let streamFailure: unknown;
  let toolCalls = 0;
  const publish = () => hooks.onSteps?.(tracker.steps());
  const declarations = [...turn.tools, ...(hooks.tools ?? [])];
  const tools = declarations.map((tool): AgentTool => ({
    ...tool,
    async execute(input, context) {
      hooks.onToolDraftClear?.();
      tracker.onToolStart(tool.name, JSON.stringify(input ?? {}), context.invocationId);
      toolCalls += 1;
      publish();
      try {
        const result = await tool.execute(input, context);
        if (tool.name === "ask_user" && turn.state().clarification) run.cancel("user_cancelled");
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
    authorize: async (tool) => tool.effect === "read" || !!turn.tools.some(local => local.name === tool.name && tool.effect === "write"),
    tools,
    // 仅开放受限项目工具和用户配置的 MCP 工具。
    context: false,
    limits: {
      maxOutputTokens:
        config?.protocol === "anthropic" && !config.model.toLowerCase().includes("deepseek")
          ? ANTHROPIC_MAX_OUTPUT_TOKENS
          : MODEL_MAX_OUTPUT_TOKENS,
      modelRequestTimeoutMs: MODEL_REQUEST_TIMEOUT_MS,
      maxRunDurationMs: RUN_MAX_DURATION_MS,
      maxModelCalls: 240,
      maxTotalAttempts: 360,
      maxAuxiliaryCalls: 32,
      maxToolCalls: 640,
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

  const result = await run.result;
  const aborted = (result.status === "cancelled" && !turn.state().clarification) || hooks.signal?.aborted === true;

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

  await session.close();
  await recordUsageOnce();
  const { clarification, failure, template, files, reason, baseRevision, dirty } = turn.state();
  const message = { projectId: input.projectId, role: "assistant" as const, steps: tracker.steps() };
  if (clarification) {
    await appendMessage({ ...message, text: clarification.questions.map(q => q.question).join("\n\n") });
    return { ok: true, awaitingAnswer: true };
  }
  if (failure || !template || !dirty) {
    const error = { code: failure?.code ?? "NO_SOURCE", message: failure?.message ?? "模型没有提交工程修改，请重新生成" };
    await appendMessage({ ...message, text: error.message, error });
    return { ok: false, error };
  }
  const answer = await appendMessage({ ...message, text: text || reason });
  const snapshot = await commitProjectSnapshot({ projectId: input.projectId, template, files, baseRevision, label: reason, messageId: answer.id });
  await setClarification(input.projectId, undefined);
  return { ok: true, sourceRevision: snapshot.revision };
}
