import { describe, expect, it } from "vitest";
import { nowIso } from "./time";

describe("nowIso", () => {
  it("returns an ISO 8601 timestamp", () => {
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("is strictly increasing so same-millisecond writes keep their order", () => {
    const stamps = Array.from({ length: 50 }, () => nowIso());
    for (let index = 1; index < stamps.length; index += 1) {
      expect(stamps[index]! > stamps[index - 1]!).toBe(true);
    }
  });
});
