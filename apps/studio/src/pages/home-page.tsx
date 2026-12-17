import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowUp, ChevronDown, Loader2, Plus, X } from "lucide-react";
import { relativeTime, UNTITLED_PROJECT_NAME } from "../lib/format";
import {
  IMAGE_ACCEPT,
  appendImageBatch,
  imageFilesFromClipboard,
  readImageFile,
} from "../lib/image-input";
import { listProjects, createProject } from "../store/projectStore";
import { readModelConfig, readUiSettings, updateUiSettings } from "../store/settingsStore";
import { useUiStore } from "../store/uiStore";
import { setPendingPrompt } from "../features/workspace/run-controller";
import type { MessageImage, Project } from "../store/types";

const ACCENTS = ["#6C5CE7", "#0EA5E9", "#F97316", "#10B981", "#EC4899", "#8B5CF6"];

const CHIPS = [
  { label: "预约表单", prompt: "做一个周末市集摊位预约页，能填姓名、手机号和摊位类型，并显示剩余名额" },
  { label: "活动落地页", prompt: "做一个 AI 读书会的活动落地页，含活动介绍、日程和报名入口" },
  { label: "小工具", prompt: "做一个轻量记账本，能按分类统计、排序和删除记录" },
];

function accentFor(text: string): string {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ACCENTS[hash % ACCENTS.length]!;
}

