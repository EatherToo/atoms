import { useEffect, useRef, useState } from "react";
import { PreviewProgress, type PreviewStage } from "./preview-progress";

interface Props {
  files: Record<string, string>;
  projectId: string;
  revision: number;
}

export function ProjectPreview(props: Props) {
  const [attempt, retry] = useState(0);
  return <PreviewSession key={JSON.stringify([props.projectId, props.revision, attempt])}
    {...props} restart={() => retry((value) => value + 1)} />;
}

function PreviewSession({ files, revision, restart }: Props & { restart: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const snapshot = useRef(files);
  const [stage, setStage] = useState<PreviewStage>("connecting");
  const [error, setError] = useState("");

  useEffect(() => {
    const configured = import.meta.env.VITE_VIVARI_ORIGIN;
    const iframe = frame.current;
    if (!iframe) return;
    if (!configured || !URL.canParse(configured)) {
      setError("预览服务尚未配置，请稍后重试。");
      return;
    }
    const target = new URL(configured);
    const local = target.protocol === "http:" && ["localhost", "127.0.0.1"].includes(target.hostname);
    if (target.origin === location.origin || (!local && target.protocol !== "https:") || target.username || target.password) {
      setError("预览环境配置异常，暂时无法安全加载。");
      return;
    }
    if (!window.crossOriginIsolated || !navigator.serviceWorker) {
      setError("当前浏览器暂时不支持预览，请使用最新版 Chrome 或 Edge。");
      return;
    }
    const session = crypto.randomUUID();
    const origin = target.origin;
    let port: MessagePort | undefined;
    let ended = false;
    function dispose() {
      if (ended) return;
      ended = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", handshake);
      port?.postMessage({ type: "dispose" });
      port?.close();
      iframe?.removeAttribute("src");
    }
    const timer = window.setTimeout(() => {
      dispose();
      setError("预览启动超时，请检查宿主、依赖网络和项目入口。");
    }, 180_000);
    function handshake(event: MessageEvent) {
      if (ended || !iframe?.contentWindow || event.source !== iframe.contentWindow || event.origin !== origin ||
          event.data?.type !== "atoms:host" || event.data.session !== session) return;
      window.removeEventListener("message", handshake);
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }) => {
        if (ended || data?.session !== session || data.revision !== revision) return;
        if (data.stage === "error") {
          dispose();
          setError("预览启动失败，请检查网络后重试。");
        } else if (typeof data.stage === "string" && ["connecting", "booting", "installing", "starting", "ready"].includes(data.stage)) {
          if (data.stage === "ready") window.clearTimeout(timer);
          setStage(data.stage as PreviewStage);
        }
      };
      iframe.contentWindow.postMessage({type: "atoms:init", session, revision, files: snapshot.current}, origin, [channel.port2]);
    }
    window.addEventListener("message", handshake);
    iframe.src = `${origin}/#${session}`;
    return dispose;
  }, [revision]);

  return <div className="relative h-full w-full overflow-hidden">
    <iframe title={`应用预览 v${revision}`} className="h-full w-full border-0" ref={frame}
      allow="cross-origin-isolated" referrerPolicy="same-origin" sandbox="allow-scripts allow-same-origin allow-forms" />
    {error ? <div className="absolute inset-0 z-20 grid place-content-center gap-3 bg-[radial-gradient(ellipse_at_top,#f3f0ff,#f7f8fc)] p-6 text-center">
      <p role="alert" className="text-[14px] font-medium text-ink">{error}</p>
      <button type="button" onClick={restart} className="mx-auto rounded-button border border-line bg-panel px-4 py-2 text-[12px] text-ink-2 hover:bg-line-soft">重新启动预览</button>
    </div> : stage !== "ready" ? <PreviewProgress stage={stage} /> : null}
  </div>;
}
