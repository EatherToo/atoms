import { useNavigate } from "react-router";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, House, PanelLeftClose, PanelLeftOpen, Share2 } from "lucide-react";
import { composeExportHtml } from "@atoms/app-runtime";
import type { Project } from "../../store/types";
import { deleteProject, duplicateProject, publishButtonState, renameProject } from "../../store/projectStore";
import { exportProject } from "../../store/exportImport";
import { getDraftVersion } from "../../store/versionStore";
import { useUiStore } from "../../store/uiStore";
import { copyText, downloadText } from "../../lib/download";
import { relativeTime } from "../../lib/format";
import { publishedUrl } from "../../lib/env";
import { projectExportFileName } from "../projects/project-io";
import { VersionMenu } from "./version-menu";

function itemClass() {
  return "cursor-pointer rounded-button px-3 py-1.5 text-[12.5px] text-ink-2 outline-none data-[highlighted]:bg-line-soft";
}

export function WorkspaceTopBar({
  project,
  projectId,
  chatCollapsed,
  onToggleChat,
}: {
  project: Project;
  projectId: string;
  chatCollapsed: boolean;
  onToggleChat: () => void;
}) {
  const navigate = useNavigate();
  const running = useUiStore((state) => state.buildState === "running");

  const exportHtml = async () => {
    const draft = await getDraftVersion(projectId);
    if (!draft) {
      useUiStore.getState().pushToast({ message: "还没有可导出的版本" });
      return;
    }
    const exported = composeExportHtml(draft.html, `p-${projectId}`);
    downloadText(`${project.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "app"}.html`, exported, "text/html;charset=utf-8");
    useUiStore.getState().pushToast({ message: "已导出离线 HTML；数据只保存在本机浏览器" });
  };

  const exportJson = async () => {
    const data = await exportProject(projectId);
    downloadText(projectExportFileName(project.name), JSON.stringify(data, null, 2), "application/json;charset=utf-8");
  };

  const share = async () => {
    if (!project.publishedSlug) {
      useUiStore.getState().openModal("publish");
      return;
    }
    const ok = await copyText(publishedUrl(project.publishedSlug));
    useUiStore.getState().pushToast({ message: ok ? "已复制线上链接" : "复制失败，请手动复制" });
  };

  const state = publishButtonState(project);
  const publishLabel = state === "update" ? "Update" : state === "up-to-date" ? "已是最新" : "Publish";

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-label="回到首页"
          title="回到首页"
          onClick={() => navigate("/")}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-button px-2 text-[12px] text-ink-2 hover:bg-line-soft"
        >
          <House size={14} strokeWidth={1.75} />
          <span className="hidden sm:inline">首页</span>
        </button>
        <button
          type="button"
          aria-label={chatCollapsed ? "展开聊天栏" : "折叠聊天栏"}
          title={chatCollapsed ? "展开聊天栏" : "折叠聊天栏"}
          onClick={onToggleChat}
          className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
        >
          {chatCollapsed ? <PanelLeftOpen size={15} strokeWidth={1.75} /> : <PanelLeftClose size={15} strokeWidth={1.75} />}
        </button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              className="inline-flex max-w-[260px] items-center gap-1 rounded-button px-2 py-1 text-[13px] font-medium hover:bg-line-soft"
            >
              <span className="truncate">{project.name}</span>
              <ChevronDown size={13} strokeWidth={1.75} className="text-ink-3" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className="z-50 min-w-[170px] rounded-card border border-line bg-panel p-1 shadow-dialog"
            >
              <DropdownMenu.Item
                className={itemClass()}
                onSelect={() => {
                  const next = window.prompt("重命名项目", project.name);
                  if (next && next.trim()) void renameProject(projectId, next.trim());
                }}
              >
                重命名
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={itemClass()}
                onSelect={() => {
                  void duplicateProject(projectId).then((copy) => {
                    if (!copy) return;
                    useUiStore.getState().pushToast({ message: "已复制项目" });
                    navigate(`/p/${copy.id}`);
                  });
                }}
              >
                复制项目
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-line-soft" />
              <DropdownMenu.Item className={itemClass()} onSelect={() => void exportHtml()}>
                导出 HTML
              </DropdownMenu.Item>
              <DropdownMenu.Item className={itemClass()} onSelect={() => void exportJson()}>
                导出项目 JSON
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-line-soft" />
              <DropdownMenu.Item
                className={`${itemClass()} text-danger`}
                onSelect={() => {
                  if (!window.confirm(`删除项目「${project.name}」及其全部版本与消息？`)) return;
                  void deleteProject(projectId).then(() => {
                    navigate("/");
                    useUiStore.getState().pushToast({ message: "已删除项目" });
                  });
                }}
              >
                删除项目
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <VersionMenu projectId={projectId} project={project} />
      </div>

      <div className="flex items-center gap-2">
        <span className="hidden items-center gap-1.5 text-[11.5px] text-ink-3 sm:inline-flex">
          {running ? <span className="atoms-breathe h-1.5 w-1.5 rounded-full bg-brand" /> : null}
          {running ? "生成中…" : "已就绪"}
        </span>
        <button
          type="button"
          onClick={() => void share()}
          className="inline-flex h-8 items-center gap-1 rounded-button border border-line bg-panel px-2.5 text-[12px] text-ink-2 hover:bg-line-soft"
        >
          <Share2 size={13} strokeWidth={1.75} /> Share
        </button>
        <button
          type="button"
          disabled={state === "no-version" || state === "up-to-date"}
          title={state === "up-to-date" ? "草稿与线上版本一致" : state === "no-version" ? "生成一个版本后才能发布" : undefined}
          onClick={() => useUiStore.getState().openModal("publish")}
          className="relative inline-flex h-8 items-center gap-1.5 rounded-button bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-hover disabled:bg-ink-3"
        >
          {state === "update" ? <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden /> : null}
          {publishLabel}
          {state === "update" && project.publishedSlug ? (
            <span className="sr-only">发布 {project.publishedSlug} · {relativeTime(project.publishedAt)}</span>
          ) : null}
        </button>
      </div>
    </header>
  );
}
