import { describe, expect, it } from "vitest";
import { normalizeBaseUrl } from "./provider";

describe("normalizeBaseUrl", () => {
  it("strips trailing slashes", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1///", "openai-chat")).toBe("https://api.example.com/v1");
  });

  it("strips a pasted chat completions path", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1/chat/completions", "openai-chat")).toBe(
      "https://api.example.com/v1",
    );
  });

  it("strips a pasted responses path", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1/responses", "openai-responses")).toBe(
      "https://api.example.com/v1",
    );
  });

  it("strips a pasted anthropic messages path", () => {
    expect(normalizeBaseUrl("https://api.anthropic.com/v1/messages", "anthropic")).toBe(
      "https://api.anthropic.com",
    );
  });

  it("drops a trailing /v1 for anthropic so the provider does not build /v1/v1/messages", () => {
    expect(normalizeBaseUrl("https://api.anthropic.com/v1", "anthropic")).toBe("https://api.anthropic.com");
  });

  it("keeps a trailing /v1 for the openai protocols", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1", "openai-chat")).toBe("https://api.example.com/v1");
    expect(normalizeBaseUrl("https://api.example.com/v1", "openai-responses")).toBe("https://api.example.com/v1");
  });

  it("leaves an unrelated path untouched", () => {
    expect(normalizeBaseUrl("https://gateway.example.com/openai", "openai-chat")).toBe(
      "https://gateway.example.com/openai",
    );
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeBaseUrl("  https://api.example.com/v1  ", "openai-chat")).toBe("https://api.example.com/v1");
  });
});
