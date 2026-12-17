import { describe, expect, it } from "vitest";
import { buildContext } from "./context";

const history = (count: number, text = "历史消息") =>
  Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `${text} ${index}`,
  }));

describe("buildContext · first turn", () => {
  it("sends only the user text without a current_app block", () => {
    const context = buildContext({ history: [], userText: "做一个预约页", currentHtml: null });

    expect(context.text).toBe("做一个预约页");
    expect(context.text).not.toContain("<current_app>");
    expect(context.trimmed).toBe(false);
  });
});

describe("buildContext · modification turns", () => {
  it("appends the current app inside the user message", () => {
    const context = buildContext({
      history: history(2),
      userText: "把按钮改成蓝色",
      currentHtml: "<html>v1</html>",
    });

    expect(context.text).toContain("把按钮改成蓝色");
    expect(context.text).toContain("<current_app>");
    expect(context.text).toContain("<html>v1</html>");
    expect(context.text).toContain("</current_app>");
  });

  it("keeps the app block after the user text so the instruction stays visible", () => {
    const context = buildContext({ history: [], userText: "改文案", currentHtml: "<html>v1</html>" });
    expect(context.text.indexOf("改文案")).toBeLessThan(context.text.indexOf("<current_app>"));
  });
});

describe("buildContext · history", () => {
  it("keeps at most the last 8 messages", () => {
    const context = buildContext({ history: history(12), userText: "继续", currentHtml: null });

    expect(context.history).toHaveLength(8);
    expect(context.history[0]?.text).toBe("历史消息 4");
    expect(context.history.at(-1)?.text).toBe("历史消息 11");
  });

  it("truncates each history message to 2000 characters", () => {
    const context = buildContext({
      history: [{ role: "user", text: "x".repeat(5000) }],
      userText: "继续",
      currentHtml: null,
    });

    expect(context.history[0]?.text).toHaveLength(2000);
  });

  it("drops history steps and keeps only the text", () => {
    const context = buildContext({
      history: [{ role: "assistant", text: "完成", steps: [{ id: "s" }] } as never],
      userText: "继续",
      currentHtml: null,
    });

    expect(context.history[0]).toEqual({ role: "assistant", text: "完成" });
  });
});

describe("buildContext · trimming", () => {
  it("does not trim under 200K characters", () => {
    const context = buildContext({
      history: [{ role: "user", text: "x".repeat(1000) }],
      userText: "继续",
      currentHtml: "y".repeat(100_000),
    });

    expect(context.trimmed).toBe(false);
  });

  it("trims history to the last 2 messages above 200K and keeps the html", () => {
    const context = buildContext({
      history: history(8, "z".repeat(1999)),
      userText: "继续",
      currentHtml: "y".repeat(190_000),
    });

    expect(context.trimmed).toBe(true);
    expect(context.history).toHaveLength(2);
    expect(context.text).toContain("y".repeat(190_000));
  });

  it("keeps only the newest history message when the html alone fills the budget", () => {
    const context = buildContext({
      history: history(2, "z".repeat(1999)),
      userText: "继续",
      currentHtml: "y".repeat(210_000),
    });

    expect(context.trimmed).toBe(true);
    expect(context.history).toHaveLength(1);
    expect(context.text).toContain("y".repeat(210_000));
  });

  it("reports the trim so the ui can explain it", () => {
    const context = buildContext({
      history: history(8, "z".repeat(1999)),
      userText: "继续",
      currentHtml: "y".repeat(190_000),
    });
    expect(context.notice).toBe("上下文过长，已精简历史");
  });
});
