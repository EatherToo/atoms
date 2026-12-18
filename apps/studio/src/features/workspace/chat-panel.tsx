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
import { ArrowUp, Loader2, Mic, Plus, Sparkles, Square, X } from "lucide-react";
import {
  IMAGE_ACCEPT,
  appendImageBatch,
  imageFilesFromClipboard,
  readImageFile,
} from "../../lib/image-input";
import { listMessages, listQueued, removeQueued } from "../../store/messageStore";
import { readModelConfig } from "../../store/settingsStore";
import { getProject } from "../../store/projectStore";
import { useUiStore } from "../../store/uiStore";
import type { Message, MessageImage } from "../../store/types";
import {
  ReasoningPanel,
  StepTimeline,
  StreamingTurn,
  StreamingToolCalls,
  ThreadMessageRow,
} from "./message-view";
import {
  queueProjectMessage,
  resumeQueuedRun,
  startProjectRun,
  stopProjectRun,
} from "./run-controller";
import { useRunViewStore } from "./run-store";

function appendText(message: AppendMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part): part is Extract<(typeof message.content)[number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

const EMPTY_TIPS = ["描述你想生成的应用", "在 Preview 里检查效果", "满意后一键 Publish"];
const INITIAL_MESSAGE_WINDOW = 40;
const MESSAGE_WINDOW_STEP = 40;

function RunStatusBadge({ projectId, isRunning }: { projectId: string; isRunning: boolean }) {
  const startedAt = useRunViewStore((state) => state.active[projectId]?.startedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  const elapsedSeconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  return (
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
  );
}

function ActiveRunBlock({ projectId }: { projectId: string }) {
  const activeRun = useRunViewStore((state) => state.active[projectId]);
  const startedAt = activeRun?.startedAt;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (!activeRun) return null;
  return (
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
        <StreamingToolCalls tools={activeRun.streamingTools} />
        <ReasoningPanel text={activeRun.reasoningText} />
        {activeRun.streamText.trim() !== "" ||
        (activeRun.reasoningText.trim() === "" && activeRun.streamingTools.length === 0) ? (
          <StreamingTurn text={activeRun.streamText} />
        ) : null}
      </div>
    </div>
  );
}

export function ChatPanel({ projectId }: { projectId: string }) {
  const pending = useLiveQuery(async () => (await getProject(projectId))?.clarification, [projectId]);
  const liveMessages = useLiveQuery(() => listMessages(projectId), [projectId]) ?? [];
  const queued = useLiveQuery(() => listQueued(projectId), [projectId]) ?? [];
  const isRunning = useUiStore((state) => state.buildState === "running");
  const resumedQueue = useRef(false);
  const [messageWindowSize, setMessageWindowSize] = useState(INITIAL_MESSAGE_WINDOW);
  const [pendingImages, setPendingImages] = useState<MessageImage[]>([]);
  const [readingImages, setReadingImages] = useState(false);
  const pendingImagesRef = useRef<MessageImage[]>([]);
  pendingImagesRef.current = pendingImages;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const visible = useMemo(
    () => liveMessages.filter((message) => message.queued !== true),
    [liveMessages],
  );
  const windowedVisible = useMemo(
    () => visible.slice(-messageWindowSize),
    [visible, messageWindowSize],
  );
  const hiddenMessageCount = visible.length - windowedVisible.length;
  const liveMessagesRef = useRef(liveMessages);
  liveMessagesRef.current = liveMessages;

  useEffect(() => {
    setMessageWindowSize(INITIAL_MESSAGE_WINDOW);
  }, [projectId]);

  useEffect(() => {
    if (resumedQueue.current) return;
    resumedQueue.current = true;
    void resumeQueuedRun(projectId);
  }, [projectId]);

  const clearPendingImages = useCallback(() => {
    pendingImagesRef.current = [];
    setPendingImages([]);
  }, []);

  const addImages = useCallback(async (files: File[]) => {
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setReadingImages(true);
    try {
      const loaded: MessageImage[] = [];
      for (const file of imageFiles) {
        try {
          loaded.push(await readImageFile(file));
        } catch (error) {
          useUiStore.getState().pushToast({
            message: error instanceof Error ? error.message : "读取图片失败",
          });
        }
      }
      if (loaded.length === 0) return;
      const result = appendImageBatch(pendingImagesRef.current, loaded);
      if (result.error) useUiStore.getState().pushToast({ message: result.error });
      pendingImagesRef.current = result.images;
      setPendingImages(result.images);
    } finally {
      setReadingImages(false);
    }
  }, []);

  const removePendingImage = useCallback((id: string) => {
    const next = pendingImagesRef.current.filter((image) => image.id !== id);
    pendingImagesRef.current = next;
    setPendingImages(next);
  }, []);

  const submitMessage = useCallback(
    async (rawText: string): Promise<boolean> => {
      const text = rawText.trim();
      const images = pendingImagesRef.current;
      if (!text && images.length === 0) return false;
      if (useUiStore.getState().buildState === "running") {
        const queued = await queueProjectMessage(projectId, text, images);
        if (queued) clearPendingImages();
        return queued;
      }
      const model = await readModelConfig();
      if (!model) {
        useUiStore.getState().openModal("model");
        return false;
      }
      clearPendingImages();
      void startProjectRun({
        projectId,
        text,
        ...(images.length > 0 ? { images } : {}),
      }).then((result) => {
        if (!result.ok && result.error?.code === "BUSY") {
          useUiStore.getState().pushToast({ message: result.error.message });
        }
      });
      return true;
    },
    [projectId, clearPendingImages],
  );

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
      await submitMessage(appendText(append));
    },
    [submitMessage],
  );

  const runtime = useExternalStoreRuntime<Message>({
    messages: windowedVisible,
    convertMessage,
    onNew: handleNew,
    isRunning: false,
  });

  const sendWithImages = async () => {
    const composer = runtime.thread.composer;
    const text = composer.getState().text;
    const clearText = pendingImagesRef.current.length > 0;
    const sent = await submitMessage(text);
    if (sent && clearText) composer.setText("");
  };

  const retryLast = useCallback(() => {
    const lastUser = [...liveMessagesRef.current]
      .reverse()
      .find((message) => message.role === "user" && !message.queued);
    if (!lastUser) return;
    void startProjectRun({
      projectId,
      text: lastUser.text,
      ...(lastUser.images && lastUser.images.length > 0 ? { images: lastUser.images } : {}),
    });
  }, [projectId]);

  const callbacks = useMemo(
    () => ({
      onRetry: retryLast,
      onOpenModel: () => useUiStore.getState().openModal("model"),
    }),
    [retryLast],
  );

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
          <RunStatusBadge projectId={projectId} isRunning={isRunning} />
        </div>

        <ThreadPrimitive.Viewport className="atoms-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5">
          {visible.length === 0 && !isRunning ? (
            <div className="flex h-full flex-col items-center justify-center px-4 py-8 text-center">
              <div className="relative mb-4 grid h-12 w-12 place-items-center rounded-2xl border border-brand/10 bg-gradient-to-br from-brand-soft to-white text-brand shadow-card">
                <Sparkles size={20} strokeWidth={1.6} />
              </div>
              <p className="text-[13px] font-medium text-ink">告诉 Atoms 你想做什么</p>
              <p className="mt-1 max-w-[250px] text-[11.5px] leading-relaxed text-ink-3">
                描述使用场景，Agent 会按需生成 React 应用和后端接口。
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
          {hiddenMessageCount > 0 ? (
            <button
              type="button"
              onClick={() => setMessageWindowSize((size) => size + MESSAGE_WINDOW_STEP)}
              className="mx-auto block rounded-full border border-line bg-panel px-3 py-1 text-[11px] text-ink-2 hover:bg-line-soft"
            >
              显示更早的 {Math.min(MESSAGE_WINDOW_STEP, hiddenMessageCount)} 条消息 · 共 {visible.length} 条
            </button>
          ) : null}
          <ThreadPrimitive.Messages>
            {({ message }) => <ThreadMessageRow message={message} now={0} callbacks={callbacks} />}
          </ThreadPrimitive.Messages>
          <ActiveRunBlock projectId={projectId} />
          {!isRunning && pending && (
            <div className="space-y-2 rounded-panel border border-line bg-panel p-3 text-xs">
              {pending.questions.map(({id,question,options}) => (
                <fieldset key={id} className="flex flex-wrap gap-2">
                  <legend className="mb-2 text-ink">{question}</legend>
                  {options.map(({label}) => (
                    <button key={label} type="button" className="rounded-button bg-brand-soft px-3 py-2 text-brand"
                      onClick={() => {
                        const composer = runtime.thread.composer;
                        const current = composer.getState().text.trim();
                        composer.setText([current, `${question} ${label}`].filter(Boolean).join("\n"));
                      }}>{label}</button>
                  ))}
                </fieldset>
              ))}
              <p className="text-ink-3">选择合适的回答或直接在下方补充，发送后继续生成。</p>
            </div>
          )}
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
                    {message.images && message.images.length > 0 ? (
                      <img
                        src={message.images[0]!.dataUrl}
                        alt=""
                        className="h-6 w-6 shrink-0 rounded object-cover"
                      />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">
                      {message.text.trim() || `图片 ×${message.images?.length ?? 0}`}
                    </span>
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
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              const files = Array.from(event.dataTransfer.files);
              if (files.some((file) => file.type.startsWith("image/"))) {
                event.preventDefault();
                void addImages(files);
              }
            }}
          >
            {pendingImages.length > 0 || readingImages ? (
              <div className="flex flex-wrap items-center gap-2 px-3 pt-2.5">
                {pendingImages.map((image, index) => (
                  <div
                    key={image.id}
                    className="atoms-rise group relative h-16 w-16 overflow-hidden rounded-input border border-line bg-sidebar"
                  >
                    <img
                      src={image.dataUrl}
                      alt={`待发送图片 ${index + 1}`}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`移除图片 ${index + 1}`}
                      onClick={() => removePendingImage(image.id)}
                      className="absolute right-1 top-1 grid h-4 w-4 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
                    >
                      <X size={10} strokeWidth={1.75} />
                    </button>
                  </div>
                ))}
                {readingImages ? (
                  <div className="grid h-16 w-16 place-items-center rounded-input border border-dashed border-line text-ink-3">
                    <Loader2 size={14} className="atoms-spin" />
                  </div>
                ) : null}
              </div>
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              accept={IMAGE_ACCEPT}
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void addImages(files);
              }}
            />
            <ComposerPrimitive.Input
              rows={2}
              submitMode="enter"
              placeholder="输入修改要求，Return 排队发送"
              aria-label="输入修改要求"
              onPaste={(event) => {
                const files = imageFilesFromClipboard(event.clipboardData);
                if (files.length > 0) {
                  event.preventDefault();
                  void addImages(files);
                }
              }}
              className="atoms-composer-input max-h-40 min-h-[44px] w-full resize-none border-0 bg-transparent px-3.5 pt-2.5 text-[13px] leading-relaxed outline-none placeholder:text-ink-3 focus:outline-none"
            />
            <div className="flex items-center justify-between px-2 pb-2 pt-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={readingImages}
                  title="添加图片（也支持直接粘贴）"
                  aria-label="添加图片"
                  onClick={() => fileInputRef.current?.click()}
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
                <span className="ml-1 hidden text-[10.5px] text-ink-3 sm:inline">Enter 发送 · Shift+Enter 换行 · 可粘贴图片</span>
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
              ) : pendingImages.length > 0 ? (
                <button
                  type="button"
                  aria-label="发送"
                  title="发送"
                  onClick={() => void sendWithImages()}
                  className="grid h-8 w-8 place-items-center rounded-full bg-[#111114] text-white"
                >
                  <ArrowUp size={16} strokeWidth={2} />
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
