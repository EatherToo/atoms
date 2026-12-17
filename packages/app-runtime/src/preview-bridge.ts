import { AtomsDbError } from "./engine/names.js";
import type { DbErrorCode } from "./engine/names.js";
import type { AtomsDbRecord } from "./engine/index.js";
import type {
  AtomsCollection,
  AtomsAiApi,
  AtomsDbApi,
  AtomsInc,
  AtomsIncOptions,
} from "./api.js";
import type { AiChatMessage } from "./protocol.js";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

const RPC_TIMEOUT_MS = 5000;
const AI_RPC_TIMEOUT_MS = 240_000;
const MAX_CONSOLE_MESSAGES = 20;
const MAX_CONSOLE_CHARS = 500;


export function installPreviewBridge(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const win = window;
  const doc = document;
  const holder = win as unknown as {
    __atomsBridgeCleanup?: () => void;
    atoms?: { db?: unknown; ai?: unknown };
  };
  if (typeof holder.__atomsBridgeCleanup === "function") holder.__atomsBridgeCleanup();

  let designOn = false;
  let lastHoverFid: string | null = null;
  let lastHoverAt = Number.NEGATIVE_INFINITY;

  const pending = new Map<string, PendingRequest>();
  let requestSequence = 0;

  function send(type: string, fields: Record<string, unknown> = {}): void {
    try {
      win.parent.postMessage({ ...fields, source: "atoms-app", type }, "*");
    } catch {
      // Non-RPC notifications are best-effort; RPC reports its own failure.
    }
  }

  function rpc(
    method: string,
    collection: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      requestSequence++;
      const id = `q${Date.now().toString(36)}${requestSequence.toString(36)}${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new AtomsDbError("DB_TIMEOUT", "数据请求超时"));
      }, RPC_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      try {
        win.parent.postMessage(
          { source: "atoms-app", type: "db:req", id, method, collection, args },
          "*",
        );
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new AtomsDbError("DB_VALIDATION", "请求无法序列化"));
      }
    });
  }

  function aiChat(messages: readonly AiChatMessage[]): Promise<string> {
    return new Promise((resolve, reject) => {
      requestSequence++;
      const id = `a${Date.now().toString(36)}${requestSequence.toString(36)}${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new AtomsDbError("AI_TIMEOUT" as DbErrorCode, "请求超时"));
      }, AI_RPC_TIMEOUT_MS);
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        win.parent.postMessage({ source: "atoms-app", type: "ai:req", id, messages }, "*");
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new AtomsDbError("AI_INVALID_REQUEST" as DbErrorCode, "请求无法序列化"));
      }
    });
  }

  function closestWithFid(target: EventTarget | null): Element | null {
    if (target === null) return null;
    const element = target as Element & { closest?: (selector: string) => Element | null };
    if (typeof element.closest !== "function") return null;
    return element.closest("[data-fid]");
  }

  function elementAt(x: number, y: number): Element | null {
    const fn = (doc as Document & {
      elementFromPoint?: (x: number, y: number) => Element | null;
    }).elementFromPoint;
    if (typeof fn !== "function") return null;
    try {
      return fn.call(doc, x, y);
    } catch {
      return null;
    }
  }

  function textOf(element: Element): string {
    return (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  }

  function rectOf(element: Element): { x: number; y: number; w: number; h: number } {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
  }

  function pageOf(element: Element): string | undefined {
    const page = element.closest("[data-page]");
    return page ? textOf(page) : undefined;
  }

  function stylesOf(element: Element): {
    color: string;
    bg: string;
    fontSize: string;
    fontWeight: string;
    radius: string;
    textAlign: string;
    paddingX: number;
    paddingY: number;
  } {
    const computed = win.getComputedStyle(element);
    const number = (value: string): number => {
      const parsed = parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    return {
      color: computed.color,
      bg: computed.backgroundColor,
      fontSize: computed.fontSize,
      fontWeight: computed.fontWeight,
      radius: computed.borderRadius,
      textAlign: computed.textAlign,
      paddingX: number(computed.paddingLeft) + number(computed.paddingRight),
      paddingY: number(computed.paddingTop) + number(computed.paddingBottom),
    };
  }

  function buildSelectPayload(element: Element): Record<string, unknown> {
    return {
      fid: element.getAttribute("data-fid") ?? "",
      tag: element.tagName.toLowerCase(),
      label: textOf(element),
      rect: rectOf(element),
      text: textOf(element),
      styles: stylesOf(element),
      hasChildElements: element.children.length > 0,
      page: pageOf(element),
    };
  }

  const onMouseMove = (event: MouseEvent): void => {
    if (!designOn) return;
    const now = Date.now();
    if (now - lastHoverAt < 50) return;
    lastHoverAt = now;
    let element = closestWithFid(event.target);
    if (!element) element = closestWithFid(elementAt(event.clientX, event.clientY));
    if (!element) return;
    const fid = element.getAttribute("data-fid");
    if (!fid || fid === lastHoverFid) return;
    lastHoverFid = fid;
    send("design:hover", {
      fid,
      tag: element.tagName.toLowerCase(),
      label: textOf(element),
      rect: rectOf(element),
    });
  };

  const onClick = (event: MouseEvent): void => {
    if (!designOn) return;
    event.preventDefault();
    event.stopPropagation();
    const element = closestWithFid(event.target);
    if (!element) {
      lastHoverFid = null;
      send("design:clear", {});
      return;
    }
    send("design:select", buildSelectPayload(element));
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (designOn && event.key === "Escape") send("design:exit-request", {});
  };

  const onScroll = (): void => {
    if (!designOn) return;
    lastHoverFid = null;
    send("design:clear", {});
  };

  const onMessage = (event: MessageEvent): void => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) return;
    const message = data as Record<string, unknown>;
    if (message.source !== "atoms-host") return;
    switch (message.type) {
      case "design:mode":
        designOn = message.on === true;
        if (!designOn) lastHoverFid = null;
        break;
      case "design:exit":
        designOn = false;
        lastHoverFid = null;
        break;
      case "nav": {
        const page = message.page;
        if (typeof page !== "string") break;
        if (page === "__top__") {
          win.scrollTo({ top: 0, behavior: "smooth" });
          break;
        }
        for (const candidate of Array.from(doc.querySelectorAll("[data-page]"))) {
          if (candidate.getAttribute("data-page") !== page) continue;
          const scrollIntoView = (candidate as Element & {
            scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
          }).scrollIntoView;
          if (typeof scrollIntoView === "function") {
            scrollIntoView.call(candidate, { behavior: "smooth" });
          }
          break;
        }
        break;
      }
      case "db:res":
      case "ai:res": {
        const isAi = message.type === "ai:res";
        const id = message.id;
        if (typeof id !== "string") break;
        const waiting = pending.get(id);
        if (!waiting) break;
        pending.delete(id);
        clearTimeout(waiting.timer);
        if (message.ok === true) {
          waiting.resolve(isAi ? (message as { text?: unknown }).text : (message as { data?: unknown }).data);
        } else {
          const error = (
            typeof message.error === "object" && message.error !== null ? message.error : {}
          ) as { code?: unknown; message?: unknown };
          const code =
            typeof error.code === "string" ? error.code : isAi ? "AI_PROVIDER_ERROR" : "DB_VALIDATION";
          waiting.reject(
            new AtomsDbError(
              code as DbErrorCode,
              typeof error.message === "string" ? error.message : isAi ? "请求失败" : "数据请求失败",
            ),
          );
        }
        break;
      }
      case "ping":
        send("ready", {});
        break;
      default:
        break;
    }
  };

  const originalError = console.error;
  const originalWarn = console.warn;
  let windowStart = 0;
  let emitted = 0;
  let dropped = 0;
  let dropTimer: ReturnType<typeof setTimeout> | undefined;

  function flushDropped(): void {
    if (dropTimer !== undefined) {
      clearTimeout(dropTimer);
      dropTimer = undefined;
    }
    if (dropped > 0) {
      const count = dropped;
      dropped = 0;
      send("console", {
        level: "warn",
        message: `console 消息过多，已丢弃 ${count} 条`,
        ts: Date.now(),
      });
    }
  }

  function emitConsole(level: "error" | "warn", message: string): void {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      if (dropped > 0) flushDropped();
      windowStart = now;
      emitted = 0;
    }
    if (emitted < MAX_CONSOLE_MESSAGES) {
      emitted++;
      send("console", {
        level,
        message: message.slice(0, MAX_CONSOLE_CHARS),
        ts: now,
      });
      return;
    }
    dropped++;
    if (dropTimer === undefined) {
      dropTimer = setTimeout(flushDropped, Math.max(0, windowStart + 1000 - now));
    }
  }

  function formatValue(value: unknown): string {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.message;
    if (typeof value === "symbol" || typeof value === "bigint") return String(value);
    try {
      const text = JSON.stringify(value);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  }

  function formatArgs(args: unknown[]): string {
    return args.map(formatValue).join(" ");
  }

  console.error = (...args: unknown[]): void => {
    originalError.apply(console, args);
    emitConsole("error", formatArgs(args));
  };
  console.warn = (...args: unknown[]): void => {
    originalWarn.apply(console, args);
    emitConsole("warn", formatArgs(args));
  };

  const onError = (event: ErrorEvent): void => {
    emitConsole(
      "error",
      `${event.message ?? ""} (${event.filename ?? ""}:${event.lineno ?? 0}:${event.colno ?? 0})`,
    );
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    emitConsole("error", `Unhandled: ${formatValue(event.reason)}`);
  };

  let readySent = false;
  const sendReady = (): void => {
    if (readySent) return;
    readySent = true;
    send("ready", {});
  };
  let readyListener: (() => void) | undefined;
  if (doc.readyState === "loading") {
    readyListener = sendReady;
    doc.addEventListener("DOMContentLoaded", readyListener, { once: true });
  } else {
    sendReady();
  }

  doc.addEventListener("mousemove", onMouseMove, true);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("scroll", onScroll, true);
  win.addEventListener("message", onMessage);
  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onRejection);

  function makeCollection(name: string): AtomsCollection {
    return {
      list: (query) =>
        rpc("list", name, query === undefined ? {} : { query }) as Promise<AtomsDbRecord[]>,
      get: (id) =>
        rpc("get", name, { id }) as Promise<AtomsDbRecord | null>,
      count: (where) =>
        rpc("count", name, where === undefined ? {} : { where }) as Promise<number>,
      insert: (record) =>
        rpc("insert", name, { record }) as Promise<AtomsDbRecord>,
      update: (id, patch) =>
        rpc("update", name, { id, patch }) as Promise<AtomsDbRecord | null>,
      remove: (id) => rpc("remove", name, { id }) as Promise<boolean>,
    };
  }

  function inc(n: number, opts?: AtomsIncOptions): AtomsInc {
    const result: AtomsInc = { $inc: n };
    if (opts !== undefined && opts.min !== undefined) result.$min = opts.min;
    return result;
  }

  const db: AtomsDbApi = { collection: makeCollection, inc };
  holder.atoms = holder.atoms ?? {};
  holder.atoms.db = db;
  const ai: AtomsAiApi = { chat: aiChat };
  holder.atoms.ai = ai;

  const cleanup = (): void => {
    win.removeEventListener("message", onMessage);
    doc.removeEventListener("mousemove", onMouseMove, true);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("scroll", onScroll, true);
    win.removeEventListener("error", onError);
    win.removeEventListener("unhandledrejection", onRejection);
    if (readyListener) doc.removeEventListener("DOMContentLoaded", readyListener);
    if (dropTimer !== undefined) {
      clearTimeout(dropTimer);
      dropTimer = undefined;
    }
    for (const waiting of pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new AtomsDbError("DB_TIMEOUT", "数据请求已取消"));
    }
    pending.clear();
    console.error = originalError;
    console.warn = originalWarn;
    holder.__atomsBridgeCleanup = undefined;
  };
  holder.__atomsBridgeCleanup = cleanup;
  return cleanup;
}
