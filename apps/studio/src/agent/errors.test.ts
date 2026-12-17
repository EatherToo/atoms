import { describe, expect, it } from "vitest";
import { mapProviderError } from "./errors";

const sdkError = (code: string, message = "boom", retryable = false) =>
  Object.assign(new Error(message), { name: "SDKError", code, retryable });

describe("mapProviderError", () => {
  it("maps 401 and 403 to AUTH with a hint pointing at the model settings", () => {
    for (const status of [401, 403]) {
      const mapped = mapProviderError(sdkError(`HTTP_${status}`));
      expect(mapped.code).toBe("AUTH");
      expect(mapped.hint).toContain("模型设置");
    }
  });

  it("maps 404 to NOT_FOUND", () => {
    expect(mapProviderError(sdkError("HTTP_404")).code).toBe("NOT_FOUND");
  });

  it("maps 429 to RATE_LIMIT", () => {
    expect(mapProviderError(sdkError("HTTP_429")).code).toBe("RATE_LIMIT");
  });

  it("maps other 4xx to BAD_REQUEST", () => {
    expect(mapProviderError(sdkError("HTTP_400")).code).toBe("BAD_REQUEST");
  });

  it("maps 5xx to a retryable server error", () => {
    expect(mapProviderError(sdkError("HTTP_500")).code).toBe("SERVER_ERROR");
  });

  it("maps a browser network failure to CORS_OR_NETWORK and names CORS explicitly", () => {
    const mapped = mapProviderError(new TypeError("Failed to fetch"));
    expect(mapped.code).toBe("CORS_OR_NETWORK");
    expect(mapped.hint).toContain("跨域");
  });

  it("maps the SDK NETWORK code to CORS_OR_NETWORK", () => {
    expect(mapProviderError(sdkError("NETWORK", "Model network request failed")).code).toBe("CORS_OR_NETWORK");
  });

  it("maps a model request timeout to TIMEOUT", () => {
    expect(mapProviderError(sdkError("MODEL_REQUEST_TIMEOUT")).code).toBe("TIMEOUT");
  });

  it("maps an incomplete stream to TIMEOUT", () => {
    expect(mapProviderError(sdkError("INCOMPLETE_STREAM")).code).toBe("TIMEOUT");
  });

  it("maps an abort to ABORTED", () => {
    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(mapProviderError(aborted).code).toBe("ABORTED");
  });

  it("truncates a long provider message to 300 characters", () => {
    const mapped = mapProviderError(sdkError("PROVIDER_ERROR", "x".repeat(500)));
    expect(mapped.code).toBe("BAD_REQUEST");
    expect(mapped.message.length).toBeLessThanOrEqual(300);
  });

  it("never echoes the api key from an error message", () => {
    const mapped = mapProviderError(sdkError("PROVIDER_ERROR", "invalid key sk-secret-value"));
    expect(mapped.message).not.toContain("sk-secret-value");
  });

  it("falls back to UNKNOWN for an unrecognized error", () => {
    expect(mapProviderError(new Error("weird")).code).toBe("UNKNOWN");
  });
});
