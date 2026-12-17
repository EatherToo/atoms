import { describe, expect, it } from "vitest";
import {
  applyPatches,
  droppedFidsOf,
  parsePatches,
  scanFids,
  validateTargetedPatch,
} from "./index";
import type { AtomsPatch } from "./index";

const DOC = `<!doctype html><html><head><title>x</title></head><body>
<main data-fid="main"><h1 data-fid="title">旧标题</h1><button data-fid="cta">立即预订</button><p data-fid="note">说明</p></main>
</body></html>`;

describe("parsePatches", () => {
  it("parses one or several blocks and merges them", () => {
    const text = `<atoms-patch>
[{"fid":"cta","html":"<button data-fid=\\"cta\\">新</button>","note":"改按钮"}]
</atoms-patch>
说明
<atoms-patch>[{"fid":"title","html":"<h1 data-fid=\\"title\\">新标题</h1>","css":".x{color:red}"}]</atoms-patch>`;
    const patches = parsePatches(text);
    expect(patches).toHaveLength(2);
    expect(patches?.[0]).toMatchObject({ fid: "cta", note: "改按钮" });
    expect(patches?.[1]?.css).toBe(".x{color:red}");
  });

  it("tolerates trailing commas and single-quoted JSON strings", () => {
    const trailing = parsePatches(
      `<atoms-patch>[{"fid":"cta","html":"<button data-fid='cta'>新</button>",}]</atoms-patch>`,
    );
    expect(trailing?.[0]?.html).toBe("<button data-fid='cta'>新</button>");
    const single = parsePatches(`<atoms-patch>[{'fid':'cta','html':'<button data-fid="cta">新</button>'}]</atoms-patch>`);
    expect(single?.[0]?.fid).toBe("cta");
  });

  it("returns null for missing fields, bad types and over-limit arrays", () => {
    expect(parsePatches("no patch here")).toBeNull();
    expect(parsePatches("<atoms-patch>not json</atoms-patch>")).toBeNull();
    expect(parsePatches(`<atoms-patch>[{"fid":"cta"}]</atoms-patch>`)).toBeNull();
    expect(parsePatches(`<atoms-patch>[{"fid":"cta","html":123}]</atoms-patch>`)).toBeNull();
    const nine = Array.from({ length: 9 }, (_, index) => ({
      fid: `f${index}`,
      html: `<div data-fid="f${index}"></div>`,
    }));
    expect(parsePatches(`<atoms-patch>${JSON.stringify(nine)}</atoms-patch>`)).toBeNull();
    const huge = "x".repeat(9 * 1024);
    expect(parsePatches(`<atoms-patch>${JSON.stringify([{ fid: "a", html: huge }])}</atoms-patch>`)).toBeNull();
  });

  it("validates insert shapes", () => {
    expect(
      parsePatches(`<atoms-patch>[{"fid":"new","insert":{"after":"cta"},"html":"<p data-fid=\\"new\\">x</p>"}]</atoms-patch>`)?.[0]
        ?.insert,
    ).toEqual({ after: "cta" });
    expect(
      parsePatches(`<atoms-patch>[{"fid":"new","insert":{"into":"main","position":"append"},"html":"<p data-fid=\\"new\\">x</p>"}]</atoms-patch>`)?.[0]
        ?.insert,
    ).toEqual({ into: "main", position: "append" });
    expect(
      parsePatches(`<atoms-patch>[{"fid":"new","insert":{"into":"main"},"html":"<p data-fid=\\"new\\">x</p>"}]</atoms-patch>`),
    ).toBeNull();
  });
});

