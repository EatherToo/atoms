import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./prompt";

describe("buildSystemPrompt", () => {
  const prompt = buildSystemPrompt({ mode: "build", hasCurrentApp: false });

  it("states the single-file 48KB budget", () => {
    expect(prompt).toContain("48KB");
    expect(prompt).toContain("单文件");
  });

  it("forbids network and dialog APIs", () => {
    for (const forbidden of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "alert", "confirm", "prompt"]) {
      expect(prompt).toContain(forbidden);
    }
  });

  it("documents the Studio-preview-only atoms.ai.chat bridge and its fallback", () => {
    expect(prompt).toContain("atoms.ai.chat(messages)");
    expect(prompt).toContain("Studio 预览");
    expect(prompt).toContain("发布后的页面没有这个接口");
    expect(prompt).toContain("AI_NOT_CONFIGURED");
  });

  it("requires data-fid and data-page markers", () => {
    expect(prompt).toContain("data-fid");
    expect(prompt).toContain("data-page");
  });

  it("documents the atoms.db contract with field name rules", () => {
    expect(prompt).toContain("atoms.db");
    expect(prompt).toContain("collection('bookings')");
    expect(prompt).toContain("atoms.db.inc");
    expect(prompt).toContain("createdAt");
  });

  it("declares the unique-constraint manifest and its error code", () => {
    expect(prompt).toContain("atoms-backend");
    expect(prompt).toContain("DB_UNIQUE");
  });

  it("asks for exactly one html block on the first turn", () => {
    expect(prompt).toContain("```html");
    expect(prompt).toContain("恰好一个");
  });

  it("never leaks a secret into the prompt", () => {
    expect(prompt).not.toMatch(/sk-[A-Za-z0-9]/);
  });
});

describe("buildSystemPrompt · modification turns", () => {
  const prompt = buildSystemPrompt({ mode: "build", hasCurrentApp: true });

  it("prefers the patch protocol over a full rewrite", () => {
    expect(prompt).toContain("<atoms-patch>");
    expect(prompt).toContain("优先");
  });

  it("keeps the full-file path as a fallback only", () => {
    expect(prompt).toContain("无法用 patch 表达");
  });

  it("requires preserving unrelated data-fid values", () => {
    expect(prompt).toContain("保留所有其它元素的 `data-fid` 不变");
  });
});

describe("buildSystemPrompt · l2", () => {
  it("restricts the change to the targeted fids", () => {
    const prompt = buildSystemPrompt({ mode: "l2", hasCurrentApp: true, targetFids: ["cta-book", "title"] });
    expect(prompt).toContain("cta-book");
    expect(prompt).toContain("title");
    expect(prompt).toContain("<atoms-patch>");
  });
});

describe("buildSystemPrompt · plan", () => {
  it("forbids both html and patch output", () => {
    const prompt = buildSystemPrompt({ mode: "plan", hasCurrentApp: false });
    expect(prompt).toContain("不输出");
    expect(prompt).toContain("不输出** HTML 代码块");
  });
});

describe("buildSystemPrompt · tools", () => {
  it("mentions the tool policy only when tools are available", () => {
    expect(buildSystemPrompt({ mode: "build", hasCurrentApp: false, hasTools: true })).toContain("工具");
    expect(buildSystemPrompt({ mode: "build", hasCurrentApp: false })).not.toContain("仅在需要真实数据");
  });
});
