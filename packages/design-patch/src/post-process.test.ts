import { describe, expect, it } from "vitest";
import {
  classify,
  extractHtml,
  extractMeta,
  normalizeManifest,
  postProcess,
  readManifestCollections,
  staticScan,
  validateHtml,
} from "./index";

const BARE = `<!doctype html>
<html><head><title>周末市集</title></head><body><h1>周末市集</h1><button>报名</button><a href="/x">链接</a><a>无链接</a></body></html>`;

describe("extractHtml", () => {
  it("takes the longest html block, with or without a language tag", () => {
    const text = "说明\n```html\n<html><body>一</body></html>\n```\n```\n<!doctype html><html><body>长一点的</body></html>\n```";
    expect(extractHtml(text)).toContain("长一点的");
    expect(extractHtml("```HTML\n<HTML><body>x</body></HTML>\n```")).toContain("x");
    expect(extractHtml("no code")).toBeNull();
    expect(extractHtml("```js\nconsole.log(1)\n```")).toBeNull();
  });
});

describe("validateHtml", () => {
  it("requires html tags and plain parsing", () => {
    expect(validateHtml(BARE).ok).toBe(true);
    expect(validateHtml("<html><body>x</body>").ok).toBe(false);
    expect(validateHtml("<html><body>x</body></html> trailing").ok).toBe(false);
    expect(validateHtml("<html><body>x</body></html>  \n").ok).toBe(true);
    expect(validateHtml(`<html><head></head><body><div attr=></div></body></html>`).ok).toBe(false);
    expect(validateHtml(`<html><head></head><body>${"x".repeat(49 * 1024)}</body></html>`).ok).toBe(false);
    expect(validateHtml(`<html><head></head><body>${"\n".repeat(8001)}</body></html>`).ok).toBe(false);
  });
});

