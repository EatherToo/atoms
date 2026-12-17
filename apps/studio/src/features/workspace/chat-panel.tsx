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
import { ArrowUp, Mic, Plus, Square, X } from "lucide-react";
import { listMessages, listQueued, removeQueued } from "../../store/messageStore";
import { readModelConfig } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import type { Message } from "../../store/types";
import { routeFor } from "../workspace/navigation";
import { StreamingTurn, ThreadMessageRow } from "./message-view";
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
    return {
      id: raw.id,
      role: raw.role,
      content: raw.text,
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

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col bg-canvas">
        <ThreadPrimitive.Viewport className="atoms-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {visible.length === 0 && !activeRun ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center text-[12.5px] leading-relaxed text-ink-3">
              <p className="mb-1 text-[13px] text-ink-2">描述你想修改或生成的内容</p>
              <p>例如：把预约表单的按钮改成紫色，并增加一个备注输入框。</p>
            </div>
          ) : null}
          <ThreadPrimitive.Messages>
            {({ message }) => <ThreadMessageRow message={message} now={now} callbacks={callbacks} />}
          </ThreadPrimitive.Messages>
          {activeRun ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[12px] text-ink-2">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-brand text-[10px] font-bold text-white">
                  A
                </span>
                正在生成<span className="atoms-breathe">…</span>
              </div>
              <StreamingTurn text={activeRun.streamText} steps={activeRun.steps} now={now} />
            </div>
          ) : null}
        </ThreadPrimitive.Viewport>

        <div className="border-t border-line bg-canvas px-3 pb-3 pt-2">
          {queued.length > 0 ? (
            <ul className="mb-2 space-y-1">
              {queued.map((message) => (
                <li
                  key={message.id}
                  className="flex items-center gap-2 rounded-button border border-line bg-panel px-2 py-1 text-[11.5px] text-ink-2"
                >
                  <span className="min-w-0 flex-1 truncate">排队中：{message.text.slice(0, 40)}</span>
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
          ) : null}
          <ComposerPrimitive.Root
            className="rounded-[14px] border border-line bg-panel shadow-composer focus-within:border-brand/50"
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
              className="max-h-40 min-h-[44px] w-full resize-none border-0 bg-transparent px-3 pt-2.5 text-[13px] leading-relaxed outline-none placeholder:text-ink-3 focus:outline-none"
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
