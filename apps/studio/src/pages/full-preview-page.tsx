import { useParams } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { RotateCw, X } from "lucide-react";
import { getProject } from "../store/projectStore";
import { useProjectSource } from "../features/code/project-source";
import { ProjectPreview } from "../features/preview/ProjectPreview";
import { StarterPreview } from "../features/preview/starter-preview";

export function FullPreviewPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useLiveQuery(
    () => (projectId ? getProject(projectId) : Promise.resolve(undefined)),
    [projectId],
  );
  const [attempt, restart] = useState(0);
  const source = useProjectSource(projectId, project?.sourceRevision);
  const snapshot = source?.snapshot;

  if (!projectId || !project) {
    return <div className="grid h-screen place-items-center bg-canvas text-[13px] text-ink-2">项目不存在或正在加载…</div>;
  }

  const reload = () => {
    if (project.sourceRevision) restart(n => n + 1);
  };

  return (
    <div className="flex h-screen min-h-0 flex-col bg-[#F6F6F4]">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12.5px] font-medium">{project.name}</span>
          <span className="text-[11.5px] text-ink-3">{project.sourceRevision ? `v${project.sourceRevision}` : ""}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="刷新预览"
            title="刷新预览"
            disabled={project.sourceRevision ? !snapshot : true}
            onClick={reload}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft disabled:opacity-50"
          >
            <RotateCw size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="关闭预览窗口"
            title="关闭"
            onClick={() => window.close()}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1 overflow-auto p-3">
        <div className="relative mx-auto h-full w-full">
          <div className="relative h-full w-full overflow-hidden rounded-card border border-line bg-white shadow-card">
            {project.sourceRevision ? snapshot
              ? <ProjectPreview key={attempt} projectId={projectId} files={snapshot.files} revision={snapshot.revision} />
              : <div className="grid h-full place-items-center text-sm text-ink-2" role="status">{source?.error || "正在读取工程…"}</div>
              : <StarterPreview projectId={projectId} />}
          </div>
        </div>
      </div>
    </div>
  );
}
