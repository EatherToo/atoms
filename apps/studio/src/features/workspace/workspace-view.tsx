import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Code2, Download, ExternalLink, Eye, MoreHorizontal, Trash2 } from "lucide-react";
import type { Project } from "../../store/types";
import { getDraftVersion } from "../../store/versionStore";
import { deleteProject } from "../../store/projectStore";
import { exportProject } from "../../store/exportImport";
import { readUiSettings, updateUiSettings } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { UNTITLED_PROJECT_NAME } from "../../lib/format";
import { autoNameProject } from "../../agent/title";
import { copyText, downloadText } from "../../lib/download";
import { composeExportHtml } from "@atoms/app-runtime";
import { projectExportFileName } from "../projects/project-io";
import { CodeView } from "../code/code-view";
import { PreviewView } from "../preview/preview-view";
import { ChatPanel } from "./chat-panel";
import { startProjectRun, takePendingPrompt } from "./run-controller";
import { useRunViewStore } from "./run-store";
import { WorkspaceTopBar } from "./workspace-top-bar";
import { routeFor } from "./navigation";
import { useDesignStore } from "../design/use-design-session";
import { flushAndUndo } from "../design/l1-committer";

function itemClass() {
  return "flex cursor-pointer items-center gap-2 rounded-button px-3 py-1.5 text-[12.5px] text-ink-2 outline-none data-[highlighted]:bg-line-soft";
}

