import { describe, expect, it, vi } from "vitest";
import { postProcess } from "@atoms/design-patch";
import { processArtifact, type ArtifactInput } from "./artifact";

const BASE_RAW = `<!doctype html>
<html><head><title>演示</title></head><body>
<h1 data-fid="title">旧标题</h1>
<button data-fid="cta">立即预订</button>
<p data-fid="note">说明</p>
</body></html>`;
const BASE = postProcess(BASE_RAW).html;

const FULL = `<!doctype html>
<html><head><title>新应用</title></head><body>
<h1 data-fid="hero">你好</h1>
<button data-fid="go">开始</button>
<script>const c = atoms.db.collection('items');</script>
</body></html>`;

function input(text: string, overrides: Partial<ArtifactInput> = {}): ArtifactInput {
  return {
    text,
    baseHtml: null,
    mode: "build",
    ...overrides,
  };
}

describe("processArtifact · generate", () => {
  it("extracts, post-processes, extracts meta and commits the html path", async () => {
    const result = await processArtifact(input("说明\n```html\n" + FULL + "\n```"));
    expect(result.ok).toBe(true);
    if (!result.ok || result.kind !== "html") return;
    expect(result.source).toBe("generate");
    expect(result.label).toBe("生成");
    expect(result.meta.path).toBe("generate");
    expect(result.meta.title).toBe("新应用");
    expect(result.meta.collections.map((item) => item.name)).toEqual(["items"]);
    expect(result.html).toContain('<meta name="viewport"');
    expect(result.html).toContain('<script type="application/json" id="atoms-backend">');
  });

  it("rejects generated apps that invent atoms.connector APIs", async () => {
    const bad = FULL.replace(
      "const c = atoms.db.collection('items');",
      "const c = atoms.db.collection('items');\nconst connector = window.atoms?.connector;",
    );
    const retry = vi.fn().mockResolvedValue("```html\n" + FULL + "\n```");
    const result = await processArtifact(input("```html\n" + bad + "\n```", { retry }));
    expect(result.ok).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]![0]).toContain("atoms.ai.chat");
    expect(retry.mock.calls[0]![0]).toContain("Studio 预览");

    const stillBad = vi.fn().mockResolvedValue("```html\n" + bad + "\n```");
    const failed = await processArtifact(input("```html\n" + bad + "\n```", { retry: stillBad }));
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("connector API");
  });

  it("allows the documented atoms.ai.chat preview bridge", async () => {
    const withAi = FULL.replace(
      "const c = atoms.db.collection('items');",
      "const c = atoms.db.collection('items');\nconst reply = await atoms.ai.chat([{ role: 'user', content: 'hi' }]);",
    );
    const result = await processArtifact(input("```html\n" + withAi + "\n```"));
    expect(result.ok).toBe(true);
  });

  it("plan mode succeeds without touching the input", async () => {
    const retry = vi.fn();
    const result = await processArtifact(input("只输出计划文本", { mode: "plan", retry }));
    expect(result).toEqual({ ok: true, kind: "none" });
    expect(retry).not.toHaveBeenCalled();
  });

  it("retries exactly once with a fix instruction and fails if still invalid", async () => {
    const retry = vi.fn().mockResolvedValue("```html\n" + FULL + "\n```");
    const once = await processArtifact(input("我只会聊天", { retry }));
    expect(once.ok).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]![0]).toContain("没有完整的 HTML 代码块");

    const always = vi.fn().mockResolvedValue("仍然没有代码");
    const twice = await processArtifact(input("我只会聊天", { retry: always }));
    expect(twice.ok).toBe(false);
    expect(always).toHaveBeenCalledTimes(1);
    if (!twice.ok) expect(twice.error.code).toBeTruthy();
  });

  it("retries on HTML validation failure", async () => {
    const bad = "```html\n<html><body>缺尾巴</body>\n```";
    const retry = vi.fn().mockResolvedValue("```html\n" + FULL + "\n```");
    const result = await processArtifact(input(bad, { retry }));
    expect(result.ok).toBe(true);
    expect(retry.mock.calls[0]![0]).toContain("未通过校验");

    const fail = await processArtifact(input(bad, { retry: vi.fn().mockResolvedValue(bad) }));
    expect(fail.ok).toBe(false);
  });
});

