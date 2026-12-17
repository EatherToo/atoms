import type { Env } from "../types.js";

export type RateKind = "publish" | "app-write" | "app-read";

interface RateConfig {
  binding: "RL_PUBLISH" | "RL_APP_WRITE" | "RL_APP_READ";
  limit: number;
  periodSeconds: number;
}

export const RATE_LIMITS: Record<RateKind, RateConfig> = {
  publish: { binding: "RL_PUBLISH", limit: 30, periodSeconds: 60 },
  "app-write": { binding: "RL_APP_WRITE", limit: 60, periodSeconds: 60 },
  "app-read": { binding: "RL_APP_READ", limit: 240, periodSeconds: 60 },
};

export interface RateCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface RateCheckOptions {
  now?: number;
  cache?: RateCache | null;
}

const memory = new Map<string, number>();

/** Test hook: forget in-memory fixed-window counters. */
export function resetRateLimitMemory(): void {
  memory.clear();
}

function defaultCache(): RateCache | undefined {
  const store = (globalThis as unknown as { caches?: { default?: RateCache } }).caches;
  return store?.default;
}

async function incrementCacheWindow(
  cache: RateCache,
  cacheKey: string,
  config: RateConfig,
  now: number,
): Promise<boolean> {
  const request = new Request(cacheKey, { method: "GET" });
  let count = 0;
  const cached = await cache.match(request);
  if (cached) {
    const text = await cached.text();
    const parsed = Number.parseInt(text, 10);
    if (Number.isFinite(parsed) && parsed > 0) count = parsed;
  }
  count += 1;
  if (count > config.limit) return false;
  const elapsedSeconds = Math.floor(now / 1000) % config.periodSeconds;
  const ttl = Math.max(1, config.periodSeconds - elapsedSeconds);
  await cache.put(
    request,
    new Response(String(count), { headers: { "Cache-Control": `max-age=${ttl}` } }),
  );
  return true;
}

/**
 * Check one request against the rate limit for `kind`.
 * Prefers the Cloudflare Rate Limiting binding; falls back to a Cache API
 * fixed window and, when no Cache API exists (tests), to an in-memory window.
 */
export async function check(
  env: Env,
  kind: RateKind,
  key: string,
  options: RateCheckOptions | number = {},
): Promise<boolean> {
  const opts = typeof options === "number" ? { now: options } : options;
  const now = opts.now ?? Date.now();
  const config = RATE_LIMITS[kind];

  const binding = env[config.binding];
  if (binding) {
    try {
      const outcome = await binding.limit({ key });
      return outcome.success === true;
    } catch {
      // A failing rate limit binding must not take the whole route down;
      // continue with the local fallback.
    }
  }

  const window = Math.floor(now / (config.periodSeconds * 1000));
  const cacheKey = `https://atoms-rate.invalid/${kind}/${window}/${encodeURIComponent(key)}`;
  const cache = opts.cache !== undefined ? opts.cache : defaultCache();

  if (cache) {
    try {
      return await incrementCacheWindow(cache, cacheKey, config, now);
    } catch {
      // Fall through to the in-memory fixed window.
    }
  }

  const memoryKey = `${kind}:${window}:${key}`;
  const count = (memory.get(memoryKey) ?? 0) + 1;
  memory.set(memoryKey, count);
  if (memory.size > 5000) memory.clear();
  return count <= config.limit;
}
