import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { ArrowUp, Mic, Plus, Sparkles, Square, X } from "lucide-react";
import { listMessages, listQueued, removeQueued } from "../../store/messageStore";
import { readModelConfig } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import type { Message } from "../../store/types";
import { routeFor } from "../workspace/navigation";
import { StepTimeline, StreamingTurn, ThreadMessageRow, stripArtifactMarkup } from "./message-view";
import {
  queueProjectMessage,
  resumeQueuedRun,
  startProjectRun,
  stopProjectRun,
} from "./run-controller";
import { useRunViewStore } from "./run-store";

function isHiddenL2Prompt(text: string): boolean {
  return text.startsWith("你正在修改一个已生成的单文件网页应用中的一部分。");
}

function appendText(message: AppendMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part): part is Extract<(typeof message.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

const EMPTY_TIPS = ["描述你想生成的应用", "在 Preview 里点选可修改", "满意后一键 Publish"];

export function ChatPanel({ projectId }: { projectId: string }) {
  const liveMessages = useLiveQuery(() => listMessages(projectId), [projectId]) ?? [];
  const queued = useLiveQuery(() => listQueued(projectId), [projectId]) ?? [];
  const isRunning = useUiStore((state) => state.buildState === "running");
  const activeRun = useRunViewStore((state) => state.active[projectId]);
  const [now, setNow] = useState(() => Date.now());
  const resumedQueue = useRef(false);

  const visible = useMemo(
    () => liveMessages.filter((message) => message.queued !== true && !isHiddenL2Prompt(message.text)),
    [liveMessages],
  );

  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    if (resumedQueue.current) return;
    resumedQueue.current = true;
    void resumeQueuedRun(projectId);
  }, [projectId]);

  const convertMessage = useCallback((raw: Message): ThreadMessageLike => {
    const content = raw.role === "assistant" && raw.artifact ? stripArtifactMarkup(raw.text) : raw.text;
    return {
      id: raw.id,
      role: raw.role,
      content,
      createdAt: new Date(raw.createdAt),
      metadata: { custom: { message: raw } },
    };
  }, []);

  const handleNew = useCallback(
    async (append: AppendMessage) => {
      const text = appendText(append).trim();
      if (!text) return;
      if (useUiStore.getState().buildState === "running") {
        await queueProjectMessage(projectId, text);
        return;
      }
      const model = await readModelConfig();
      if (!model) {
        useUiStore.getState().openModal("model");
        return;
      }
      void startProjectRun({ projectId, text, mode: "build" }).then((result) => {
        if (!result.ok && result.error?.code === "BUSY") {
          useUiStore.getState().pushToast({ message: result.error.message });
        }
      });
    },
    [projectId],
  );

  const runtime = useExternalStoreRuntime<Message>({
    messages: visible,
    convertMessage,
    onNew: handleNew,
    isRunning: false,
  });

  const retryLast = () => {
    const lastUser = [...liveMessages].reverse().find((message) => message.role === "user" && !message.queued);
    if (!lastUser) return;
    void startProjectRun({ projectId, text: lastUser.text, mode: "build" });
  };

  const callbacks = {
    onRetry: retryLast,
    onOpenModel: () => useUiStore.getState().openModal("model"),
    onViewCode: () => useUiStore.getState().setRightTab("code"),
    onOpenPreview: () => {
      window.open(routeFor.preview(projectId), "_blank", "noopener");
    },
  };

  const elapsedSeconds = activeRun ? Math.max(0, Math.floor((now - activeRun.startedAt) / 1000)) : 0;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col bg-gradient-to-b from-[#FCFCFD] to-canvas">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
              <Sparkles size={13} strokeWidth={1.85} />
            </span>
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[12.5px] font-medium">构建 Agent</div>
              <div className="truncate text-[10.5px] text-ink-3">本地运行 · Key 不离开浏览器</div>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] ${
              isRunning ? "border-brand/20 bg-brand-soft text-brand" : "border-line bg-sidebar text-ink-3"
            }`}
          >
            {isRunning ? (
              <>
                <span className="atoms-pulse-dot h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
                生成中{elapsedSeconds > 0 ? ` · ${elapsedSeconds}s` : ""}
              </>
            ) : (
              "已就绪"
            )}
          </span>
        </div>

        <ThreadPrimitive.Viewport className="atoms-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5">
          {visible.length === 0 && !activeRun ? (
            <div className="flex h-full flex-col items-center justify-center px-4 py-8 text-center">
              <div className="relative mb-4 grid h-12 w-12 place-items-center rounded-2xl border border-brand/10 bg-gradient-to-br from-brand-soft to-white text-brand shadow-card">
                <Sparkles size={20} strokeWidth={1.6} />
              </div>
              <p className="text-[13px] font-medium text-ink">告诉 Atoms 你想做什么</p>
              <p className="mt-1 max-w-[250px] text-[11.5px] leading-relaxed text-ink-3">
                描述页面或修改要求，Agent 会规划、编写 HTML/CSS/JS 并自动校验。
              </p>
              <div className="mt-5 w-full max-w-[260px] space-y-1.5 text-left">
                {EMPTY_TIPS.map((tip, index) => (
                  <div
                    key={tip}
                    className="flex items-center gap-2 rounded-button border border-line-soft bg-panel px-2.5 py-1.5 text-[11.5px] text-ink-2"
                  >
                    <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-brand-soft text-[10px] font-medium text-brand">
                      {index + 1}
                    </span>
                    {tip}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <ThreadPrimitive.Messages>
            {({ message }) => <ThreadMessageRow message={message} now={now} callbacks={callbacks} />}
          </ThreadPrimitive.Messages>
          {activeRun ? (
            <div className="atoms-rise flex items-start gap-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand to-[#9b8cff] text-[10px] font-bold text-white shadow-card">
                A
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center gap-2 text-[12px] text-ink-2">
                  <span className="font-medium text-ink">Atoms</span>
                  <span className="text-ink-3">正在生成</span>
                  <span className="atoms-dots flex items-center gap-0.5" aria-hidden>
                    <span className="h-1 w-1 rounded-full bg-brand" />
                    <span className="h-1 w-1 rounded-full bg-brand" />
                    <span className="h-1 w-1 rounded-full bg-brand" />
                  </span>
                </div>
                <StepTimeline steps={activeRun.steps} now={now} />
                <StreamingTurn text={activeRun.streamText} />
              </div>
            </div>
          ) : null}
        </ThreadPrimitive.Viewport>

        <div className="border-t border-line bg-[#FCFCFD] px-3 pb-3 pt-2.5">
          {queued.length > 0 ? (
            <div className="atoms-rise mb-2 rounded-card border border-brand/20 bg-brand-soft/50 p-1.5">
              <div className="flex items-center justify-between px-1.5 pb-1 text-[10.5px] font-medium text-brand">
                <span>排队中</span>
                <span className="tabular-nums">{queued.length}/3</span>
              </div>
              <ul className="space-y-1">
                {queued.map((message) => (
                  <li
                    key={message.id}
                    className="flex items-center gap-2 rounded-button border border-line-soft bg-panel px-2 py-1 text-[11.5px] text-ink-2"
                  >
                    <span className="min-w-0 flex-1 truncate">{message.text.slice(0, 48)}</span>
                    <button
                      type="button"
                      aria-label="移除排队消息"
                      onClick={() => void removeQueued(message.id)}
                      className="grid h-5 w-5 place-items-center rounded text-ink-3 hover:bg-line-soft"
                    >
                      <X size={12} strokeWidth={1.75} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <ComposerPrimitive.Root
            className="rounded-[16px] border border-line bg-panel shadow-composer transition-shadow focus-within:border-brand/45 focus-within:shadow-[0_0_0_3px_rgba(108,92,231,0.08)]"
            onKeyDownCapture={(event) => {
              const native = event.nativeEvent;
              if (native.isComposing || native.keyCode === 229) {
                event.stopPropagation();
              }
            }}
          >
            <ComposerPrimitive.Input
              rows={2}
              submitMode="enter"
              placeholder="输入修改要求，Return 排队发送"
              aria-label="输入修改要求"
              className="atoms-composer-input max-h-40 min-h-[44px] w-full resize-none border-0 bg-transparent px-3.5 pt-2.5 text-[13px] leading-relaxed outline-none placeholder:text-ink-3 focus:outline-none"
            />
            <div className="flex items-center justify-between px-2 pb-2 pt-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled
                  title="参考图暂未开放"
                  aria-label="添加参考图"
                  className="grid h-7 w-7 place-items-center rounded-full text-ink-3 hover:bg-line-soft disabled:opacity-60"
                >
                  <Plus size={15} strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  disabled
                  title="语音输入暂未开放"
                  aria-label="语音输入"
                  className="grid h-7 w-7 place-items-center rounded-full text-ink-3 hover:bg-line-soft disabled:opacity-60"
                >
                  <Mic size={15} strokeWidth={1.75} />
                </button>
                <span className="ml-1 hidden text-[10.5px] text-ink-3 sm:inline">Enter 发送 · Shift+Enter 换行</span>
              </div>
              {isRunning ? (
                <button
                  type="button"
                  aria-label="停止生成"
                  title="停止生成"
                  onClick={() => stopProjectRun(projectId)}
                  className="grid h-8 w-8 place-items-center rounded-full bg-[#111114] text-white"
                >
                  <Square size={12} fill="currentColor" strokeWidth={0} />
                </button>
              ) : (
                <ComposerPrimitive.Send
                  aria-label="发送"
                  className="grid h-8 w-8 place-items-center rounded-full bg-[#111114] text-white disabled:bg-[#D4D4D8]"
                >
                  <ArrowUp size={16} strokeWidth={2} />
                </ComposerPrimitive.Send>
              )}
            </div>
          </ComposerPrimitive.Root>
        </div>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