describe("processArtifact · patch", () => {
  it("applies a patch and reports patch meta/notes without touching other bytes", async () => {
    const patch = `<atoms-patch>
[{"fid":"cta","html":"<button data-fid=\\"cta\\">新按钮</button>","note":"换按钮文案"}]
</atoms-patch>`;
    const result = await processArtifact(input(patch, { baseHtml: BASE, mode: "build" }));
    expect(result.ok).toBe(true);
    if (!result.ok || result.kind !== "html") return;
    expect(result.source).toBe("chat");
    expect(result.label).toBe("AI 修改");
    expect(result.meta.path).toBe("patch");
    expect(result.meta.patchNotes).toEqual(["换按钮文案"]);
    expect(result.html).toBe(BASE.replace('<button data-fid="cta">立即预订</button>', '<button data-fid="cta">新按钮</button>'));
  });

  it("rejects patches whose fid does not exist and retries", async () => {
    const bad = `<atoms-patch>[{"fid":"missing","html":"<b data-fid=\\"missing\\">x</b>"}]</atoms-patch>`;
    const retry = vi.fn().mockResolvedValue(
      `<atoms-patch>[{"fid":"cta","html":"<button data-fid=\\"cta\\">好</button>"}]</atoms-patch>`,
    );
    const ok = await processArtifact(input(bad, { baseHtml: BASE, retry }));
    expect(ok.ok).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]![0]).toContain("missing");

    const failed = await processArtifact(input(bad, { baseHtml: BASE, retry: vi.fn().mockResolvedValue(bad) }));
    expect(failed.ok).toBe(false);
  });

  it("rejects a patch that deletes fids outside the target subtree", async () => {
    const bad = `<atoms-patch>[{"fid":"cta","html":"<button data-fid=\\"cta\\">好</button>"},{"fid":"note","dropSelf":true,"html":"<i></i>"}]</atoms-patch>`;
    const retry = vi.fn().mockResolvedValue(bad);
    const result = await processArtifact(input(bad, { baseHtml: BASE, mode: "l2", targetFids: ["cta"], retry }));
    expect(result.ok).toBe(false);
    expect(retry).toHaveBeenCalled();
  });

  it("falls back to the html block when a patch can not be parsed", async () => {
    const text = `<atoms-patch>{not-json}</atoms-patch>\n\`\`\`html\n${FULL}\n\`\`\``;
    const result = await processArtifact(input(text, { baseHtml: BASE, mode: "l2", targetFids: ["cta"] }));
    // l2 full-file path still must protect fids outside the target subtree
    expect(result.ok).toBe(false);
  });

  it("uses the l2 label/source and validates targeted HTML when provided", async () => {
    const patch = `<atoms-patch>[{"fid":"cta","html":"<button data-fid=\\"cta\\">选日期</button>","note":"改成日期入口"}]</atoms-patch>`;
    const result = await processArtifact(
      input(patch, { baseHtml: BASE, mode: "l2", targetFids: ["cta"], label: "AI 编辑 · button" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.kind !== "html") return;
    expect(result.source).toBe("l2");
    expect(result.label).toBe("AI 编辑 · button");
    expect(result.meta.path).toBe("patch");
  });

  it("rejects >8 patches at parse time and marks output missing", async () => {
    const nine = Array.from({ length: 9 }, (_, index) => ({
      fid: "cta",
      html: `<button data-fid="cta">${index}</button>`,
    }));
    const result = await processArtifact(input(`<atoms-patch>${JSON.stringify(nine)}</atoms-patch>`, { baseHtml: BASE }));
    expect(result.ok).toBe(false);
  });
});
