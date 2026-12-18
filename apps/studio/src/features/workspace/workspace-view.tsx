import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Code2, Download, ExternalLink, Eye, MoreHorizontal, Trash2 } from "lucide-react";
import type { Project } from "../../store/types";
import { deleteProject } from "../../store/projectStore";
import { readUiSettings, updateUiSettings } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { UNTITLED_PROJECT_NAME } from "../../lib/format";
import { autoNameProject } from "../../agent/title";
import { ProjectCodeView } from "../code/project-code-view";
import { downloadProjectZip, useProjectSource } from "../code/project-source";
import { ProjectPreview } from "../preview/ProjectPreview";
import { StarterPreview } from "../preview/starter-preview";
import { ChatPanel } from "./chat-panel";
import { startProjectRun, takePendingPrompt } from "./run-controller";
import { WorkspaceTopBar } from "./workspace-top-bar";
import { routeFor } from "./navigation";

function itemClass() {
  return "flex cursor-pointer items-center gap-2 rounded-button px-3 py-1.5 text-[12.5px] text-ink-2 outline-none data-[highlighted]:bg-line-soft";
}

export function WorkspaceView({ project }: { project: Project }) {
  const projectId = project.id;
  const navigate = useNavigate();
  const rightTab = useUiStore((state) => state.rightTab);
  const uiSettings = useLiveQuery(() => readUiSettings(), []);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [chatWidth, setChatWidth] = useState(360);
  const source = useProjectSource(projectId, project.sourceRevision);
  const snapshot = source?.snapshot;
  const loading = <div className="grid h-full place-items-center text-sm text-ink-2" role="status">{source?.error || "正在读取工程…"}</div>;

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
        ...(pending.images && pending.images.length > 0 ? { images: pending.images } : {}),
      });
    }
    if (project.name !== UNTITLED_PROJECT_NAME) void autoNameProject(projectId);
    return () => {
      useUiStore.getState().setCurrentProject(null);
    };
  }, [projectId]);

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
        snapshot={snapshot}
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
            {project.sourceRevision ? <div className="ml-auto flex items-center gap-3 pr-2 text-[12px] text-ink-2">
              <span>{project.sourceTemplate === "fullstack" ? "全栈" : "纯前端"} · v{project.sourceRevision}</span>
              <a href={routeFor.preview(projectId)} target="_blank" rel="noopener" aria-label="全屏预览" title="全屏预览"
                className="rounded-button p-1.5 hover:bg-line-soft"><ExternalLink size={15} /></a>
            </div> : null}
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
                  <DropdownMenu.Item className={itemClass()} disabled={!snapshot}
                    onSelect={() => snapshot && downloadProjectZip(project.name, snapshot)}>
                    <Download size={13} /> 导出工程 ZIP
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
              {project.sourceRevision ? snapshot
                ? <ProjectPreview files={snapshot.files} projectId={projectId} revision={snapshot.revision} /> : loading
                : <StarterPreview projectId={projectId} />}
            </div>
            <div className={rightTab === "code" ? "h-full" : "hidden"} aria-hidden={rightTab !== "code"}>
              {project.sourceRevision ? snapshot
                ? <ProjectCodeView key={projectId} name={project.name} snapshot={snapshot} /> : loading
                : <div className="grid h-full place-items-center text-sm text-ink-2" role="status">还没有可查看的工程源码</div>}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
