import { describe, expect, it } from "vitest";
import { maskSecret, redact } from "./redact";

describe("maskSecret", () => {
  it("keeps only the last 4 characters", () => {
    expect(maskSecret("sk-abcdefghijkl")).toBe("••••••ijkl");
  });

  it("masks short secrets entirely", () => {
    expect(maskSecret("abc")).toBe("••••••");
    expect(maskSecret("")).toBe("••••••");
  });
});

describe("redact", () => {
  it("masks secret fields at any depth", () => {
    const result = redact({
      model: { baseUrl: "https://api.example.com", apiKey: "sk-1234567890abcd" },
      publishKey: "pk-secret-value",
      servers: [{ url: "https://mcp.example.com", headers: { Authorization: "Bearer x" } }],
    });

    expect(result).toEqual({
      model: { baseUrl: "https://api.example.com", apiKey: "••••••abcd" },
      publishKey: "••••••alue",
      servers: [{ url: "https://mcp.example.com", headers: "••••••" }],
    });
  });

  it("masks ownerToken", () => {
    expect(redact({ ownerToken: "0123456789abcdef" })).toEqual({ ownerToken: "••••••cdef" });
  });

  it("leaves non-secret values untouched", () => {
    const input = { name: "demo", count: 3, nested: { list: [1, 2, 3] }, flag: false, empty: null };
    expect(redact(input)).toEqual(input);
  });

  it("does not mutate the input", () => {
    const input = { apiKey: "sk-1234567890abcd" };
    redact(input);
    expect(input.apiKey).toBe("sk-1234567890abcd");
  });

  it("returns primitives as-is", () => {
    expect(redact("plain")).toBe("plain");
    expect(redact(7)).toBe(7);
    expect(redact(null)).toBe(null);
  });
});
