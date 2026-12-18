import { describe, expect, it } from "vitest";
import { buildContext } from "./context";

const history = (count: number, text = "历史消息") =>
  Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `${text} ${index}`,
  }));

describe("buildContext · current turn", () => {
  it("sends only the user text because source is read through project tools", () => {
    const context = buildContext({ history: [], userText: "做一个预约页" });

    expect(context.text).toBe("做一个预约页");
  });
});

describe("buildContext · history", () => {
  it("keeps at most the last 8 messages", () => {
    const context = buildContext({ history: history(12), userText: "继续" });

    expect(context.history).toHaveLength(8);
    expect(context.history[0]?.text).toBe("历史消息 4");
    expect(context.history.at(-1)?.text).toBe("历史消息 11");
  });

  it("truncates each history message to 2000 characters", () => {
    const context = buildContext({
      history: [{ role: "user", text: "x".repeat(5000) }],
      userText: "继续",
    });

    expect(context.history[0]?.text).toHaveLength(2000);
  });

  it("drops history steps and keeps only the text", () => {
    const context = buildContext({
      history: [{ role: "assistant", text: "完成", steps: [{ id: "s" }] } as never],
      userText: "继续",
    });

    expect(context.history[0]).toEqual({ role: "assistant", text: "完成" });
  });
});
