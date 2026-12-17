import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { MoreHorizontal, Settings } from "lucide-react";
import { readUsage } from "../store/usageStore";
import { useUiStore } from "../store/uiStore";
import { countLocalData, clearLocalData, type LocalDataSummary } from "../store/resetStore";
import { importProjectFromFile } from "../features/projects/project-io";
import { pickFile } from "../lib/download";

const TITLES: Record<string, string> = {
  "/": "Home",
  "/projects": "Projects",
  "/templates": "Templates",
  "/discover": "Discover",
};

function itemClass() {
  return "cursor-pointer rounded-button px-3 py-1.5 text-[12.5px] text-ink-2 outline-none data-[highlighted]:bg-line-soft";
}

export function TopBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const llm = useLiveQuery(() => readUsage("llm"), []);
  const tool = useLiveQuery(() => readUsage("tool"), []);
  const [aboutOpen, setAboutOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const calls = llm?.calls ?? 0;

  const onImport = async () => {
    const file = await pickFile(".json,application/json");
    if (!file) return;
    try {
      const project = await importProjectFromFile(file);
      if (project) navigate(`/p/${project.id}`);
    } catch (error) {
      useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "导入失败" });
    }
  };

  const onClear = async () => {
    const summary: LocalDataSummary = await countLocalData();
    if (!window.confirm(`将清空本地 ${summary.projects} 个项目与全部版本/消息。线上数据不受影响，但会失去控制权。确定继续？`)) return;
    await clearLocalData();
    navigate("/");
    useUiStore.getState().pushToast({ message: "已清空本地数据" });
  };

  const title = TITLES[location.pathname] ?? "工作区";

  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-canvas px-4">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-[15px] font-semibold tracking-tight">
          <span aria-hidden>◐</span> Atoms
        </span>
        <span className="hidden text-ink-3 sm:inline">/</span>
        <span className="hidden truncate text-[12.5px] text-ink-2 sm:inline">{title}</span>
      </div>
      <div className="flex items-center gap-2">
        <span
          title="Key 不离开浏览器"
          className="hidden items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-2 sm:inline-flex"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden />
          本地模式
        </span>
        <button
          type="button"
          onClick={() => useUiStore.getState().openModal("usage")}
          title="查看今日用量"
          className="rounded-full border border-line bg-panel px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-line-soft"
        >
          今日 {calls} 次{(tool?.toolCalls ?? 0) > 0 ? ` · 工具 ${tool?.toolCalls}` : ""}
        </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label="设置"
              className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
            >
              <Settings size={16} strokeWidth={1.75} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-50 min-w-[160px] rounded-card border border-line bg-panel p-1 shadow-dialog"
            >
              <DropdownMenu.Item className={itemClass()} onSelect={() => useUiStore.getState().openModal("model")}>
                模型配置
              </DropdownMenu.Item>
              <DropdownMenu.Item className={itemClass()} onSelect={() => void onImport()}>
                导入项目
              </DropdownMenu.Item>
              <DropdownMenu.Item className={itemClass()} onSelect={() => void onClear()}>
                清空本地数据
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-line-soft" />
              <DropdownMenu.Item className={itemClass()} onSelect={() => setAboutOpen(true)}>
                关于 Atoms
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <Dialog.Root open={aboutOpen} onOpenChange={setAboutOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[420px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-dialog bg-panel p-5 shadow-dialog">
            <Dialog.Title className="mb-2 text-[15px] font-semibold">关于 Atoms</Dialog.Title>
            <p className="text-[12.5px] leading-relaxed text-ink-2">
              Atoms 是浏览器内的 AI 应用生成工作台：一句话生成单文件网页应用，在 Preview 里点选即改，一键发布并自动获得托管数据后端。
            </p>
            <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
              API Key 只保存在本机 IndexedDB；发布页与数据 API 是公开可读写的，请勿存放敏感数据。
            </p>
            <Dialog.Close asChild>
              <button type="button" className="mt-4 rounded-button bg-ink px-3 py-1.5 text-[12px] text-white">
                知道了
              </button>
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </header>
  );
}