export function WorkspaceView({ project }: { project: Project }) {
  const projectId = project.id;
  const navigate = useNavigate();
  const rightTab = useUiStore((state) => state.rightTab);
  const version = useLiveQuery(() => getDraftVersion(projectId), [projectId]);
  const uiSettings = useLiveQuery(() => readUiSettings(), []);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [chatWidth, setChatWidth] = useState(360);
  const activeRun = useRunViewStore((state) => state.active[projectId]);

  useEffect(() => {
    if (uiSettings?.chatWidth) setChatWidth(uiSettings.chatWidth);
  }, [uiSettings?.chatWidth]);

  useEffect(() => {
    useUiStore.getState().setCurrentProject(projectId);
    const pending = takePendingPrompt(projectId);
    if (pending) {
      void startProjectRun({
        projectId,
        text: pending.text,
        mode: pending.mode,
        ...(pending.images && pending.images.length > 0 ? { images: pending.images } : {}),
      });
    }
    if (project.name !== UNTITLED_PROJECT_NAME) void autoNameProject(projectId);
    return () => {
      useDesignStore.getState().reset();
      useUiStore.getState().setCurrentProject(null);
    };
  }, [projectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase();
        if (key === "z" && !event.shiftKey) {
          event.preventDefault();
          void flushAndUndo(projectId);
        } else if (key === "s") {
          event.preventDefault();
        }
        return;
      }
      if (useUiStore.getState().activeModal !== null) return;
      if (event.key === "Escape") {
        const design = useDesignStore.getState();
        if (design.selected) {
          event.preventDefault();
          design.clearSelection();
        } else if (design.on) {
          event.preventDefault();
          design.setOn(false);
        }
        return;
      }
      if ((event.key === "e" || event.key === "E") && !editing && useUiStore.getState().rightTab === "preview") {
        event.preventDefault();
        const design = useDesignStore.getState();
        design.setOn(!design.on);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [projectId]);

  useEffect(() => {
    if (rightTab !== "preview") useDesignStore.getState().setOn(false);
  }, [rightTab]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = chatWidth;
    const move = (moveEvent: PointerEvent) => {
      setChatWidth(Math.max(320, Math.min(480, startWidth + moveEvent.clientX - startX)));
    };
    const up = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const width = Math.max(320, Math.min(480, startWidth + upEvent.clientX - startX));
      setChatWidth(width);
      void updateUiSettings({ chatWidth: width });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const copyHtml = async () => {
    if (!version) return;
    const ok = await copyText(version.html);
    useUiStore.getState().pushToast({ message: ok ? "已复制当前 HTML" : "复制失败" });
  };

  const downloadHtml = () => {
    if (!version) {
      useUiStore.getState().pushToast({ message: "还没有可导出的版本" });
      return;
    }
    const exported = composeExportHtml(version.html, `p-${projectId}`);
    downloadText(`${project.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "app"}.html`, exported, "text/html;charset=utf-8");
  };

  const exportJson = async () => {
    const data = await exportProject(projectId);
    downloadText(projectExportFileName(project.name), JSON.stringify(data, null, 2), "application/json;charset=utf-8");
  };

  const remove = () => {
    if (!window.confirm(`删除项目「${project.name}」及其全部版本与消息？`)) return;
    void deleteProject(projectId).then(() => {
      navigate("/");
      useUiStore.getState().pushToast({ message: "已删除项目" });
    });
  };

  return (
    <div className="flex h-screen min-h-0 flex-col bg-canvas">
      <WorkspaceTopBar
        project={project}
        projectId={projectId}
        chatCollapsed={chatCollapsed}
        onToggleChat={() => setChatCollapsed((value) => !value)}
      />
      <div className="flex min-h-0 flex-1">
        {!chatCollapsed ? (
          <>
            <section
              aria-label="聊天与构建"
              className="flex min-h-0 shrink-0 flex-col border-r border-line bg-canvas"
              style={{ width: chatWidth }}
            >
              <ChatPanel projectId={projectId} />
            </section>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="调整聊天栏宽度"
              onPointerDown={startResize}
              className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-brand/20"
            />
          </>
        ) : null}

        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
            <div className="flex items-center gap-1 rounded-full border border-line p-0.5">
              <button
                type="button"
                aria-pressed={rightTab === "preview"}
                onClick={() => useUiStore.getState().setRightTab("preview")}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] ${
                  rightTab === "preview" ? "bg-panel font-medium text-ink shadow-card ring-1 ring-line" : "text-ink-2"
                }`}
              >
                <Eye size={13} strokeWidth={1.75} /> Preview
              </button>
              <button
                type="button"
                aria-pressed={rightTab === "code"}
                onClick={() => useUiStore.getState().setRightTab("code")}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] ${
                  rightTab === "code" ? "bg-panel font-medium text-ink shadow-card ring-1 ring-line" : "text-ink-2"
                }`}
              >
                <Code2 size={13} strokeWidth={1.75} /> Code
              </button>
            </div>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="更多操作"
                  className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
                >
                  <MoreHorizontal size={16} strokeWidth={1.75} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 min-w-[170px] rounded-card border border-line bg-panel p-1 shadow-dialog"
                >
                  <DropdownMenu.Item
                    className={itemClass()}
                    onSelect={() => window.open(routeFor.preview(projectId), "_blank", "noopener")}
                  >
                    <ExternalLink size={13} strokeWidth={1.75} /> 在新窗口打开
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={itemClass()} onSelect={() => void copyHtml()}>
                    复制当前 HTML
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={itemClass()} onSelect={() => downloadHtml()}>
                    <Download size={13} strokeWidth={1.75} /> 下载 HTML
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className={itemClass()} onSelect={() => void exportJson()}>
                    导出项目 JSON
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="my-1 h-px bg-line-soft" />
                  <DropdownMenu.Item className={`${itemClass()} text-danger`} onSelect={() => remove()}>
                    <Trash2 size={13} strokeWidth={1.75} /> 删除项目
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
          <div className="min-h-0 flex-1">
            <div className={rightTab === "preview" ? "h-full" : "hidden"} aria-hidden={rightTab !== "preview"}>
              <PreviewView projectId={projectId} project={project} version={version} />
            </div>
            <div className={rightTab === "code" ? "h-full" : "hidden"} aria-hidden={rightTab !== "code"}>
              <CodeView project={project} version={version} />
            </div>
          </div>
          {activeRun ? null : null}
        </section>
      </div>
    </div>
  );
}
