import { memo, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BrainCircuit,
  Check,
  ChevronDown,
  Code2,
  ListTree,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import { MessagePrimitive, type MessageState } from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import type { Message, MessageError, Step, StepPhase } from "../../store/types";
import { formatMs } from "../../lib/format";

const PHASE_LABEL: Record<StepPhase, string> = {
  understand: "理解需求",
  plan: "规划工程",
  write: "修改工程文件",
  verify: "检查工程",
};

const PHASE_HINT: Record<StepPhase, string> = {
  understand: "正在理解你的目标、页面用途与约束条件…",
  plan: "正在规划页面结构、交互流程与数据模型…",
  write: "正在通过工程工具读取和修改源码…",
  verify: "正在检查工程结果…",
};

const PHASE_ICON: Record<StepPhase, typeof Sparkles> = {
  understand: Sparkles,
  plan: ListTree,
  write: Code2,
  verify: ShieldCheck,
};

const PHASE_ORDER: StepPhase[] = ["understand", "plan", "write", "verify"];

function MarkdownText() {
  return <MarkdownTextPrimitive className="atoms-markdown text-[13px] leading-[1.65] text-ink" />;
}

/** Old messages written before final-step persistence may still contain a running step. */
export function settlePersistedSteps(message: Pick<Message, "steps" | "error" | "createdAt">): Step[] {
  const steps = message.steps ?? [];
  if (!steps.some((step) => step.status === "running")) return steps;
  const parsed = Date.parse(message.createdAt);
  const settledAt = Number.isFinite(parsed) ? parsed : Date.now();
  return steps.map((step) =>
    step.status === "running"
      ? {
          ...step,
          status: message.error ? ("error" as const) : ("done" as const),
          endedAt: step.endedAt ?? settledAt,
          ...(message.error && !step.error ? { error: message.error.message } : {}),
        }
      : step,
  );
}

function duration(step: Step, now: number): string {
  const end = step.endedAt ?? (step.status === "running" ? now : undefined);
  if (end === undefined) return "";
  return formatMs(Math.max(0, end - step.startedAt));
}

function PhaseStep({ step, now }: { step: Step; now: number }) {
  const phase = step.phase ?? "understand";
  const Icon = PHASE_ICON[phase];
  if (step.status === "done") {
    return (
      <div className="flex items-center gap-2 rounded-button px-1.5 py-[3px] text-[11.5px] text-ink-3">
        <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-ok/10 text-ok">
          <Check size={11} strokeWidth={2.2} />
        </span>
        <span>{PHASE_LABEL[phase]}</span>
        <span className="ml-auto tabular-nums text-[10.5px] text-ink-3">{duration(step, now)}</span>
      </div>
    );
  }
  const failed = step.status === "error";
  return (
    <div
      className={`atoms-rise rounded-input border px-2.5 py-2 ${
        failed ? "border-danger/35 bg-danger/5" : "border-brand/20 bg-brand-soft/45"
      }`}
    >
      <div className="flex items-center gap-2">
        <span
          className={`grid h-6 w-6 shrink-0 place-items-center rounded-button ${
            failed ? "bg-danger/10 text-danger" : "bg-panel text-brand shadow-card"
          }`}
        >
          <Icon size={13} strokeWidth={1.9} />
        </span>
        <span className={`text-[12px] font-medium ${failed ? "text-danger" : "text-ink"}`}>
          {PHASE_LABEL[phase]}
        </span>
        {!failed ? (
          <span className="atoms-dots flex items-center gap-0.5" aria-hidden>
            <span className="h-1 w-1 rounded-full bg-brand" />
            <span className="h-1 w-1 rounded-full bg-brand" />
            <span className="h-1 w-1 rounded-full bg-brand" />
          </span>
        ) : null}
        <span className="ml-auto text-[10.5px] tabular-nums text-ink-3">{duration(step, now)}</span>
      </div>
      <p className={`mt-1 pl-8 text-[11px] leading-relaxed ${failed ? "text-danger" : "text-ink-3"}`}>
        {failed ? step.error ?? "这一步没有完成" : PHASE_HINT[phase]}
      </p>
      {!failed ? (
        <div className="atoms-progress-track ml-8 mt-2">
          <div className="atoms-progress-bar" />
        </div>
      ) : null}
    </div>
  );
}

function ToolStep({ step, now }: { step: Step; now: number }) {
  const [open, setOpen] = useState(step.status === "running");
  const failed = step.status === "error";
  const running = step.status === "running";
  return (
    <div className="atoms-rise rounded-input border border-line-soft bg-panel px-2 py-1.5">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 text-left text-[12px]"
        aria-expanded={open}
      >
        <span
          className={`grid h-5 w-5 shrink-0 place-items-center rounded-button ${
            failed ? "bg-danger/10 text-danger" : "bg-line-soft text-ink-2"
          }`}
        >
          <Wrench size={11} strokeWidth={1.9} />
        </span>
        <span className="min-w-0 flex-1 truncate">调用工具 · {step.toolName ?? "tool"}</span>
        {running ? <Loader2 size={12} className="atoms-spin text-brand" /> : null}
        {failed ? <AlertTriangle size={12} className="text-danger" /> : null}
        <span className="text-[10.5px] tabular-nums text-ink-3">{duration(step, now)}</span>
        <ChevronDown size={12} className={`text-ink-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="mt-1.5 space-y-1 border-t border-line-soft pt-1.5 text-[11px] text-ink-2">
          {step.argsPreview ? (
            <div><span className="text-ink-3">入参</span> <code className="break-all rounded bg-sidebar px-1 py-0.5 font-mono text-[10.5px]">{step.argsPreview}</code></div>
          ) : null}
          {failed ? (
            <div className="break-all text-danger">错误：{step.error}</div>
          ) : step.resultPreview ? (
            <div className="whitespace-pre-wrap break-all">结果：{step.resultPreview}</div>
          ) : running ? (
            <div className="text-ink-3">等待工具返回…</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Ordered, animated execution timeline used both live and on persisted messages. */
export function StepTimeline({ steps, now }: { steps: Step[]; now: number }) {
  if (steps.length === 0) return null;
  const phaseSteps = PHASE_ORDER.map((phase) =>
    steps.find((step) => step.kind === "phase" && step.phase === phase),
  ).filter((step): step is Step => Boolean(step));
  const tools = steps.filter((step) => step.kind === "tool");
  const donePhases = phaseSteps.filter((step) => step.status === "done").length;
  const running = steps.some((step) => step.status === "running");
  const errored = steps.some((step) => step.status === "error");
  const ordered = [
    ...phaseSteps,
    ...tools.sort((left, right) => left.startedAt - right.startedAt),
  ].sort((left, right) => left.startedAt - right.startedAt);

  return (
    <div className="atoms-rise overflow-hidden rounded-card border border-line-soft bg-panel/90 shadow-card backdrop-blur-sm">
      <div className="flex items-center justify-between border-b border-line-soft px-3 py-2">
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-ink-2">
          <span
            className={`grid h-5 w-5 place-items-center rounded-full ${
              errored ? "bg-danger/10 text-danger" : running ? "bg-brand-soft text-brand" : "bg-ok/10 text-ok"
            }`}
          >
            {running ? (
              <Loader2 size={11} className="atoms-spin" />
            ) : errored ? (
              <AlertTriangle size={11} />
            ) : (
              <Check size={11} strokeWidth={2.2} />
            )}
          </span>
          {running ? "Agent 正在执行" : errored ? "Agent 执行遇到问题" : "Agent 执行记录"}
        </div>
        <span className="text-[10.5px] tabular-nums text-ink-3">
          {phaseSteps.length > 0
            ? `${donePhases}/${running ? PHASE_ORDER.length : phaseSteps.length} 阶段${
                tools.length > 0 ? ` · ${tools.length} 工具` : ""
              }`
            : `${steps.length} 个工具调用`}
        </span>
      </div>
      <div className="space-y-1 px-2.5 py-2">
        {ordered.map((step) =>
          step.kind === "phase" ? (
            <PhaseStep key={step.id} step={step} now={now} />
          ) : (
            <ToolStep key={step.id} step={step} now={now} />
          ),
        )}
      </div>
    </div>
  );
}

export function StreamingToolCalls({
  tools,
}: {
  tools: { id: string; name: string; argsText: string }[];
}) {
  if (tools.length === 0) return null;
  return (
    <div className="atoms-rise space-y-1.5">
      {tools.map((tool) => (
        <div
          key={tool.id}
          className="atoms-rise rounded-card border border-brand/20 bg-brand-soft/40 px-3 py-2"
        >
          <div className="flex items-center gap-2">
            <span className="grid h-5 w-5 shrink-0 place-items-center rounded-button bg-panel text-brand">
              <Wrench size={11} strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
              准备调用工具 · {tool.name}
            </span>
            <span className="flex shrink-0 items-center gap-1 text-[10.5px] text-ink-3">
              <Loader2 size={11} className="atoms-spin text-brand" />
              生成参数中…
            </span>
          </div>
          <pre className="atoms-scroll mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-all rounded bg-panel px-2 py-1 font-mono text-[10.5px] leading-relaxed text-ink-2">
            {tool.argsText ? tool.argsText.slice(-800) : "等待模型返回工具参数…"}
            <span className="atoms-caret" aria-hidden />
          </pre>
        </div>
      ))}
    </div>
  );
}

export function ReasoningPanel({ text }: { text: string }) {
  const [open, setOpen] = useState(true);
  const [following, setFollowing] = useState(true);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || !following) return;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [text, open, following]);
  const content = text.trim();
  if (!content) return null;
  return (
    <div className="atoms-rise overflow-hidden rounded-card border border-brand/15 bg-[#FAF9FF]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <span className="grid h-5 w-5 place-items-center rounded-button bg-brand-soft text-brand">
          <BrainCircuit size={11} strokeWidth={1.8} />
        </span>
        <span className="text-[11.5px] font-medium text-ink-2">思考过程</span>
        <span className="atoms-dots flex items-center gap-0.5" aria-hidden>
          <span className="h-1 w-1 rounded-full bg-brand" />
          <span className="h-1 w-1 rounded-full bg-brand" />
          <span className="h-1 w-1 rounded-full bg-brand" />
        </span>
        <span className="ml-auto text-[10.5px] tabular-nums text-ink-3">
          {content.length.toLocaleString("zh-CN")} 字
        </span>
        <ChevronDown
          size={12}
          className={`text-ink-3 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open ? (
        <div
          ref={bodyRef}
          onScroll={(event) => {
            const body = event.currentTarget;
            setFollowing(body.scrollHeight - body.scrollTop - body.clientHeight < 24);
          }}
          className="atoms-scroll max-h-44 overflow-y-auto border-t border-brand/10 px-3 py-2 text-[11.5px] leading-relaxed text-ink-2"
        >
          <p className="whitespace-pre-wrap break-words">{content}</p>
        </div>
      ) : null}
    </div>
  );
}

function ErrorCard({
  error,
  onRetry,
  onOpenModel,
}: {
  error: MessageError;
  onRetry?: (() => void) | undefined;
  onOpenModel?: (() => void) | undefined;
}) {
  const authLike = ["AUTH", "NOT_FOUND", "CORS_OR_NETWORK", "NO_MODEL", "BAD_REQUEST"].includes(error.code);
  return (
    <div className="atoms-rise rounded-card border border-danger/30 bg-gradient-to-b from-danger/[0.06] to-panel px-3.5 py-3 text-[12.5px] shadow-card">
      <div className="flex items-start gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-button bg-danger/10 text-danger">
          <AlertTriangle size={15} strokeWidth={1.9} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-danger">生成失败</span>
            <code className="rounded bg-danger/10 px-1.5 py-0.5 font-mono text-[10px] text-danger">{error.code}</code>
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink-2">{error.message}</p>
          {error.hint ? (
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-3">{error.hint}</p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap gap-2">
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 rounded-button border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-line-soft"
              >
                <RefreshCw size={12} strokeWidth={1.75} /> 再试一次
              </button>
            ) : null}
            {authLike && onOpenModel ? (
              <button
                type="button"
                onClick={onOpenModel}
                className="inline-flex items-center gap-1 rounded-button border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-line-soft"
              >
                <Settings2 size={12} strokeWidth={1.75} /> 打开模型设置
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface MessageRowCallbacks {
  onRetry?: () => void;
  onOpenModel?: () => void;
}

/** Renders one assistant-ui message row, reading the authoritative Dexie message from metadata.custom. */
function ThreadMessageRowImpl({
  message,
  now,
  callbacks,
}: {
  message: MessageState;
  now: number;
  callbacks: MessageRowCallbacks;
}) {
  const raw = (message.metadata?.custom as { message?: Message } | undefined)?.message;
  const role = raw?.role ?? (message.role === "user" ? "user" : "assistant");
  if (role === "user") {
    const text = raw?.text ?? message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const images = raw?.images ?? [];
    return (
      <div className="atoms-rise flex justify-end">
        <div
          className={`max-w-[90%] rounded-[16px] rounded-tr-[5px] border border-brand/10 bg-gradient-to-br from-brand-soft to-[#f8f5ff] px-3.5 py-2.5 text-[13px] leading-relaxed text-ink shadow-card ${
            images.length > 0 ? "min-w-[96px]" : ""
          }`}
        >
          {images.length > 0 ? (
            <div
              className={`mb-1.5 grid gap-1.5 ${
                images.length === 1 ? "grid-cols-1" : "grid-cols-2"
              }`}
            >
              {images.map((image) => (
                <img
                  key={image.id}
                  src={image.dataUrl}
                  alt="用户上传的参考图"
                  className={`w-full rounded-[10px] border border-white/70 bg-white/50 object-cover ${
                    images.length === 1 ? "max-h-48" : "h-24"
                  }`}
                />
              ))}
            </div>
          ) : null}
          {text.trim() !== "" ? <p className="whitespace-pre-wrap break-words">{text}</p> : null}
        </div>
      </div>
    );
  }

  const assistantText = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  const hasError = Boolean(raw?.error);
  const displaySteps = raw ? settlePersistedSteps(raw) : [];
  return (
    <div className="atoms-rise flex items-start gap-2.5">
      <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand to-[#9b8cff] text-[10px] font-bold text-white shadow-card">
        A
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {displaySteps.length > 0 ? <StepTimeline steps={displaySteps} now={now} /> : null}
        {!hasError && assistantText.trim() !== "" ? (
          <div className="px-0.5">
            <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
          </div>
        ) : null}
        {raw?.error ? (
          <ErrorCard error={raw.error} onRetry={callbacks.onRetry} onOpenModel={callbacks.onOpenModel} />
        ) : null}
      </div>
    </div>
  );
}

export const ThreadMessageRow = memo(
  ThreadMessageRowImpl,
  (previous, next) => {
    if (previous.now !== next.now || previous.callbacks !== next.callbacks) return false;
    if (previous.message.id !== next.message.id) return false;
    const previousRaw = (previous.message.metadata?.custom as { message?: Message } | undefined)?.message;
    const nextRaw = (next.message.metadata?.custom as { message?: Message } | undefined)?.message;
    return previousRaw === nextRaw;
  },
);

export function StreamingTurn({ text }: { text: string }) {
  const trimmed = text.trim();
  if (trimmed === "") {
    return (
      <div className="flex items-center gap-2 rounded-card border border-line-soft bg-panel px-3 py-2.5 text-[11.5px] text-ink-3">
        <span className="atoms-dots flex items-center gap-0.5" aria-hidden>
          <span className="h-1 w-1 rounded-full bg-brand" />
          <span className="h-1 w-1 rounded-full bg-brand" />
          <span className="h-1 w-1 rounded-full bg-brand" />
        </span>
        模型正在思考…
      </div>
    );
  }
  return (
    <div className="max-h-28 overflow-hidden whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-2">
      {trimmed.length > 700 ? `…${trimmed.slice(-700)}` : trimmed}
    </div>
  );
}
