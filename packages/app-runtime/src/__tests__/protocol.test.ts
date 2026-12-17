import { describe, expect, it } from "vitest";
import {
  CSP_BASE,
  CSP_EXPORT,
  CSP_PREVIEW,
  CSP_PUBLISH,
  CSP_PUBLISH_HEADER,
  isAiReqMessage,
  isAiResMessage,
  isAtomsAppMessage,
  isAtomsHostMessage,
  isAtomsMessage,
  isDbMethod,
  isDbReqMessage,
  isDbResMessage,
  type AtomsAppMessage,
  type AtomsHostMessage,
} from "../protocol.js";

const rect = { x: 1, y: 2, w: 30, h: 40 };
const styles = {
  color: "rgb(1, 2, 3)",
  bg: "rgba(0, 0, 0, 0)",
  fontSize: "16px",
  fontWeight: "400",
  radius: "4px",
  textAlign: "left",
  paddingX: 8,
  paddingY: 4,
};

describe("CSP constants", () => {
  it("keeps one shared base and only differs in connect-src", () => {
    expect(CSP_BASE).toContain("default-src 'none'");
    expect(CSP_BASE).toContain("style-src 'unsafe-inline'");
    expect(CSP_BASE).toContain("script-src 'unsafe-inline'");
    expect(CSP_BASE).toContain("img-src data: blob:");
    expect(CSP_BASE).toContain("font-src data:");
    expect(CSP_BASE).toContain("form-action 'none'");
    expect(CSP_BASE).toContain("base-uri 'none'");
    expect(CSP_BASE).not.toContain("connect-src");
    expect(CSP_PREVIEW).toBe(`${CSP_BASE}; connect-src 'none'`);
    expect(CSP_EXPORT).toBe(`${CSP_BASE}; connect-src 'none'`);
    expect(CSP_PUBLISH).toBe(`${CSP_BASE}; connect-src 'self'`);
    expect(CSP_EXPORT).toBe(CSP_PREVIEW);
    expect(CSP_PREVIEW.replace("connect-src 'none'", "connect-src 'self'")).toBe(CSP_PUBLISH);
    expect(CSP_PUBLISH_HEADER).toBe(`${CSP_PUBLISH}; frame-ancestors 'none'`);
  });
});

