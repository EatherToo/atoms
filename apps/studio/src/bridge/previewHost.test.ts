// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATOMS_HOST_SOURCE } from "@atoms/app-runtime/protocol";
import { getConsoleState, useConsoleStore } from "./consoleStore";
import { createPreviewHost } from "./previewHost";
import type { PreviewDbRequest, PreviewDbResponse } from "./previewDbHandler";
import type { PreviewAiRequest, PreviewAiResponse } from "./previewAiHandler";

const HTML = `<!doctype html><html><head><title>x</title></head><body><h1 data-fid="t">Hi</h1></body></html>`;

function makeIframe(): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  return iframe;
}

function fromApp(iframe: HTMLIFrameElement, data: Record<string, unknown>): void {
  window.dispatchEvent(
    new MessageEvent("message", { data: { source: "atoms-app", ...data }, source: iframe.contentWindow }),
  );
}

function selection() {
  return {
    type: "design:select",
    fid: "t",
    tag: "h1",
    label: "Hi",
    rect: { x: 1, y: 2, w: 30, h: 10 },
    text: "Hi",
    styles: {
      color: "rgb(0, 0, 0)",
      bg: "rgba(0, 0, 0, 0)",
      fontSize: "16px",
      fontWeight: "700",
      radius: "0px",
      textAlign: "left",
      paddingX: 0,
      paddingY: 0,
    },
    hasChildElements: false,
  };
}

