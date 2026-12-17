import { composePreviewHtml } from "@atoms/app-runtime";
import {
  ATOMS_HOST_SOURCE,
  isAtomsAppMessage,
} from "@atoms/app-runtime/protocol";
import type {
  AtomsAppMessage,
  AiReqMessage,
  AtomsHostMessage,
  DbReqMessage,
  DesignHoverMessage,
  DesignSelectMessage,
} from "@atoms/app-runtime/protocol";
import { COLLECTION_RE } from "@atoms/app-runtime/engine";
import { clearConsole, pushConsoleEntry, resetConsole } from "./consoleStore";
import { handlePreviewDbRequest, type PreviewDbRequest, type PreviewDbResponse } from "./previewDbHandler";
import {
  handlePreviewAiRequest,
  type PreviewAiRequest,
  type PreviewAiResponse,
} from "./previewAiHandler";
import type { DesignHover, DesignSelection } from "./designBridge";

export interface PreviewHostOptions {
  onDesignHover?: (hover: DesignHover) => void;
  onDesignSelect?: (selection: DesignSelection) => void;
  onDesignClear?: () => void;
  onDesignExitRequest?: () => void;
  onReady?: () => void;
  onConsole?: (entry: { level: "error" | "warn"; message: string; ts: number }) => void;
  dbHandler?: (projectId: string, req: PreviewDbRequest) => Promise<PreviewDbResponse>;
  aiHandler?: (
    projectId: string,
    request: PreviewAiRequest,
    signal: AbortSignal,
  ) => Promise<PreviewAiResponse>;
  window?: Pick<Window, "addEventListener" | "removeEventListener">;
  readyTimeoutMs?: number;
  now?: () => number;
}

export interface PreviewHost {
  mount(iframe: HTMLIFrameElement, projectId: string, versionN: number): void;
  render(html: string, versionN?: number): void;
  setDesignMode(on: boolean): void;
  exitDesign(): void;
  navigate(page: string): void;
  dispose(): void;
  readonly projectId: string | null;
  readonly versionN: number;
  readonly designOn: boolean;
  readonly mounted: boolean;
}

const MAX_ARGS_BYTES = 16 * 1024;

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
}

/**
 * Host-side preview bridge (06 §4/§7). Accepts messages only from the mounted
 * iframe's contentWindow; the opaque origin makes event.origin useless.
 */
