import { describe, expect, it } from "vitest";
import { stripArtifactMarkup } from "./message-view";

describe("stripArtifactMarkup", () => {
  it("removes the large generated html block from chat prose", () => {
    const text = "这是说明文字。\n\n```html\n<!doctype html>\n<html><body>巨大代码</body></html>\n```\n\n完成。";
    expect(stripArtifactMarkup(text)).toBe("这是说明文字。\n\n完成。");
  });

  it("removes patch blocks but keeps small non-html examples", () => {
    const text = "<atoms-patch>[{\"fid\":\"x\"}]</atoms-patch>\n示例：\n```js\nconst x = 1;\n```";
    expect(stripArtifactMarkup(text)).toContain("const x = 1;");
    expect(stripArtifactMarkup(text)).not.toContain("atoms-patch");
  });
});
