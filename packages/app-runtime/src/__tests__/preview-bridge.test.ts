// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "parse5";
import { composePreviewHtml } from "../compose.js";
import { PREVIEW_BRIDGE_SOURCE } from "../shim-text.generated.js";

let post: any;

function installBridge(): void {
  new Function(PREVIEW_BRIDGE_SOURCE)();
}

function sent(): any[] {
  return post.mock.calls
    .map((call: any[]) => call[0])
    .filter((message: any) => message && message.source === "atoms-app");
}

function sendHost(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

function headInner(html: string): string {
  const document = parse(html, { sourceCodeLocationInfo: true }) as any;
  const htmlNode = document.childNodes.find((node: any) => node.tagName === "html");
  const head = htmlNode.childNodes.find((node: any) => node.tagName === "head");
  return html.slice(head.sourceCodeLocation.startTag.endOffset, head.sourceCodeLocation.endTag.startOffset);
}

beforeEach(() => {
  document.head.innerHTML = "<title>x</title>";
  document.body.innerHTML = "";
  delete (window as unknown as { atoms?: unknown }).atoms;
  post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
});

afterEach(() => {
  (window as unknown as { __atomsBridgeCleanup?: () => void }).__atomsBridgeCleanup?.();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as unknown as { atoms?: unknown }).atoms;
  document.head.innerHTML = "<title>x</title>";
  document.body.innerHTML = "";
});

describe("preview bridge bootstrap", () => {
  it("defines window.atoms.db and sends ready immediately when already loaded", () => {
    installBridge();
    const atoms = (window as unknown as { atoms: { db: any } }).atoms;
    expect(atoms.db.collection("notes")).toBeTruthy();
    expect(atoms.db.inc(2)).toEqual({ $inc: 2 });
    expect(atoms.db.inc(2, { min: 0 })).toEqual({ $inc: 2, $min: 0 });
    expect(sent().some((message) => message.type === "ready")).toBe(true);
  });

  it("waits for DOMContentLoaded when the document is still loading", () => {
    Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
    try {
      installBridge();
      expect(sent().some((message) => message.type === "ready")).toBe(false);
      document.dispatchEvent(new Event("DOMContentLoaded"));
      expect(sent().filter((message) => message.type === "ready")).toHaveLength(1);
    } finally {
      delete (document as unknown as { readyState?: unknown }).readyState;
    }
  });

  it("executes the bridge script embedded by composePreviewHtml", () => {
    const app =
      '<!doctype html><html><head><title>x</title></head><body><button data-fid="b">Hi</button></body></html>';
    const html = composePreviewHtml(app);
    document.head.innerHTML = headInner(html);
    document.body.innerHTML = '<button data-fid="b">Hi</button>';
    const script = document.getElementById("atoms-bridge");
    expect(script).toBeTruthy();
    new Function(script!.textContent ?? "")();
    const atoms = (window as unknown as { atoms: { db: any } }).atoms;
    expect(atoms.db.collection("notes")).toBeTruthy();
    expect(document.querySelector('meta[http-equiv="Content-Security-Policy"]')).toBeTruthy();
  });
});

describe("ai RPC", () => {
  it("sends ai:req and resolves atoms.ai.chat with the host reply", async () => {
    installBridge();
    post.mockClear();
    const chat = (window as unknown as { atoms: { ai: { chat: (messages: unknown[]) => Promise<string> } } }).atoms.ai.chat([
      { role: "system", content: "你是助手" },
      { role: "user", content: "你好" },
    ]);
    const request = sent().find((message) => message.type === "ai:req");
    expect(request).toMatchObject({
      source: "atoms-app",
      type: "ai:req",
      messages: [
        { role: "system", content: "你是助手" },
        { role: "user", content: "你好" },
      ],
    });
    expect(typeof request.id).toBe("string");
    sendHost({ source: "atoms-host", type: "ai:res", id: request.id, ok: true, text: "你好呀" });
    await expect(chat).resolves.toBe("你好呀");
  });

  it("rejects atoms.ai.chat with the host error code", async () => {
    installBridge();
    const chat = (window as unknown as { atoms: { ai: { chat: (messages: unknown[]) => Promise<string> } } }).atoms.ai.chat([
      { role: "user", content: "你好" },
    ]);
    const request = sent().find((message) => message.type === "ai:req");
    sendHost({
      source: "atoms-host",
      type: "ai:res",
      id: request.id,
      ok: false,
      error: { code: "AI_NOT_CONFIGURED", message: "尚未配置模型" },
    });
    await expect(chat).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED", message: "尚未配置模型" });
  });
});

