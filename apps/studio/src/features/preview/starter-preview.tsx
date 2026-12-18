import { useEffect, useState } from "react";
import { loadProjectTemplate } from "../../lib/project-template";
import { ProjectPreview } from "./ProjectPreview";

let starterTemplate: Promise<Record<string, string>> | undefined;

function loadStarterTemplate() {
  starterTemplate ??= loadProjectTemplate("frontend").catch(error => {
    starterTemplate = undefined;
    throw error;
  });
  return starterTemplate;
}

/** Show a real preview of the pure-frontend starter until the first source revision exists. */
export function StarterPreview({ projectId }: { projectId: string }) {
  const [files, setFiles] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    void loadStarterTemplate()
      .then(result => { if (active) setFiles(result); })
      .catch(() => { if (active) setError("模板预览暂时无法加载，请重试。"); });
    return () => { active = false; };
  }, [attempt]);

  if (error) {
    return <div className="grid h-full place-items-center gap-3 text-center text-[12.5px] text-ink-2">
      <p role="alert">{error}</p>
      <button type="button" onClick={() => retry(value => value + 1)}
        className="rounded-button border border-line bg-panel px-3 py-1.5">重新加载模板</button>
    </div>;
  }
  if (!files) {
    return <div role="status" className="grid h-full place-items-center text-[12.5px] text-ink-2">正在准备纯前端模板预览…</div>;
  }
  return <ProjectPreview files={files} projectId={projectId} revision={0} />;
}
