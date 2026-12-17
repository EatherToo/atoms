import { describe, expect, it } from "vitest";
import { buildElementMap, scanFids, subtreeFids } from "./index";

const DOC = `<!doctype html>
<html><head><title>演示</title></head><body>
<section data-page="预约表单">
  <h1 data-fid="title">周末市集</h1>
  <button data-fid="cta" class="btn">立即预订</button>
  <p data-fid="desc">欢迎 <strong data-fid="desc-strong">大家</strong></p>
  <label data-fid="label-name">姓名<input data-fid="name" /></label>
</section>
</body></html>`;

describe("element map", () => {
  it("indexes fids with tag, text, page, parent and subtree", () => {
    const map = buildElementMap(DOC);
    expect([...map.keys()]).toEqual(["title", "cta", "desc", "desc-strong", "label-name", "name"]);
    expect(map.get("cta")).toMatchObject({
      fid: "cta",
      tag: "button",
      text: "立即预订",
      hasElementChildren: false,
      page: "预约表单",
    });
    expect(map.get("desc")?.hasElementChildren).toBe(true);
    expect(map.get("desc")?.childFids).toEqual(["desc-strong"]);
    expect(map.get("desc-strong")?.parentFid).toBe("desc");
    expect(map.get("name")?.parentFid).toBe("label-name");
    expect(map.get("cta")!.end).toBeGreaterThan(map.get("cta")!.start);
    expect(DOC.slice(map.get("cta")!.start, map.get("cta")!.end)).toBe(
      '<button data-fid="cta" class="btn">立即预订</button>',
    );
    expect(subtreeFids(map, "desc")).toEqual(new Set(["desc", "desc-strong"]));
    expect(subtreeFids(map, "cta")).toEqual(new Set(["cta"]));
  });

  it("keeps the first occurrence when data-fid repeats", () => {
    const html = `<html><head></head><body><button data-fid="dup">一</button><div data-fid="dup">二</div></body></html>`;
    const map = buildElementMap(html);
    expect(map.get("dup")?.tag).toBe("button");
    expect(scanFids(html).size).toBe(1);
  });

  it("handles void and self-closing elements without leaving the document", () => {
    const html = `<html><head></head><body><img data-fid="pic" src="data:image/png;base64,AA" /><input data-fid="field"></body></html>`;
    const map = buildElementMap(html);
    expect(html.slice(map.get("pic")!.start, map.get("pic")!.end)).toBe(
      '<img data-fid="pic" src="data:image/png;base64,AA" />',
    );
    expect(html.slice(map.get("field")!.start, map.get("field")!.end)).toBe('<input data-fid="field">');
  });

  it("scans fids in a 48KB document quickly", () => {
    const rows = Array.from({ length: 250 }, (_, index) => `<p data-fid="row-${index}">row ${index}</p>`).join("");
    const html = `<html><head></head><body>${rows}</body></html>`;
    expect(new TextEncoder().encode(html).length).toBeLessThan(48 * 1024);
    const started = performance.now();
    const map = buildElementMap(html);
    const elapsed = performance.now() - started;
    expect(map.size).toBe(250);
    expect(elapsed).toBeLessThan(100);
  });
});