describe("db RPC", () => {
  it("sends db:req with the documented args and resolves a matching db:res", async () => {
    installBridge();
    post.mockClear();
    const notes = (window as unknown as { atoms: { db: any } }).atoms.db.collection("notes");
    const inserted = notes.insert({ title: "x" });
    const requests = sent().filter((message) => message.type === "db:req");
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request).toMatchObject({
      source: "atoms-app",
      type: "db:req",
      method: "insert",
      collection: "notes",
      args: { record: { title: "x" } },
    });
    expect(typeof request.id).toBe("string");
    sendHost({
      source: "atoms-host",
      type: "db:res",
      id: request.id,
      ok: true,
      data: { id: "r1", title: "x", createdAt: "t", updatedAt: "t" },
    });
    await expect(inserted).resolves.toMatchObject({ id: "r1", title: "x" });
  });

  it("passes each method's args and resolves errors with the server code", async () => {
    installBridge();
    post.mockClear();
    const notes = (window as unknown as { atoms: { db: any } }).atoms.db.collection("notes");
    const cases: Array<[string, () => Promise<unknown>, Record<string, unknown>]> = [
      ["list", () => notes.list({ where: { a: 1 } }), { query: { where: { a: 1 } } }],
      ["get", () => notes.get("r1"), { id: "r1" }],
      ["count", () => notes.count({ a: 1 }), { where: { a: 1 } }],
      ["update", () => notes.update("r1", { a: 2 }), { id: "r1", patch: { a: 2 } }],
      ["remove", () => notes.remove("r1"), { id: "r1" }],
    ];
    for (const [method, run, args] of cases) {
      const promise = run();
      const request = sent().filter((message) => message.type === "db:req").at(-1);
      expect(request.method).toBe(method);
      expect(request.args).toEqual(args);
      sendHost({
        source: "atoms-host",
        type: "db:res",
        id: request.id,
        ok: false,
        error: { code: "DB_VALIDATION", message: "bad" },
      });
      await expect(promise).rejects.toMatchObject({ code: "DB_VALIDATION", message: "bad" });
    }

    const list = notes.list();
    const request = sent().filter((message) => message.type === "db:req").at(-1);
    sendHost({ source: "atoms-host", type: "db:res", id: request.id, ok: true, data: [] });
    await expect(list).resolves.toEqual([]);
  });

  it("rejects DB_TIMEOUT after 5s when no response arrives", async () => {
    vi.useFakeTimers();
    installBridge();
    post.mockClear();
    const notes = (window as unknown as { atoms: { db: any } }).atoms.db.collection("notes");
    const promise = notes.list();
    const assertion = expect(promise).rejects.toMatchObject({ code: "DB_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it("rejects DB_VALIDATION when args cannot be cloned by postMessage", async () => {
    post.mockImplementation(() => {
      throw new Error("DataCloneError");
    });
    installBridge();
    const notes = (window as unknown as { atoms: { db: any } }).atoms.db.collection("notes");
    await expect(notes.insert({ fn: () => 1 })).rejects.toMatchObject({ code: "DB_VALIDATION" });
  });

  it("answers ping with ready and ignores unknown db response ids", async () => {
    installBridge();
    post.mockClear();
    sendHost({ source: "atoms-host", type: "ping", id: "p1" });
    expect(sent().filter((message) => message.type === "ready").length).toBeGreaterThan(0);
    sendHost({ source: "atoms-host", type: "db:res", id: "unknown", ok: true, data: 1 });
    expect(sent().filter((message) => message.type === "db:req")).toEqual([]);
    sendHost({ source: "atoms-host", type: "db:res", id: "unknown", ok: false, error: { code: "X", message: "x" } });
  });
});

describe("design bridge", () => {
  function setupDom(): void {
    document.body.innerHTML = [
      '<section data-page="home">',
      '  <button data-fid="btn" style="color: rgb(1, 2, 3); background-color: rgb(4, 5, 6); font-size: 16px; font-weight: 700; border-radius: 4px; text-align: center; padding-left: 4px; padding-right: 8px; padding-top: 2px; padding-bottom: 6px;">',
      "    Buy <span>now</span>",
      "  </button>",
      '  <a data-fid="other">Other</a>',
      "</section>",
      '<div data-fid="empty"></div>',
    ].join("\n");
  }

  it("does not intercept clicks unless design mode is on", () => {
    setupDom();
    installBridge();
    const button = document.querySelector("[data-fid='btn']")!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("throttles and dedupes hover, and reports fid/tag/label/rect", () => {
    setupDom();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    installBridge();
    post.mockClear();
    sendHost({ source: "atoms-host", type: "design:mode", on: true });
    const button = document.querySelector("[data-fid='btn']")!;
    const other = document.querySelector("[data-fid='other']")!;
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    const hovers = () => sent().filter((message) => message.type === "design:hover");
    expect(hovers()).toHaveLength(1);
    expect(hovers()[0]).toMatchObject({
      fid: "btn",
      tag: "button",
      label: "Buy now",
      rect: { x: 0, y: 0, w: 0, h: 0 },
    });

    other.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hovers()).toHaveLength(1);
    now += 60;
    other.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hovers()).toHaveLength(2);
    expect(hovers()[1].fid).toBe("other");
    now += 60;
    other.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hovers()).toHaveLength(2);
    now += 60;
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hovers()).toHaveLength(3);
  });

  it("blocks clicks and sends the full design:select payload", () => {
    setupDom();
    installBridge();
    post.mockClear();
    sendHost({ source: "atoms-host", type: "design:mode", on: true });
    const button = document.querySelector("[data-fid='btn']")!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const selects = sent().filter((message) => message.type === "design:select");
    expect(selects).toHaveLength(1);
    const payload = selects[0];
    expect(payload).toMatchObject({
      fid: "btn",
      tag: "button",
      label: "Buy now",
      text: "Buy now",
      hasChildElements: true,
      page: "Buy now Other",
      rect: { x: 0, y: 0, w: 0, h: 0 },
    });
    expect(Object.keys(payload.styles).sort()).toEqual(
      [
        "bg",
        "color",
        "fontSize",
        "fontWeight",
        "paddingX",
        "paddingY",
        "radius",
        "textAlign",
      ].sort(),
    );
    expect(payload.styles.paddingX).toBe(12);
    expect(payload.styles.paddingY).toBe(8);
    expect(payload.styles.fontSize).toBe("16px");
    expect(payload.styles.bg).toBeTruthy();
  });

  it("highlights a childless element with hasChildElements false", () => {
    setupDom();
    installBridge();
    post.mockClear();
    sendHost({ source: "atoms-host", type: "design:mode", on: true });
    document.querySelector("[data-fid='empty']")!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    const payload = sent().find((message) => message.type === "design:select");
    expect(payload.hasChildElements).toBe(false);
  });

  it("clears selection on blank click and scroll, and requests exit on Escape", () => {
    setupDom();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    installBridge();
    post.mockClear();
    sendHost({ source: "atoms-host", type: "design:mode", on: true });
    document.body.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(sent().filter((message) => message.type === "design:clear")).toHaveLength(1);
    window.dispatchEvent(new Event("scroll"));
    expect(sent().filter((message) => message.type === "design:clear")).toHaveLength(2);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sent().filter((message) => message.type === "design:exit-request")).toHaveLength(1);
  });

  it("handles design:mode off, design:exit and nav", () => {
    setupDom();
    installBridge();
    post.mockClear();
    const page = document.createElement("div");
    page.setAttribute("data-page", "p2");
    page.textContent = "Page 2";
    const scroll = vi.fn();
    (page as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll;
    document.body.appendChild(page);
    sendHost({ source: "atoms-host", type: "nav", page: "p2" });
    expect(scroll).toHaveBeenCalledWith({ behavior: "smooth" });

    sendHost({ source: "atoms-host", type: "design:mode", on: true });
    sendHost({ source: "atoms-host", type: "design:exit" });
    const button = document.querySelector("[data-fid='btn']")!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    button.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(sent().filter((message) => message.type === "design:hover")).toHaveLength(0);
  });
});

