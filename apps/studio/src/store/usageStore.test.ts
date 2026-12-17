import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { localDay, readUsage, recordUsage } from "./usageStore";

beforeEach(async () => {
  await db.usage.clear();
});

describe("localDay", () => {
  it("formats a local-timezone day", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(localDay(new Date(2026, 11, 31, 0, 0))).toBe("2026-12-31");
  });
});

describe("recordUsage", () => {
  it("accumulates llm calls and tokens for the day", async () => {
    await recordUsage({ kind: "llm", calls: 1, promptTokens: 10, completionTokens: 5 });
    await recordUsage({ kind: "llm", calls: 1, promptTokens: 20, completionTokens: 7 });

    expect(await readUsage("llm")).toMatchObject({
      kind: "llm",
      calls: 2,
      promptTokens: 30,
      completionTokens: 12,
      toolCalls: 0,
    });
  });

  it("tracks tool calls separately from llm calls", async () => {
    await recordUsage({ kind: "llm", calls: 1 });
    await recordUsage({ kind: "tool", toolCalls: 3 });

    expect((await readUsage("llm"))?.calls).toBe(1);
    expect((await readUsage("tool"))?.toolCalls).toBe(3);
  });

  it("defaults every counter to 0", async () => {
    await recordUsage({ kind: "llm" });
    expect(await readUsage("llm")).toMatchObject({
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      toolCalls: 0,
    });
  });

  it("keeps days apart so the pill resets across midnight", async () => {
    await recordUsage({ kind: "llm", calls: 4, day: "2026-01-05" });
    await recordUsage({ kind: "llm", calls: 1, day: "2026-01-06" });

    expect((await readUsage("llm", "2026-01-05"))?.calls).toBe(4);
    expect((await readUsage("llm", "2026-01-06"))?.calls).toBe(1);
  });

  it("returns undefined for a day without usage", async () => {
    expect(await readUsage("llm", "2026-01-05")).toBeUndefined();
  });
});
