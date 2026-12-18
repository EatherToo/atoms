import { AtomsError } from "../../lib/errors";
import { publishUrl } from "../../lib/env";

export interface BuiltFile {
  path: string;
  bytes: Uint8Array;
  size: number;
  sha256: string;
}

export interface ProjectBuildArtifact {
  template: "frontend" | "fullstack";
  webFiles: BuiltFile[];
  worker?: BuiltFile;
  migrations?: { id: string; sql: string; sha256: string; size: number }[];
}

export type BuildStage = "booting" | "installing" | "building" | "collecting";

export function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    result += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 0x6000)));
  }
  return result;
}

export function workersDevSubdomain(): string | undefined {
  const configured = (import.meta.env.VITE_CLOUDFLARE_WORKERS_SUBDOMAIN as string | undefined)?.trim();
  if (configured) return configured.replace(/\.workers\.dev$/i, "");
  try {
    return /^[^.]+\.([^.]+)\.workers\.dev$/i.exec(new URL(publishUrl()).hostname)?.[1]?.toLowerCase();
  } catch {
    return undefined;
  }
}

export async function workerApiBase(projectId: string): Promise<string | undefined> {
  const subdomain = workersDevSubdomain();
  if (!subdomain) return undefined;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(projectId));
  const short = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 20);
  return `https://atoms-app-${short}-api.${subdomain}.workers.dev`;
}

export function buildProjectInBrowser(
  files: Record<string, string>,
  revision: number,
  onStage?: (stage: BuildStage) => void,
  signal?: AbortSignal,
  apiBase?: string,
): Promise<ProjectBuildArtifact> {
  const configured = import.meta.env.VITE_VIVARI_ORIGIN as string | undefined;
  if (!configured || !URL.canParse(configured)) {
    return Promise.reject(new AtomsError("BUILD_HOST_MISSING", "预览服务尚未配置，无法在当前浏览器中构建。"));
  }
  const target = new URL(configured);
  if (target.origin === location.origin) {
    return Promise.reject(new AtomsError("BUILD_HOST_INVALID", "预览服务配置异常，暂时无法构建应用。"));
  }
  const session = crypto.randomUUID();
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  iframe.setAttribute("allow", "cross-origin-isolated");
  iframe.setAttribute("referrerpolicy", "same-origin");
  let port: MessagePort | undefined;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, value?: ProjectBuildArtifact) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      window.removeEventListener("message", handshake);
      port?.close();
      iframe.remove();
      if (error) reject(error);
      else resolve(value!);
    };
    const abort = () => finish(new AtomsError("BUILD_CANCELLED", "已取消浏览器构建"));
    const timeout = window.setTimeout(() => finish(new AtomsError("BUILD_TIMEOUT", "浏览器构建超时")), 300_000);
    signal?.addEventListener("abort", abort, { once: true });
    function handshake(event: MessageEvent) {
      if (event.origin !== target.origin || event.source !== iframe.contentWindow ||
          event.data?.type !== "atoms:host" || event.data.session !== session) return;
      window.removeEventListener("message", handshake);
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }) => {
        if (data?.session !== session || data.revision !== revision) return;
        if (data.stage === "result") finish(undefined, data.result as ProjectBuildArtifact);
        else if (data.stage === "error") finish(new AtomsError(data.code || "BUILD_FAILED", "浏览器生产构建失败"));
        else if (typeof data.stage === "string" && ["booting", "installing", "building", "collecting"].includes(data.stage)) {
          onStage?.(data.stage as BuildStage);
        }
      };
      iframe.contentWindow!.postMessage({
        type: "atoms:build", session, revision, files, ...(apiBase ? { apiBase } : {}),
      }, target.origin, [channel.port2]);
    }
    window.addEventListener("message", handshake);
    iframe.src = `${target.origin}/#${session}`;
    document.body.appendChild(iframe);
  });
}