describe("db message guards", () => {
  it("recognises db methods and db requests", () => {
    for (const method of ["list", "get", "count", "insert", "update", "remove"]) {
      expect(isDbMethod(method)).toBe(true);
    }
    for (const method of ["", "delete", "LIST", null, 1]) expect(isDbMethod(method)).toBe(false);

    const valid = {
      source: "atoms-app",
      type: "db:req",
      id: "req-1",
      method: "insert",
      collection: "bookings",
      args: { record: { name: "Ada" } },
    };
    expect(isDbReqMessage(valid)).toBe(true);
    expect(isAtomsAppMessage(valid)).toBe(true);
    expect(isAtomsMessage(valid)).toBe(true);
    expect(isDbReqMessage({ ...valid, method: "nope" })).toBe(false);
    expect(isDbReqMessage({ ...valid, args: null })).toBe(false);
    expect(isDbReqMessage({ ...valid, args: [] })).toBe(false);
    expect(isDbReqMessage({ ...valid, id: 1 })).toBe(false);
    expect(isDbReqMessage({ ...valid, source: "atoms-host" })).toBe(false);
    expect(isDbReqMessage({ ...valid, collection: undefined })).toBe(false);
  });

  it("recognises both db response shapes", () => {
    expect(isDbResMessage({ source: "atoms-host", type: "db:res", id: "a", ok: true, data: [] })).toBe(true);
    expect(isDbResMessage({ source: "atoms-host", type: "db:res", id: "a", ok: true })).toBe(true);
    expect(
      isDbResMessage({
        source: "atoms-host",
        type: "db:res",
        id: "a",
        ok: false,
        error: { code: "DB_UNIQUE", message: "duplicate" },
      }),
    ).toBe(true);
    expect(isDbResMessage({ source: "atoms-host", type: "db:res", id: "a", ok: "true" })).toBe(false);
    expect(isDbResMessage({ source: "atoms-host", type: "db:res", id: "a", ok: false })).toBe(false);
    expect(isDbResMessage({ source: "atoms-host", type: "db:res", id: "a", ok: false, error: {} })).toBe(false);
  });

  it("recognises all app to host message types", () => {
    const messages: AtomsAppMessage[] = [
      { source: "atoms-app", type: "ready" },
      { source: "atoms-app", type: "design:hover", fid: "f1", tag: "button", label: "Go", rect },
      {
        source: "atoms-app",
        type: "design:select",
        fid: "f1",
        tag: "button",
        label: "Go",
        rect,
        text: "Go now",
        styles,
        hasChildElements: false,
        page: "Home",
      },
      { source: "atoms-app", type: "design:clear" },
      { source: "atoms-app", type: "design:exit-request" },
      { source: "atoms-app", type: "console", level: "error", message: "boom", ts: 1 },
      { source: "atoms-app", type: "db:req", id: "1", method: "list", collection: "notes", args: {} },
    ];
    for (const message of messages) {
      expect(isAtomsAppMessage(message)).toBe(true);
      expect(isAtomsHostMessage(message)).toBe(false);
    }
    expect(isAtomsAppMessage({ ...messages[0], source: "atoms-host" })).toBe(false);
    expect(isAtomsAppMessage({ source: "atoms-app", type: "unknown" })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[1], rect: { x: 0, y: 0, w: "10", h: 1 } })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[1], fid: 3 })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[2], styles: { ...styles, paddingX: "8" } })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[2], hasChildElements: "no" })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[5], level: "log" })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[5], ts: Number.NaN })).toBe(false);
    expect(isAtomsAppMessage({ ...messages[2], page: undefined })).toBe(true);
  });

  it("recognises all host to app message types", () => {
    const messages: AtomsHostMessage[] = [
      { source: "atoms-host", type: "design:mode", on: true },
      { source: "atoms-host", type: "design:exit" },
      { source: "atoms-host", type: "nav", page: "home" },
      { source: "atoms-host", type: "db:res", id: "1", ok: true, data: null },
      { source: "atoms-host", type: "ping", id: "p1" },
    ];
    for (const message of messages) {
      expect(isAtomsHostMessage(message)).toBe(true);
      expect(isAtomsAppMessage(message)).toBe(false);
    }
    expect(isAtomsHostMessage({ ...messages[0], on: "yes" })).toBe(false);
    expect(isAtomsHostMessage({ ...messages[2], page: 2 })).toBe(false);
    expect(isAtomsHostMessage({ ...messages[4], id: 1 })).toBe(false);
    expect(isAtomsHostMessage(null)).toBe(false);
    expect(isAtomsHostMessage([])).toBe(false);
    expect(isAtomsMessage({ source: "other", type: "ready" })).toBe(false);
  });

  it("guards ai:req and ai:res message shapes", () => {
    const request = {
      source: "atoms-app",
      type: "ai:req",
      id: "a1",
      messages: [
        { role: "system", content: "你是助手" },
        { role: "user", content: "你好" },
      ],
    };
    expect(isAiReqMessage(request)).toBe(true);
    expect(isAtomsAppMessage(request)).toBe(true);
    expect(isAtomsHostMessage(request)).toBe(false);
    expect(isAiReqMessage({ ...request, messages: [] })).toBe(false);
    expect(isAiReqMessage({ ...request, messages: [{ role: "tool", content: "x" }] })).toBe(false);
    expect(isAiReqMessage({ ...request, messages: [{ role: "user", content: 1 }] })).toBe(false);
    expect(isAiReqMessage({ ...request, id: 1 })).toBe(false);

    const reply = { source: "atoms-host", type: "ai:res", id: "a1", ok: true, text: "你好呀" };
    expect(isAiResMessage(reply)).toBe(true);
    expect(isAtomsHostMessage(reply)).toBe(true);
    expect(isAtomsAppMessage(reply)).toBe(false);
    expect(isAiResMessage({ ...reply, text: 1 })).toBe(false);
    expect(
      isAiResMessage({ source: "atoms-host", type: "ai:res", id: "a1", ok: false, error: { code: "AI_TIMEOUT", message: "超时" } }),
    ).toBe(true);
    expect(isAiResMessage({ ...reply, ok: false, error: {} })).toBe(false);
  });

  it("allows extra fields for forward compatibility", () => {
    expect(isAtomsHostMessage({ source: "atoms-host", type: "design:exit", extra: 1 })).toBe(true);
    expect(isAtomsAppMessage({ source: "atoms-app", type: "ready", extra: 1 })).toBe(true);
  });
});
