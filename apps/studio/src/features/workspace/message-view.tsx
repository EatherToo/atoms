import { Check, ChevronDown, Code2, ExternalLink, Loader2, RotateCcw, Settings2, Wrench } from "lucide-react";
import { MessagePrimitive, type MessageState } from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import type { Message, MessageError, Step, StepPhase } from "../../store/types";
import { formatBytes, formatMs } from "../../lib/format";

const PHASE_LABEL: Record<StepPhase, string> = {
  understand: "理解需求",
  plan: "规划页面与数据",
  write: "编写 HTML / CSS / JS",
  verify: "校验与渲染预览",
};

const PHASE_ORDER: StepPhase[] = ["understand", "plan", "write", "verify"];

function MarkdownText() {
  return <MarkdownTextPrimitive className="atoms-markdown text-[13.5px] leading-[1.55]" />;
}

function duration(step: Step, now: number): string {
  const end = step.endedAt ?? (step.status === "running" ? now : undefined);
  if (end === undefined) return "";
  return formatMs(Math.max(0, end - step.startedAt));
}

function StepCards({ steps, now }: { steps: Step[]; now: number }) {
  const phases = PHASE_ORDER.map((phase) => steps.find((step) => step.kind === "phase" && step.phase === phase)).filter(
    (step): step is Step => Boolean(step),
  );
  const tools = steps.filter((step) => step.kind === "tool");
  const activePhase = phases.find((step) => step.status === "running");
  return (
    <div className="space-y-1.5">
      {phases.map((step) => {
        const done = step.status === "done";
        const isActive = step.status === "running";
        if (done) {
          return (
            <div key={step.id} className="flex items-center gap-1.5 px-1 text-[11.5px] text-ink-3">
              <Check size={12} strokeWidth={2} />
              <span>{PHASE_LABEL[step.phase ?? "understand"]}</span>
              <span className="ml-auto">{duration(step, now)}</span>
            </div>
          );
        }
        if (!isActive && !activePhase && step.status !== "error") return null;
        return (
          <div
            key={step.id}
            className={`rounded-button border px-2.5 py-1.5 text-[12px] ${
              step.status === "error" ? "border-danger/40 bg-danger/5" : "border-line bg-panel"
            }`}
          >
            <div className="flex items-center gap-1.5">
              {isActive ? (
                <Loader2 size={13} strokeWidth={1.75} className="atoms-spin text-brand" />
              ) : (
                <span className="text-danger">!</span>
              )}
              <span className={step.status === "error" ? "text-danger" : "text-ink"}>
                {PHASE_LABEL[step.phase ?? "understand"]}
              </span>
              <span className="ml-auto text-[11px] text-ink-3">{duration(step, now)}</span>
            </div>
            {step.error ? <p className="mt-1 pl-5 text-[11.5px] text-danger">{step.error}</p> : null}
          </div>
        );
      })}
      {tools.map((step) => (
        <details key={step.id} className="rounded-button border border-line bg-panel px-2.5 py-1.5 text-[12px]">
          <summary className="flex cursor-pointer list-none items-center gap-1.5">
            <Wrench size={13} strokeWidth={1.75} className="text-ink-2" />
            <span className="min-w-0 flex-1 truncate">调用工具 · {step.toolName ?? "tool"}</span>
            <span className="text-[11px] text-ink-3">{duration(step, now)}</span>
            <ChevronDown size={13} strokeWidth={1.75} className="text-ink-3" />
          </summary>
          <div className="mt-1.5 space-y-1 border-t border-line-soft pt-1.5 text-[11.5px] text-ink-2">
            {step.argsPreview ? <div className="break-all">入参：{step.argsPreview}</div> : null}
            {step.error ? (
              <div className="break-all text-danger">错误：{step.error}</div>
            ) : step.resultPreview ? (
              <div className="whitespace-pre-wrap break-all">结果：{step.resultPreview}</div>
            ) : step.status === "running" ? (
              <div className="text-ink-3">等待结果…</div>
            ) : null}
          </div>
        </details>
      ))}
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
  const artifactFailure = error.code.startsWith("ARTIFACT") || error.code === "VALIDATION_FAILED";
  return (
    <div className="rounded-button border border-danger/40 bg-danger/5 px-3 py-2 text-[12.5px]">
      <div className="font-medium text-danger">生成失败</div>
      <p className="mt-1 whitespace-pre-wrap text-ink-2">{error.message}</p>
      {error.hint && !artifactFailure ? <p className="mt-1 text-[11.5px] text-ink-3">{error.hint}</p> : null}
      {artifactFailure ? <p className="mt-1 text-[11.5px] text-ink-3">已自动重试 1 次 · 已保留上一版本</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded-button border border-line bg-panel px-2 py-1 text-[11.5px] hover:bg-line-soft"
          >
            <RotateCcw size={12} strokeWidth={1.75} /> 再试一次
          </button>
        ) : null}
        {authLike && onOpenModel ? (
          <button
            type="button"
            onClick={onOpenModel}
            className="inline-flex items-center gap-1 rounded-button border border-line bg-panel px-2 py-1 text-[11.5px] hover:bg-line-soft"
          >
            <Settings2 size={12} strokeWidth={1.75} /> 打开模型设置
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface MessageRowCallbacks {
  onRetry?: () => void;
  onOpenModel?: () => void;
  onViewCode?: () => void;
  onOpenPreview?: () => void;
}

/** Renders one assistant-ui message row, reading the authoritative Dexie message from metadata.custom. */
export function ThreadMessageRow({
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
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-[14px] rounded-br-[4px] bg-brand-soft px-3 py-2 text-[13px] leading-relaxed text-ink">
          <p className="whitespace-pre-wrap break-words">{text}</p>
        </div>
      </div>
    );
  }

  const assistantText = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  const hasError = Boolean(raw?.error);
  return (
    <div className="space-y-2">
      {raw?.steps && raw.steps.length > 0 ? <StepCards steps={raw.steps} now={now} /> : null}
      {!hasError && assistantText.trim() !== "" ? (
        <div className="text-[13.5px]">
          <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
        </div>
      ) : null}
      {raw?.error ? (
        <ErrorCard error={raw.error} onRetry={callbacks.onRetry} onOpenModel={callbacks.onOpenModel} />
      ) : null}
      {raw?.artifact ? (
        <div className="flex flex-wrap items-center gap-2 rounded-button border border-line bg-panel px-3 py-2 text-[12px]">
          <Code2 size={14} strokeWidth={1.75} className="text-ink-2" />
          <span className="font-medium">index.html</span>
          <span className="text-ink-3">
            {formatBytes(raw.artifact.bytes)} · v{raw.artifact.versionN}
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={callbacks.onViewCode}
              className="rounded-button px-2 py-1 text-ink-2 hover:bg-line-soft"
            >
              查看代码
            </button>
            <button
              type="button"
              onClick={callbacks.onOpenPreview}
              className="inline-flex items-center gap-1 rounded-button px-2 py-1 text-ink-2 hover:bg-line-soft"
            >
              在新窗口打开 <ExternalLink size={12} strokeWidth={1.75} />
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function StreamingTurn({ text, steps, now }: { text: string; steps: Step[]; now: number }) {
  return (
    <div className="space-y-2">
      <StepCards steps={steps} now={now} />
      {text.trim() !== "" ? (
        <div className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink-2">
          {text.slice(-1500)}
        </div>
      ) : null}
    </div>
  );
}