export function createPreviewHost(options: PreviewHostOptions = {}): PreviewHost {
  const targetWindow = options.window ?? window;
  const dbHandler = options.dbHandler ?? handlePreviewDbRequest;
  const aiHandler = options.aiHandler ?? handlePreviewAiRequest;
  const readyTimeoutMs = options.readyTimeoutMs ?? 5000;
  const now = options.now ?? Date.now;

  let iframe: HTMLIFrameElement | null = null;
  let currentProject: string | null = null;
  let currentVersion = 0;
  let listener: ((event: MessageEvent) => void) | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  let designOn = false;
  let disposed = false;
  const pending = new Set<string>();
  const aiControllers = new Map<string, AbortController>();

  function post(message: AtomsHostMessage): void {
    const target = iframe?.contentWindow;
    if (!target) return;
    try {
      target.postMessage(message, "*");
    } catch {
      // The iframe may have been detached between render and post.
    }
  }

  function clearReadyTimer(): void {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
  }

  function startReadyTimer(): void {
    clearReadyTimer();
    if (currentProject === null) return;
    const projectId = currentProject;
    const versionN = currentVersion;
    readyTimer = setTimeout(() => {
      readyTimer = null;
      if (disposed) return;
      pushConsoleEntry(projectId, versionN, "error", "应用未在 5s 内就绪", now());
    }, readyTimeoutMs);
  }

  function respond(id: string, response: PreviewDbResponse): void {
    if (response.ok) {
      post({ source: ATOMS_HOST_SOURCE, type: "db:res", id, ok: true, data: response.data });
    } else {
      post({
        source: ATOMS_HOST_SOURCE,
        type: "db:res",
        id,
        ok: false,
        error: { code: response.error.code, message: response.error.message },
      });
    }
  }

  function toHover(message: DesignHoverMessage): DesignHover {
    return { fid: message.fid, tag: message.tag, label: message.label, rect: message.rect };
  }

  function toSelection(message: DesignSelectMessage): DesignSelection {
    return {
      fid: message.fid,
      tag: message.tag,
      label: message.label,
      rect: message.rect,
      text: message.text,
      styles: message.styles,
      hasChildElements: message.hasChildElements,
      ...(message.page === undefined ? {} : { page: message.page }),
    };
  }

  function handleDbRequest(message: DbReqMessage, projectId: string): void {
    if (!COLLECTION_RE.test(message.collection)) {
      respond(message.id, {
        ok: false,
        error: { code: "DB_VALIDATION", message: `非法集合名：${message.collection}` },
      });
      return;
    }
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(message.args ?? {});
    } catch {
      return; // structurally invalid — ignore and let the bridge time out
    }
    if (serialized === undefined) return;
    if (new TextEncoder().encode(serialized).length > MAX_ARGS_BYTES) {
      respond(message.id, {
        ok: false,
        error: { code: "DB_LIMIT", message: "请求体超过 16KB" },
      });
      return;
    }
    pending.add(message.id);
    const req: PreviewDbRequest = {
      id: message.id,
      method: message.method,
      collection: message.collection,
      args: message.args,
    };
    void Promise.resolve()
      .then(() => dbHandler(projectId, req))
      .then((response) => {
        if (disposed || !pending.has(message.id)) return;
        pending.delete(message.id);
        respond(message.id, response);
      })
      .catch((error: unknown) => {
        if (disposed || !pending.has(message.id)) return;
        pending.delete(message.id);
        respond(message.id, {
          ok: false,
          error: {
            code: "DB_VALIDATION",
            message: error instanceof Error ? error.message : "预览数据处理失败",
          },
        });
      });
  }

  function handleAiRequest(message: AiReqMessage, projectId: string): void {
    if (aiControllers.has(message.id)) return;
    const controller = new AbortController();
    aiControllers.set(message.id, controller);
    void Promise.resolve()
      .then(() => aiHandler(projectId, { messages: message.messages }, controller.signal))
      .then((response) => {
        if (disposed || !aiControllers.has(message.id)) return;
        aiControllers.delete(message.id);
        if (response.ok) {
          post({ source: ATOMS_HOST_SOURCE, type: "ai:res", id: message.id, ok: true, text: response.text });
        } else {
          post({
            source: ATOMS_HOST_SOURCE,
            type: "ai:res",
            id: message.id,
            ok: false,
            error: response.error,
          });
        }
      })
      .catch((error: unknown) => {
        if (disposed || !aiControllers.has(message.id)) return;
        aiControllers.delete(message.id);
        post({
          source: ATOMS_HOST_SOURCE,
          type: "ai:res",
          id: message.id,
          ok: false,
          error: {
            code: "AI_PROVIDER_ERROR",
            message: error instanceof Error ? error.message : "模型请求失败",
          },
        });
      });
  }

  function onMessage(event: MessageEvent): void {
    if (disposed || iframe === null || currentProject === null) return;
    if (event.source !== iframe.contentWindow) return;
    if (!isAtomsAppMessage(event.data)) return;
    const message: AtomsAppMessage = event.data;
    switch (message.type) {
      case "ready": {
        clearReadyTimer();
        options.onReady?.();
        if (designOn) post({ source: ATOMS_HOST_SOURCE, type: "design:mode", on: true });
        return;
      }
      case "design:hover":
        options.onDesignHover?.(toHover(message));
        return;
      case "design:select":
        options.onDesignSelect?.(toSelection(message));
        return;
      case "design:clear":
        options.onDesignClear?.();
        return;
      case "design:exit-request":
        options.onDesignExitRequest?.();
        return;
      case "console": {
        const level = message.level;
        const text = message.message.slice(0, 500);
        pushConsoleEntry(currentProject, currentVersion, level, text, message.ts);
        options.onConsole?.({ level, message: text, ts: message.ts });
        return;
      }
      case "db:req":
        handleDbRequest(message, currentProject);
        return;
      case "ai:req":
        handleAiRequest(message, currentProject);
        return;
    }
  }

  function detach(): void {
    clearReadyTimer();
    if (listener) targetWindow.removeEventListener("message", listener);
    listener = null;
    for (const id of pending) {
      post({
        source: ATOMS_HOST_SOURCE,
        type: "db:res",
        id,
        ok: false,
        error: { code: "DB_TIMEOUT", message: "预览已关闭" },
      });
    }
    pending.clear();
    for (const controller of aiControllers.values()) controller.abort();
    aiControllers.clear();
    iframe = null;
    currentProject = null;
    currentVersion = 0;
    designOn = false;
  }

  const host: PreviewHost = {
    get projectId() {
      return currentProject;
    },
    get versionN() {
      return currentVersion;
    },
    get designOn() {
      return designOn;
    },
    get mounted() {
      return iframe !== null;
    },

    mount(nextIframe, projectId, versionN) {
      if (disposed) return;
      if (listener) detach();
      iframe = nextIframe;
      currentProject = projectId;
      currentVersion = versionN;
      designOn = false;
      resetConsole(projectId, versionN);
      listener = onMessage;
      targetWindow.addEventListener("message", listener);
    },

    render(html, versionN) {
      if (disposed || iframe === null || currentProject === null) return;
      if (versionN !== undefined) currentVersion = versionN;
      for (const controller of aiControllers.values()) controller.abort();
      aiControllers.clear();
      resetConsole(currentProject, currentVersion);
      options.onDesignClear?.();
      iframe.srcdoc = composePreviewHtml(html);
      startReadyTimer();
    },

    setDesignMode(on) {
      designOn = on;
      post({ source: ATOMS_HOST_SOURCE, type: "design:mode", on });
    },

    exitDesign() {
      designOn = false;
      post({ source: ATOMS_HOST_SOURCE, type: "design:exit" });
    },

    navigate(page) {
      post({ source: ATOMS_HOST_SOURCE, type: "nav", page });
    },

    dispose() {
      if (disposed) return;
      const projectId = currentProject;
      detach();
      disposed = true;
      if (projectId !== null) clearConsole(projectId);
    },
  };

  return host;
}
