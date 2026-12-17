import { describe, expect, it } from "vitest";
import { applyL1Patch, scanFids } from "./index";

const HEAD = `<head><title>x</title></head>`;
const DOC = `<!doctype html><html>${HEAD}<body><h1 data-fid="title">周末市集</h1><button data-fid="cta" class="btn">立即预订</button><p data-fid="desc">欢迎 <strong data-fid="strong">大家</strong></p><p data-fid="empty"></p></body></html>`;

describe("applyL1Patch · text", () => {
  it("replaces direct text and keeps markup untouched", () => {
    const result = applyL1Patch(DOC, { kind: "text", fid: "title", text: "新的标题" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.html).toContain('<h1 data-fid="title">新的标题</h1>');
    const before = scanFids(DOC);
    const after = scanFids(result.html);
    expect(after).toEqual(before);
  });

  it("preserves surrounding whitespace", () => {
    const html = `<html><head></head><body><h1 data-fid="title">\n  旧标题\n</h1></body></html>`;
    const result = applyL1Patch(html, { kind: "text", fid: "title", text: "新标题" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.html).toContain(">\n  新标题\n</h1>");
  });

  it("inserts text into an empty element and escapes markup characters", () => {
    const result = applyL1Patch(DOC, { kind: "text", fid: "empty", text: "<b>A&B</b>" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.html).toContain('<p data-fid="empty">&lt;b&gt;A&amp;B&lt;/b&gt;</p>');
  });

  it("replaces the first text node and clears extras", () => {
    const html = `<html><head></head><body><p data-fid="p">一<!-- c -->二</p></body></html>`;
    const result = applyL1Patch(html, { kind: "text", fid: "p", text: "新" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.html).toContain('<p data-fid="p">新<!-- c --></p>');
  });

  it("rejects elements that contain child elements", () => {
    const result = applyL1Patch(DOC, { kind: "text", fid: "desc", text: "x" });
    expect(result).toEqual({ ok: false, reason: "该元素包含子元素" });
  });

  it("rejects an unknown fid", () => {
    expect(applyL1Patch(DOC, { kind: "text", fid: "nope", text: "x" }).ok).toBe(false);
  });
});

describe("applyL1Patch · style", () => {
  it("creates a design style block at the end of head", () => {
    const result = applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "color", value: "#FFFFFF" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.html).toContain('<style id="atoms-design">');
    expect(result.html).toMatch(/\[data-fid="cta"\]\{\s*color:\s*#FFFFFF !important;\s*\}/);
    expect(result.html.indexOf('id="atoms-design"')).toBeLessThan(result.html.indexOf("</head>"));
    expect(result.html.indexOf('id="atoms-design"')).toBeGreaterThan(result.html.indexOf("<title>"));
  });

  it("merges properties of the same fid and keeps earlier rules", () => {
    const once = applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "color", value: "#fff" });
    expect(once.ok).toBe(true);
    if (!once.ok) return;
    const twice = applyL1Patch(once.html, {
      kind: "style",
      fid: "cta",
      prop: "border-radius",
      value: "12px",
    });
    expect(twice.ok).toBe(true);
    if (!twice.ok) return;
    expect(twice.html.match(/\[data-fid="cta"\]/g)?.length).toBe(1);
    expect(twice.html).toContain("color: #fff !important;");
    expect(twice.html).toContain("border-radius: 12px !important;");
  });

  it("validates style values and props", () => {
    expect(applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "font-size", value: "14rem" }).ok).toBe(false);
    expect(applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "color", value: "red; } body{display:none" }).ok).toBe(false);
    expect(applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "font-weight", value: "600" }).ok).toBe(true);
    expect(applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "text-align", value: "center" }).ok).toBe(true);
    expect(applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "padding", value: "8px 12px" }).ok).toBe(true);
  });

  it("only changes bytes inside the injected design block", () => {
    const result = applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "color", value: "#fff" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const marker = '<style id="atoms-design">';
    expect(result.html.slice(0, result.html.indexOf(marker))).toBe(DOC.slice(0, DOC.indexOf("</head>")));
    expect(result.html.slice(result.html.indexOf("</style>") + "</style>".length)).toBe(
      DOC.slice(DOC.indexOf("</head>")),
    );
  });
});

describe("applyL1Patch · token", () => {
  it("upserts a contract token above element rules", () => {
    const styled = applyL1Patch(DOC, { kind: "style", fid: "cta", prop: "color", value: "#fff" });
    expect(styled.ok).toBe(true);
    if (!styled.ok) return;
    const token = applyL1Patch(styled.html, { kind: "token", name: "--primary", value: "#112233" });
    expect(token.ok).toBe(true);
    if (!token.ok) return;
    expect(token.html).toContain(":root{--primary:#112233}");
    expect(token.html.indexOf(":root{--primary:#112233}")).toBeLessThan(token.html.indexOf("[data-fid=\"cta\"]"));
  });

  it("rejects non-contract token names and bad values", () => {
    expect(applyL1Patch(DOC, { kind: "token", name: "--evil" as never, value: "#fff" }).ok).toBe(false);
    expect(applyL1Patch(DOC, { kind: "token", name: "--primary", value: "url(javascript:x)" }).ok).toBe(false);
    expect(applyL1Patch(DOC, { kind: "token", name: "--radius", value: "12px" }).ok).toBe(true);
  });
});