beforeEach(() => {
  useConsoleStore.getState().clearAll();
  document.body.replaceChildren();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("previewHost", () => {
  it("mounts, renders composed preview html and routes design events only from its own iframe", () => {
    const hover = vi.fn();
    const select = vi.fn();
    const clear = vi.fn();
    const exitRequest = vi.fn();
    const host = createPreviewHost({ onDesignHover: hover, onDesignSelect: select, onDesignClear: clear, onDesignExitRequest: exitRequest });
    const iframe = makeIframe();
    host.mount(iframe, "p1", 1);
    host.render(HTML);
    expect(iframe.getAttribute("srcdoc")).toContain('id="atoms-bridge"');
    expect(iframe.getAttribute("srcdoc")).toContain("Content-Security-Policy");

    fromApp(iframe, { type: "design:hover", fid: "t", tag: "h1", label: "Hi", rect: { x: 1, y: 2, w: 30, h: 10 } });
    expect(hover).toHaveBeenCalledWith({ fid: "t", tag: "h1", label: "Hi", rect: { x: 1, y: 2, w: 30, h: 10 } });
    fromApp(iframe, selection());
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ fid: "t", hasChildElements: false }));
    fromApp(iframe, { type: "design:clear" });
    fromApp(iframe, { type: "design:exit-request" });
    expect(clear).toHaveBeenCalled();
    expect(exitRequest).toHaveBeenCalled();

    hover.mockClear();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { source: "atoms-app", type: "design:hover", fid: "t", tag: "h1", label: "Hi", rect: { x: 0, y: 0, w: 1, h: 1 } },
        source: window,
      }),
    );
    expect(hover).not.toHaveBeenCalled();
    host.dispose();
  });

  it("stores console messages, counts errors and clears on render", () => {
    const host = createPreviewHost();
    const iframe = makeIframe();
    host.mount(iframe, "p1", 1);
    host.render(HTML);
    fromApp(iframe, { type: "console", level: "warn", message: "careful", ts: 111 });
    fromApp(iframe, { type: "console", level: "error", message: "boom", ts: 222 });
    expect(getConsoleState("p1").errorCount).toBe(1);
    expect(getConsoleState("p1").entries).toHaveLength(2);
    host.render(HTML, 2);
    expect(getConsoleState("p1").entries).toEqual([]);
    host.dispose();
    expect(getConsoleState("p1").entries).toEqual([]);
  });

  it("sends host messages and re-applies design mode after ready", () => {
    const host = createPreviewHost();
    const iframe = makeIframe();
    const post = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    host.mount(iframe, "p1", 1);
    host.setDesignMode(true);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ source: ATOMS_HOST_SOURCE, type: "design:mode", on: true }), "*");
    host.navigate("定价");
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "nav", page: "定价" }), "*");
    post.mockClear();
    fromApp(iframe, { type: "ready" });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "design:mode", on: true }), "*");
    host.setDesignMode(false);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: "design:mode", on: false }), "*");
    host.dispose();
  });

  it("answers db:req from the host and ignores unknown senders", async () => {
    const handler = vi.fn(async (_projectId: string, req: PreviewDbRequest): Promise<PreviewDbResponse> => ({
      ok: true,
      data: [{ id: "r1", echo: req.method }],
    }));
    const host = createPreviewHost({ dbHandler: handler });
    const iframe = makeIframe();
    const post = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    host.mount(iframe, "p1", 1);
    fromApp(iframe, { type: "db:req", id: "1", method: "list", collection: "bookings", args: { query: {} } });
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ source: ATOMS_HOST_SOURCE, type: "db:res", id: "1", ok: true }),
        "*",
      ),
    );
    expect(handler.mock.calls[0]![0]).toBe("p1");
    expect(handler.mock.calls[0]![1]).toMatchObject({ method: "list", collection: "bookings" });

    post.mockClear();
    fromApp(iframe, { type: "db:req", id: "2", method: "list", collection: "bad collection", args: {} });
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "DB_VALIDATION" }) }),
        "*",
      ),
    );
    fromApp(iframe, { type: "db:req", id: "3", method: "list", collection: "bookings", args: { x: "y".repeat(17000) } });
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "DB_LIMIT" }) }),
        "*",
      ),
    );
    expect(handler).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it("routes ai:req to the ai handler and posts the reply", async () => {
    const aiHandler = vi.fn(
      async (_projectId: string, _request: PreviewAiRequest, _signal: AbortSignal): Promise<PreviewAiResponse> => ({
        ok: true,
        text: "你好呀",
      }),
    );
    const host = createPreviewHost({ aiHandler });
    const iframe = makeIframe();
    const post = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    host.mount(iframe, "p1", 1);
    fromApp(iframe, {
      type: "ai:req",
      id: "a1",
      messages: [{ role: "user", content: "你好" }],
    });
    await vi.waitFor(() => expect(aiHandler).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ source: ATOMS_HOST_SOURCE, type: "ai:res", id: "a1", ok: true, text: "你好呀" }),
        "*",
      ),
    );
    expect(aiHandler.mock.calls[0]![0]).toBe("p1");
    expect(aiHandler.mock.calls[0]![1].messages).toEqual([{ role: "user", content: "你好" }]);

    post.mockClear();
    aiHandler.mockResolvedValueOnce({ ok: false, error: { code: "AI_NOT_CONFIGURED", message: "尚未配置模型" } });
    fromApp(iframe, {
      type: "ai:req",
      id: "a2",
      messages: [{ role: "user", content: "再来一次" }],
    });
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          source: ATOMS_HOST_SOURCE,
          type: "ai:res",
          id: "a2",
          ok: false,
          error: { code: "AI_NOT_CONFIGURED", message: "尚未配置模型" },
        }),
        "*",
      ),
    );
    host.dispose();
  });

  it("aborts an in-flight ai request when the preview host is disposed", async () => {
    let signal: AbortSignal | undefined;
    const aiHandler = vi.fn(
      (_projectId: string, _request: PreviewAiRequest, requestSignal: AbortSignal) => {
        signal = requestSignal;
        return new Promise<PreviewAiResponse>(() => {});
      },
    );
    const host = createPreviewHost({ aiHandler });
    const iframe = makeIframe();
    host.mount(iframe, "p1", 1);
    fromApp(iframe, { type: "ai:req", id: "a1", messages: [{ role: "user", content: "你好" }] });
    await vi.waitFor(() => expect(signal).toBeDefined());
    host.dispose();
    expect(signal?.aborted).toBe(true);
  });

  it("fires a console error when the app is not ready within 5s", () => {
    vi.useFakeTimers();
    const host = createPreviewHost({ now: () => 999 });
    const iframe = makeIframe();
    host.mount(iframe, "p1", 1);
    host.render(HTML);
    vi.advanceTimersByTime(4999);
    expect(getConsoleState("p1").entries).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(getConsoleState("p1").entries[0]).toMatchObject({ level: "error", message: "应用未在 5s 内就绪", ts: 999 });
    fromApp(iframe, { type: "ready" });
    vi.advanceTimersByTime(5000);
    expect(getConsoleState("p1").entries).toHaveLength(1);
    host.dispose();
  });

  it("cleans up listener and console on dispose", () => {
    const select = vi.fn();
    const host = createPreviewHost({ onDesignSelect: select });
    const iframe = makeIframe();
    host.mount(iframe, "p1", 1);
    host.dispose();
    expect(host.mounted).toBe(false);
    fromApp(iframe, selection());
    expect(select).not.toHaveBeenCalled();
  });
});
