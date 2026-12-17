import { describe, expect, it } from "vitest";
import { buildL2Request, mapRect, placePanel } from "./designBridge";

const HTML = `<!doctype html><html><head><style>
:root{--primary:#6C5CE7}
.btn{background:var(--primary);color:white}
.other{display:none}
[data-fid="cta"]{border-radius:8px}
.btn:hover{opacity:.8}
</style></head><body><main data-fid="main"><button data-fid="cta" class="btn">立即预订</button><p data-fid="note">说明</p></main></body></html>`;

describe("buildL2Request", () => {
  it("assembles targeted context with outerHTML, parent, CSS and child fids", () => {
    const { prompt, targetFids } = buildL2Request(HTML, { targetFid: "cta", instruction: "改成日期选择" });
    expect(targetFids).toEqual(["cta"]);
    expect(prompt).toContain("目标元素 fid：cta");
    expect(prompt).toContain('<button data-fid="cta" class="btn">立即预订</button>');
    expect(prompt).toContain('<main data-fid="main">');
    expect(prompt).toContain(".btn{background:var(--primary);color:white}");
    expect(prompt).toContain('[data-fid="cta"]{border-radius:8px}');
    expect(prompt).not.toContain(".other{display:none}");
    expect(prompt).toContain("用户要求：改成日期选择");
    expect(prompt).toContain("请只输出一个 <atoms-patch> 块");
  });

  it("lists subtree fids and caps oversized context blocks", () => {
    const longText = "x".repeat(4000);
    const html = `<!doctype html><html><head><style>.btn{color:red}</style></head><body><div data-fid="wrap" class="btn"><button data-fid="cta" class="btn">${longText}</button><span data-fid="child">a</span></div></body></html>`;
    const { prompt } = buildL2Request(html, { targetFid: "cta", instruction: "更醒目" });
    expect(prompt).toContain("…（已截断）");
    expect(prompt.length).toBeLessThan(longText.length);
    const withChild = buildL2Request(
      `<!doctype html><html><head></head><body><div data-fid="card"><button data-fid="cta">x</button><span data-fid="child">a</span></div></body></html>`,
      { targetFid: "card", instruction: "改" },
    );
    expect(withChild.prompt).toContain("cta, child");
  });

  it("handles a missing target gracefully", () => {
    const { prompt } = buildL2Request(HTML, { targetFid: "missing", instruction: "x" });
    expect(prompt).toContain("（元素不存在）");
  });
});

describe("geometry helpers", () => {
  it("maps iframe-local rects to host coordinates and supports scale", () => {
    expect(mapRect({ left: 100, top: 50 }, { x: 10, y: 20, w: 30, h: 40 })).toEqual({
      x: 110,
      y: 70,
      w: 30,
      h: 40,
    });
    expect(mapRect({ left: 100, top: 50 }, { x: 10, y: 20, w: 30, h: 40 }, 2)).toEqual({
      x: 105,
      y: 60,
      w: 15,
      h: 20,
    });
  });

  it("flips the panel left when there is no room and clamps vertically", () => {
    const canvas = { left: 0, top: 0, width: 800, height: 600 };
    expect(placePanel({ x: 100, y: 100, w: 100, h: 40 }, canvas, { width: 288, height: 360 })).toEqual({
      left: 212,
      top: 100,
    });
    const flipped = placePanel({ x: 650, y: 500, w: 100, h: 40 }, canvas, { width: 288, height: 360 });
    expect(flipped.left).toBe(350);
    expect(flipped.top).toBe(600 - 360 - 12);
    const clamped = placePanel({ x: 10, y: 100, w: 790, h: 40 }, canvas, { width: 288, height: 360 });
    expect(clamped.left).toBe(800 - 288);
  });
});
