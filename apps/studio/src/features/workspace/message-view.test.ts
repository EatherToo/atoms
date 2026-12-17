import { describe, expect, it } from "vitest";
import { settlePersistedSteps, stripArtifactMarkup } from "./message-view";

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


describe("settlePersistedSteps", () => {
  it("settles a stale running step on an already persisted message", () => {
    const steps = settlePersistedSteps({
      createdAt: "2026-01-01T00:00:10.000Z",
      steps: [
        { id: "verify", kind: "phase", phase: "verify", status: "running", startedAt: 1_000 },
      ],
    });
    expect(steps[0]?.status).toBe("done");
    expect(steps[0]?.endedAt).toBe(Date.parse("2026-01-01T00:00:10.000Z"));
  });

  it("marks stale running steps as errors when the message carries an error", () => {
    const steps = settlePersistedSteps({
      createdAt: "2026-01-01T00:00:10.000Z",
      error: { code: "PROVIDER_ERROR", message: "生成失败" },
      steps: [
        { id: "verify", kind: "phase", phase: "verify", status: "running", startedAt: 1_000 },
      ],
    });
    expect(steps[0]?.status).toBe("error");
    expect(steps[0]?.error).toBe("生成失败");
  });
});
