import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useParams } from "react-router";
import { RotateCw, Terminal, X } from "lucide-react";
import { getProject } from "../store/projectStore";
import { getDraftVersion } from "../store/versionStore";
import { useConsoleStore } from "../bridge/consoleStore";
import { createPreviewHost, type PreviewHost } from "../bridge/previewHost";
import { ConsoleDrawer } from "../features/preview/preview-view";

export function FullPreviewPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = useLiveQuery(
    () => (projectId ? getProject(projectId) : Promise.resolve(undefined)),
    [projectId],
  );
  const version = useLiveQuery(
    () => (projectId ? getDraftVersion(projectId) : Promise.resolve(undefined)),
    [projectId],
  );
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hostRef = useRef<PreviewHost | null>(null);
  const lastRendered = useRef<string | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const errorCount = useConsoleStore((store) => (projectId ? store.projects[projectId]?.errorCount ?? 0 : 0));

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !projectId) return;
    const host = createPreviewHost();
    hostRef.current = host;
    host.mount(iframe, projectId, version?.n ?? 0);
    if (version) {
      host.render(version.html, version.n);
      lastRendered.current = `${version.n}:${version.html}`;
    }
    return () => {
      host.dispose();
      hostRef.current = null;
      lastRendered.current = null;
    };
    // The initial version is rendered here; later changes use the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project?.id]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !version) return;
    const key = `${version.n}:${version.html}`;
    if (lastRendered.current === key) return;
    lastRendered.current = key;
    host.render(version.html, version.n);
  }, [version?.n, version?.html]);

  if (!projectId || !project) {
    return <div className="grid h-screen place-items-center bg-canvas text-[13px] text-ink-2">项目不存在或正在加载…</div>;
  }

  const reload = () => {
    if (!version) return;
    hostRef.current?.render(version.html, version.n);
    lastRendered.current = `${version.n}:${version.html}`;
  };

  return (
    <div className="flex h-screen min-h-0 flex-col bg-[#F6F6F4]">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12.5px] font-medium">{project.name}</span>
          <span className="text-[11.5px] text-ink-3">{version ? `v${version.n}` : ""}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="刷新预览"
            title="刷新预览"
            disabled={!version}
            onClick={reload}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft disabled:opacity-50"
          >
            <RotateCw size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="打开 Console"
            onClick={() => setConsoleOpen((open) => !open)}
            className={`inline-flex h-7 items-center gap-1 rounded-button px-2 text-[12px] ${
              errorCount > 0 ? "text-danger" : "text-ink-2"
            } hover:bg-line-soft`}
          >
            <Terminal size={13} strokeWidth={1.75} /> Console {errorCount > 0 ? `●${errorCount}` : ""}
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
            <iframe
              ref={iframeRef}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              title="应用预览"
              className="h-full w-full border-0"
            />
          </div>
        </div>
        {!version ? (
          <div className="absolute inset-0 grid place-items-center text-[12.5px] text-ink-3">还没有可预览的版本</div>
        ) : null}
      </div>
      {consoleOpen ? <ConsoleDrawer projectId={projectId} onClose={() => setConsoleOpen(false)} /> : null}
    </div>
  );
}