function RecentCard({ project }: { project: Project }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(`/p/${project.id}`)}
      className="group overflow-hidden rounded-card border border-line bg-panel text-left shadow-card transition hover:-translate-y-0.5 hover:shadow-dialog"
    >
      <div
        className="flex h-[74px] items-end p-3"
        style={{ background: `linear-gradient(135deg, ${project.accent}1f, ${project.accent}55)` }}
      >
        <span className="line-clamp-2 text-[13px] font-semibold text-ink">{project.name}</span>
      </div>
      <div className="flex items-center justify-between px-3 py-2 text-[11.5px] text-ink-3">
        <span>{project.publishedSlug ? "已上线" : "草稿"}</span>
        <span>{relativeTime(project.updatedAt)}</span>
      </div>
    </button>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const model = useLiveQuery(() => readModelConfig(), []);
  const projects = useLiveQuery(() => listProjects(), []) ?? [];
  const ui = useLiveQuery(() => readUiSettings(), []);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"build" | "plan">("build");
  const [submitting, setSubmitting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pendingImages, setPendingImages] = useState<MessageImage[]>([]);
  const [readingImages, setReadingImages] = useState(false);
  const composing = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const addImages = async (files: File[]) => {
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    setReadingImages(true);
    try {
      const loaded: MessageImage[] = [];
      for (const file of imageFiles) {
        try {
          loaded.push(await readImageFile(file));
        } catch (error) {
          useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "读取图片失败" });
        }
      }
      if (loaded.length === 0) return;
      setPendingImages((current) => {
        const result = appendImageBatch(current, loaded);
        if (result.error) useUiStore.getState().pushToast({ message: result.error });
        return result.images;
      });
    } finally {
      setReadingImages(false);
    }
  };

  const removeImage = (id: string) => {
    setPendingImages((current) => current.filter((image) => image.id !== id));
  };

  const submit = async () => {
    const prompt = text.trim();
    if ((!prompt && pendingImages.length === 0) || submitting) return;
    if (!model) {
      useUiStore.getState().openModal("model");
      return;
    }
    setSubmitting(true);
    try {
      const project = await createProject({ name: UNTITLED_PROJECT_NAME, accent: accentFor(prompt) });
      setPendingPrompt(project.id, prompt, mode, pendingImages);
      navigate(`/p/${project.id}`);
    } catch (error) {
      useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "创建项目失败" });
      setSubmitting(false);
    }
  };

  const showConnect = ui ? !ui.connectorsDismissed && !dismissed : !dismissed;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[860px] flex-col justify-center px-6 py-10">
      <div className="mb-4">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-2">
          <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden />
          本地模式 · Key 不离开浏览器
        </span>
      </div>
      <h1 className="mb-1 text-[36px] font-semibold leading-tight tracking-[-0.02em]">想法进来，应用出去。</h1>
      <p className="mb-6 text-[14px] text-ink-2">用一句话生成可交互的页面，点哪改哪，一键发布。</p>

      <div
        className="rounded-[20px] border border-line bg-panel p-3 shadow-composer transition focus-within:border-brand/60 focus-within:shadow-[0_0_0_2px_var(--color-brand-soft)]"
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
          <div className="mb-2 flex flex-wrap items-center gap-2 px-1">
            {pendingImages.map((image, index) => (
              <div
                key={image.id}
                className="atoms-rise relative h-16 w-16 overflow-hidden rounded-input border border-line bg-sidebar"
              >
                <img src={image.dataUrl} alt={`待发送图片 ${index + 1}`} className="h-full w-full object-cover" />
                <button
                  type="button"
                  aria-label={`移除图片 ${index + 1}`}
                  onClick={() => removeImage(image.id)}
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
        <textarea
          ref={area}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onPaste={(event) => {
            const files = imageFilesFromClipboard(event.clipboardData);
            if (files.length > 0) {
              event.preventDefault();
              void addImages(files);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          rows={3}
          placeholder="描述你想生成的应用，例如：一个周末市集摊位预约页，能填姓名和摊位类型…"
          aria-label="描述你想生成的应用"
          className="atoms-composer-input max-h-[220px] min-h-[72px] w-full resize-none border-0 bg-transparent px-1 py-1 text-[14px] leading-relaxed outline-none placeholder:text-ink-3 focus:outline-none"
        />
        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            disabled={readingImages}
            title="添加图片（也支持直接粘贴）"
            aria-label="添加图片"
            onClick={() => fileInputRef.current?.click()}
            className="grid h-8 w-8 place-items-center rounded-full text-ink-3 hover:bg-line-soft disabled:opacity-60"
          >
            <Plus size={16} strokeWidth={1.75} />
          </button>
          <div className="flex items-center gap-2">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-button px-2 text-[12.5px] text-ink-2 hover:bg-line-soft"
                >
                  {mode === "build" ? "标准构建" : "仅规划"}
                  <ChevronDown size={13} strokeWidth={1.75} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 min-w-[130px] rounded-card border border-line bg-panel p-1 shadow-dialog"
                >
                  {(
                    [
                      ["build", "标准构建"],
                      ["plan", "仅规划"],
                    ] as const
                  ).map(([value, label]) => (
                    <DropdownMenu.Item
                      key={value}
                      onSelect={() => setMode(value)}
                      className="cursor-pointer rounded-button px-3 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-line-soft"
                    >
                      {label}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={(!text.trim() && pendingImages.length === 0) || submitting}
              aria-label="发送"
              className="grid h-8 w-8 place-items-center rounded-full bg-[#111114] text-white disabled:bg-[#D4D4D8]"
            >
              <ArrowUp size={16} strokeWidth={2} />
            </button>
          </div>
        </div>
      </div>

      {showConnect && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-card border border-line bg-panel px-3 py-2 text-[12px]">
          <button
            type="button"
            onClick={() => useUiStore.getState().openModal("connectors")}
            className="min-w-0 flex-1 text-left text-ink-2"
          >
            {model ? `已连接 ${model.model}` : "连接模型服务（填写 API URL 与 Key）"}
          </button>
          <button
            type="button"
            aria-label="展开连接器"
            onClick={() => useUiStore.getState().openModal("connectors")}
            className="grid h-6 w-6 place-items-center rounded text-ink-3 hover:bg-line-soft"
          >
            <Plus size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="关闭连接提示"
            onClick={() => {
              setDismissed(true);
              void updateUiSettings({ connectorsDismissed: true });
            }}
            className="grid h-6 w-6 place-items-center rounded text-ink-3 hover:bg-line-soft"
          >
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        {CHIPS.map((chip) => (
          <button
            key={chip.label}
            type="button"
            onClick={() => setText(chip.prompt)}
            className="rounded-full border border-line bg-panel px-3 py-1 text-[12px] text-ink-2 hover:border-brand/40 hover:text-brand"
          >
            {chip.label}
          </button>
        ))}
      </div>

      {projects.length > 0 && (
        <div className="mt-8">
          <div className="mb-2 text-[11.5px] uppercase tracking-wide text-ink-3">最近项目</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {projects.slice(0, 3).map((project) => (
              <RecentCard key={project.id} project={project} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
