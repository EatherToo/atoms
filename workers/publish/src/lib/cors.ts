import type { Env } from "../types.js";

export const CORS_ALLOW_HEADERS =
  "content-type, x-atoms-publish-key, x-atoms-owner-token, x-atoms-workspace";
export const CORS_ALLOW_METHODS = "DELETE, GET, POST, PUT, OPTIONS";

/** Returns CORS headers only when the request origin is the configured Studio origin. */
export function corsHeaders(
  env: Env,
  origin: string | null | undefined,
): Record<string, string> {
  if (!origin || !env.STUDIO_ORIGIN || origin !== env.STUDIO_ORIGIN) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
  };
}

export function isV1Path(path: string): boolean {
  return path === "/v1" || path.startsWith("/v1/");
}