describe("applyPatches", () => {
  it("replaces only the target element and reports the count", () => {
    const patches: AtomsPatch[] = [
      { fid: "title", html: `<h1 data-fid="title">新标题</h1>`, note: "换标题" },
    ];
    const result = applyPatches(DOC, patches);
    expect(result.applied).toBe(1);
    expect(result.html).toBe(DOC.replace('<h1 data-fid="title">旧标题</h1>', '<h1 data-fid="title">新标题</h1>'));
  });

  it("applies multiple replacements in reverse offset order", () => {
    const result = applyPatches(DOC, [
      { fid: "title", html: `<h1 data-fid="title">A</h1>` },
      { fid: "cta", html: `<button data-fid="cta">B</button>` },
      { fid: "note", html: `<p data-fid="note">C</p>` },
    ]);
    expect(result.html).toContain('<h1 data-fid="title">A</h1>');
    expect(result.html).toContain('<button data-fid="cta">B</button>');
    expect(result.html).toContain('<p data-fid="note">C</p>');
    expect(scanFids(result.html)).toEqual(scanFids(DOC));
  });

  it("supports insert after / before / into append and prepend", () => {
    const after = applyPatches(DOC, [
      { fid: "added", insert: { after: "cta" }, html: `<span data-fid="added">加</span>` },
    ]).html;
    expect(after).toContain('<button data-fid="cta">立即预订</button><span data-fid="added">加</span>');

    const before = applyPatches(DOC, [
      { fid: "added", insert: { before: "cta" }, html: `<span data-fid="added">加</span>` },
    ]).html;
    expect(before).toContain('<span data-fid="added">加</span><button data-fid="cta">');

    const append = applyPatches(DOC, [
      { fid: "added", insert: { into: "main", position: "append" }, html: `<span data-fid="added">加</span>` },
    ]).html;
    expect(append).toMatch(/<span data-fid="added">加<\/span><\/main>/);

    const prepend = applyPatches(DOC, [
      { fid: "added", insert: { into: "main", position: "prepend" }, html: `<span data-fid="added">加</span>` },
    ]).html;
    expect(prepend).toMatch(/<main data-fid="main"><span data-fid="added">加<\/span><h1/);
  });

  it("allows dropSelf only to remove/replace the target fid", () => {
    const result = applyPatches(DOC, [
      { fid: "cta", dropSelf: true, html: `<div data-fid="replacement">已移除</div>` },
    ]);
    expect(result.html).toContain('<div data-fid="replacement">已移除</div>');
    expect(result.html).not.toContain('data-fid="cta"');
    expect(droppedFidsOf([{ fid: "cta", dropSelf: true, html: "<i></i>" }])).toEqual(["cta"]);
  });

  it("rejects missing targets, missing fid retention and unsafe fragments", () => {
    expect(() => applyPatches(DOC, [{ fid: "nope", html: `<b data-fid="nope">x</b>` }])).toThrow();
    expect(() => applyPatches(DOC, [{ fid: "cta", html: `<b data-fid="other">x</b>` }])).toThrow();
    expect(() => applyPatches(DOC, [{ fid: "cta", html: `<iframe data-fid="cta"></iframe>` }])).toThrow();
    expect(() => applyPatches(DOC, [{ fid: "cta", html: `<img data-fid="cta" src="https://x.test/a.png">` }])).toThrow();
    expect(() => applyPatches(DOC, [{ fid: "cta", html: `<script data-fid="cta">alert(1)</script>` }])).not.toThrow();
  });

  it("appends css to the design style block", () => {
    const result = applyPatches(DOC, [
      { fid: "cta", html: `<button data-fid="cta">x</button>`, css: ".btn{background:var(--primary)}" },
    ]);
    expect(result.html).toContain('<style id="atoms-design">.btn{background:var(--primary)}</style>');
    expect(result.html.indexOf("atoms-design")).toBeLessThan(result.html.indexOf("</head>"));
  });
});

describe("validateTargetedPatch", () => {
  it("allows changes inside the target subtree and rejects deleting outside fids", () => {
    const inside = applyPatches(DOC, [
      { fid: "main", html: `<main data-fid="main"><h1 data-fid="title">A</h1><button data-fid="cta">B</button></main>` },
    ]).html;
    // note 被 main 的子树替换掉仍属允许范围（main 之外没有变化），但目标 fid 必须保留
    expect(validateTargetedPatch(DOC, inside, ["main"]).ok).toBe(true);

    const outside = applyPatches(DOC, [{ fid: "title", html: `<h1 data-fid="title">A</h1>` }]).html;
    expect(validateTargetedPatch(DOC, outside, ["cta"]).ok).toBe(true);
    const broken = DOC.replace(`<p data-fid="note">说明</p>`, "");
    expect(validateTargetedPatch(DOC, broken, ["cta"])).toMatchObject({ ok: false });
  });

  it("rejects a missing target unless it was declared dropSelf", () => {
    const removed = DOC.replace(`<button data-fid="cta">立即预订</button>`, "");
    expect(validateTargetedPatch(DOC, removed, ["cta"]).ok).toBe(false);
    expect(validateTargetedPatch(DOC, removed, ["cta"], { droppedFids: ["cta"] }).ok).toBe(true);
  });

  it("allows added fids and rejects oversized growth or invalid HTML", () => {
    const added = applyPatches(DOC, [
      { fid: "added", insert: { after: "cta" }, html: `<span data-fid="added">x</span>` },
    ]).html;
    expect(validateTargetedPatch(DOC, added, ["cta"]).ok).toBe(true);
    const grown = DOC.replace("说明", "x".repeat(17 * 1024));
    expect(validateTargetedPatch(DOC, grown, ["note"]).ok).toBe(false);
    expect(validateTargetedPatch(DOC, "<html><body>x</html>", ["cta"]).ok).toBe(false);
  });
});
