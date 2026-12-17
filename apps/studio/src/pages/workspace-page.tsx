import { Link, useParams } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import { getProject } from "../store/projectStore";
import { WorkspaceView } from "../features/workspace/workspace-view";

export function WorkspacePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useLiveQuery(
    () => (projectId ? getProject(projectId) : Promise.resolve(undefined)),
    [projectId],
  );

  if (!projectId || !project) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-canvas text-[13px] text-ink-2">
        <p>项目不存在或正在加载…</p>
        <Link to="/" className="rounded-button border border-line bg-panel px-3 py-1.5 text-[12px]">
          回到 Home
        </Link>
      </div>
    );
  }
  return <WorkspaceView project={project} />;
}
