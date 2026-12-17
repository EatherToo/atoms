import { describe, expect, it } from "vitest";
import { newId } from "./id";

describe("newId", () => {
  it("returns a url-safe id of the requested length", () => {
    const id = newId(21);
    expect(id).toHaveLength(21);
    expect(id).toMatch(/^[A-Za-z0-9_-]{21}$/);
  });

  it("defaults to 21 characters", () => {
    expect(newId()).toHaveLength(21);
  });

  it("does not repeat across a large batch", () => {
    const ids = new Set(Array.from({ length: 5000 }, () => newId()));
    expect(ids.size).toBe(5000);
  });

  it("rejects a length below 1", () => {
    expect(() => newId(0)).toThrowError(expect.objectContaining({ code: "INVALID_ID_LENGTH" }));
  });
});