describe("postProcess", () => {
  it("adds viewport, missing tokens and fids, and is idempotent", () => {
    const once = postProcess(BARE);
    expect(once.html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(once.html).toContain('<style id="atoms-tokens">');
    expect(once.html).toContain("--primary:#6C5CE7");
    expect(once.html).toMatch(/<button data-fid="el-[0-9a-f]{4}">/);
    expect(once.html).toMatch(/<h1 data-fid="el-[0-9a-f]{4}">/);
    expect(once.html).not.toMatch(/<a(?![^>]*href) data-fid=/);
    expect(once.html).toMatch(/<a href="\/x" data-fid="el-[0-9a-f]{4}">/);
    expect(postProcess(once.html).html).toBe(once.html);
  });

  it("does not overwrite existing tokens, viewport or fids", () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=390"><style>:root{--primary:#ff0000}</style></head><body><button data-fid="mine">x</button></body></html>`;
    const result = postProcess(html);
    expect(result.html).toContain('content="width=390"');
    expect(result.html).toContain("--primary:#ff0000");
    expect(result.html).not.toContain("--primary:#6C5CE7");
    expect(result.html).toContain('data-fid="mine"');
    expect(result.html).toContain("--bg:#FFFFFF");
    expect(postProcess(result.html).html).toBe(result.html);
  });

  it("appends -2 when a generated fid collides", () => {
    const html = `<!doctype html><html><head></head><body><button data-fid="el-0000">x</button><button>y</button></body></html>`;
    const once = postProcess(html).html;
    expect(once.match(/data-fid="el-/g)?.length).toBe(2);
    expect(once).toMatch(/data-fid="el-[0-9a-f]{4}"/);
  });
});

describe("normalizeManifest", () => {
  it("merges declared and literal collections and normalizes defaults", () => {
    const html = `<!doctype html><html><head><script type="application/json" id="atoms-backend">{"collections":{"bookings":{"unique":[["slot","phone"]],"maxRows":100}}}</script></head><body><script>const a=atoms.db.collection('votes'); const b=atoms.db.collection('bookings'); const c=atoms.db.collection('x' + y);</script></body></html>`;
    const result = normalizeManifest(html);
    expect(result.collections.map((item) => item.name)).toEqual(["bookings", "votes"]);
    expect(result.collections[0]).toEqual({ name: "bookings", unique: [["slot", "phone"]], maxRows: 100 });
    expect(result.collections[1]).toEqual({ name: "votes", unique: [], maxRows: 500 });
    expect(result.html).toContain('<script type="application/json" id="atoms-backend">');
    expect(readManifestCollections(result.html)).toEqual(result.collections);
    expect(normalizeManifest(result.html).html).toBe(result.html);
  });

  it("drops invalid unique fields, truncates over 8 collections and records notes", () => {
    const many = Array.from({ length: 10 }, (_, index) => `atoms.db.collection('c${index}')`).join(";");
    const html = `<html><head><script type="application/json" id="atoms-backend">{"collections":{"bookings":{"unique":[["a.b"],["id"],["ok"],["a","b","c","d","e"]],"maxRows":0}}}</script></head><body><script>${many}</script></body></html>`;
    const result = normalizeManifest(html);
    expect(result.collections).toHaveLength(8);
    expect(result.collections[0]).toEqual({ name: "bookings", unique: [["ok"]], maxRows: 500 });
    expect(result.notes.join("\n")).toContain("已截断");
    expect(result.notes.join("\n")).toContain("unique");
  });

  it("rebuilds invalid JSON and removes the script when there are no collections", () => {
    const html = `<html><head><script type="application/json" id="atoms-backend">{bad</script></head><body><script>atoms.db.collection('notes')</script></body></html>`;
    expect(normalizeManifest(html).collections.map((item) => item.name)).toEqual(["notes"]);
    const empty = `<html><head><script type="application/json" id="atoms-backend">{"collections":{}}</script></head><body>hi</body></html>`;
    const removed = normalizeManifest(empty);
    expect(removed.collections).toEqual([]);
    expect(removed.html).not.toContain("atoms-backend");
  });
});

describe("extractMeta and staticScan", () => {
  it("extracts title fallback, pages, accent and counts", () => {
    const html = `<!doctype html><html><head><style>:root{--primary:#abc}</style></head><body><h1>标题</h1><section data-page="一"></section><section data-page="二"></section></body></html>`;
    const meta = extractMeta(html);
    expect(meta.title).toBe("标题");
    expect(meta.pages).toEqual([
      { name: "一", index: 0 },
      { name: "二", index: 1 },
    ]);
    expect(meta.accent).toBe("#aabbcc");
    expect(meta.path).toBe("generate");
    expect(meta.bytes).toBe(new TextEncoder().encode(html).length);
    expect(meta.lines).toBe(html.split("\n").length);
    const rgb = extractMeta(html.replace("#abc", "rgb(255, 0, 0)"));
    expect(rgb.accent).toBe("#ff0000");
    const hsl = extractMeta(html.replace("#abc", "hsl(0 0% 0%)"));
    expect(hsl.accent).toBe("#6C5CE7");
    expect(extractMeta(html, { path: "patch", patchNotes: ["x"] }).patchNotes).toEqual(["x"]);
  });

  it("reports all four warning classes without blocking", () => {
    const html = `<html><head><link rel="stylesheet" href="https://x/a.css"></head><body><script>fetch('/x'); localStorage.setItem('a','b'); alert(1);</script></body></html>`;
    const codes = staticScan(html).warnings.map((warning) => warning.code);
    expect(codes).toEqual(["EXTERNAL_RESOURCE", "NETWORK_CALL", "STORAGE_API", "DIALOG_API"]);
    expect(staticScan(BARE).warnings).toEqual([]);
  });

  it("classifies patch over html and falls back when patch JSON is invalid", () => {
    const html = "```html\n<html><body>x</body></html>\n```";
    expect(classify(`<atoms-patch>[{"fid":"a","html":"<b data-fid=\\"a\\"></b>"}]</atoms-patch>`)).toBe("patch");
    expect(classify(`<atoms-patch>not-json</atoms-patch>\n${html}`)).toBe("html");
    expect(classify("just talking")).toBe("none");
  });
});