describe("console capture", () => {
  it("wraps console.warn/error, keeps the original calls, and sends console messages", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    installBridge();
    post.mockClear();
    console.error("boom", { a: 1 });
    expect(errorSpy).toHaveBeenCalledWith("boom", { a: 1 });
    console.warn("careful");
    expect(warnSpy).toHaveBeenCalledWith("careful");
    const messages = sent().filter((message) => message.type === "console");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ level: "error", message: 'boom {"a":1}' });
    expect(typeof messages[0].ts).toBe("number");
    expect(messages[1]).toMatchObject({ level: "warn", message: "careful" });
  });

  it("captures window error and unhandledrejection events and truncates to 500 chars", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    installBridge();
    post.mockClear();
    const error = new Event("error");
    Object.assign(error, { message: "oops", filename: "f.js", lineno: 2, colno: 3 });
    window.dispatchEvent(error);
    const rejection = new Event("unhandledrejection");
    Object.assign(rejection, { reason: new Error("bad") });
    window.dispatchEvent(rejection);
    console.error("x".repeat(700));
    const messages = sent().filter((message) => message.type === "console");
    expect(messages[0]).toMatchObject({ level: "error", message: "oops (f.js:2:3)" });
    expect(messages[1]).toMatchObject({ level: "error", message: "Unhandled: bad" });
    expect(messages[2].message).toHaveLength(500);
  });

  it("rate limits console traffic to 20 messages per second and reports dropped counts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    installBridge();
    post.mockClear();
    for (let index = 0; index < 25; index++) console.error(`message-${index}`);
    expect(errorSpy).toHaveBeenCalledTimes(25);
    let messages = sent().filter((message) => message.type === "console");
    expect(messages).toHaveLength(20);
    expect(messages[0].message).toBe("message-0");
    await vi.advanceTimersByTimeAsync(1000);
    messages = sent().filter((message) => message.type === "console");
    expect(messages).toHaveLength(21);
    expect(messages[20]).toMatchObject({
      level: "warn",
      message: "console 消息过多，已丢弃 5 条",
    });

    for (let index = 0; index < 20; index++) console.error(`next-${index}`);
    const nextWindow = sent()
      .filter((message) => message.type === "console")
      .filter((message) => String(message.message).startsWith("next-"));
    expect(nextWindow).toHaveLength(20);
  });

  it("restores console on cleanup", () => {
    const error = console.error;
    const warn = console.warn;
    installBridge();
    expect(console.error).not.toBe(error);
    (window as unknown as { __atomsBridgeCleanup?: () => void }).__atomsBridgeCleanup?.();
    expect(console.error).toBe(error);
    expect(console.warn).toBe(warn);
    delete (window as unknown as { __atomsBridgeCleanup?: () => void }).__atomsBridgeCleanup;
  });
});
