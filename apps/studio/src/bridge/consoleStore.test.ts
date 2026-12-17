import { beforeEach, describe, expect, it } from "vitest";
import {
  CONSOLE_MAX_ENTRIES,
  clearConsole,
  getConsoleState,
  pushConsoleEntry,
  resetConsole,
  useConsoleStore,
} from "./consoleStore";

beforeEach(() => {
  useConsoleStore.getState().clearAll();
});

describe("consoleStore", () => {
  it("counts only errors and truncates messages to 500 chars", () => {
    pushConsoleEntry("p1", 1, "warn", "w");
    pushConsoleEntry("p1", 1, "error", "e".repeat(600), 123);
    const state = getConsoleState("p1");
    expect(state.entries).toHaveLength(2);
    expect(state.errorCount).toBe(1);
    expect(state.entries[1]!.message.length).toBe(500);
    expect(state.entries[1]!.ts).toBe(123);
    expect(state.entries[1]!.versionN).toBe(1);
  });

  it("keeps the newest 200 entries and marks truncation", () => {
    for (let index = 0; index < CONSOLE_MAX_ENTRIES + 5; index += 1) {
      pushConsoleEntry("p1", 1, "warn", `m${index}`);
    }
    const state = getConsoleState("p1");
    expect(state.entries).toHaveLength(CONSOLE_MAX_ENTRIES);
    expect(state.entries[0]!.message).toBe("m5");
    expect(state.truncated).toBe(true);
    expect(state.errorCount).toBe(0);
  });

  it("clears when the version changes and supports explicit clear", () => {
    pushConsoleEntry("p1", 1, "error", "old");
    pushConsoleEntry("p1", 2, "error", "new");
    const state = getConsoleState("p1");
    expect(state.entries.map((entry) => entry.message)).toEqual(["new"]);
    expect(state.errorCount).toBe(1);
    resetConsole("p1", 3);
    expect(getConsoleState("p1").entries).toEqual([]);
    pushConsoleEntry("p1", 3, "error", "x");
    clearConsole("p1");
    expect(getConsoleState("p1").entries).toEqual([]);
  });

  it("isolates projects", () => {
    pushConsoleEntry("p1", 1, "error", "a");
    pushConsoleEntry("p2", 1, "error", "b");
    expect(getConsoleState("p1").entries).toHaveLength(1);
    expect(getConsoleState("p2").entries[0]!.message).toBe("b");
    resetConsole("p1", 2);
    expect(getConsoleState("p2").entries).toHaveLength(1);
  });
});
