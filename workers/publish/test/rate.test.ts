import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMITS, check, resetRateLimitMemory } from "../src/lib/rate";

function testEnv(overrides: Record<string, unknown> = {}): never {
  return {
    DB: {},
    STUDIO_ORIGIN: "https://studio.example",
    ...overrides,
  } as never;
}

class FakeCache {
  readonly entries = new Map<string, string>();

  async match(request: Request): Promise<Response | undefined> {
    const body = this.entries.get(request.url);
    return body === undefined ? undefined : new Response(body);
  }

  async put(request: Request, response: Response): Promise<void> {
    this.entries.set(request.url, await response.text());
  }
}

describe("rate limit helper", () => {
  beforeEach(() => resetRateLimitMemory());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetRateLimitMemory();
  });

  it("falls back to in-memory fixed windows with the documented thresholds when no binding/cache exists", async () => {
    for (const [kind, expected] of Object.entries(RATE_LIMITS)) {
      const key = `memory-${kind}`;
      for (let index = 0; index < expected.limit; index += 1) {
        expect(await check(testEnv(), kind as "publish", key, 0)).toBe(true);
      }
      expect(await check(testEnv(), kind as "publish", key, 0)).toBe(false);
    }
  });

  it("starts a new window after 60 seconds using the injectable clock", async () => {
    for (let index = 0; index < RATE_LIMITS.publish.limit; index += 1) {
      expect(await check(testEnv(), "publish", "clock-key", 0)).toBe(true);
    }
    expect(await check(testEnv(), "publish", "clock-key", 59_999)).toBe(false);
    expect(await check(testEnv(), "publish", "clock-key", 60_000)).toBe(true);
  });

  it("uses a Rate Limiting binding and passes the key through", async () => {
    const calls: string[] = [];
    const env = testEnv({
      RL_APP_WRITE: {
        limit: async (options: { key: string }) => {
          calls.push(options.key);
          return { success: calls.length <= 2 };
        },
      },
    });
    expect(await check(env, "app-write", "slug:items:ip")).toBe(true);
    expect(await check(env, "app-write", "slug:items:ip")).toBe(true);
    expect(await check(env, "app-write", "slug:items:ip")).toBe(false);
    expect(calls).toEqual(["slug:items:ip", "slug:items:ip", "slug:items:ip"]);
  });

  it("falls back to the Cache API fixed window when the binding is missing, keyed by kind and window", async () => {
    const cache = new FakeCache();
    const env = testEnv();
    const now = 120_000; // window 2
    for (let index = 0; index < RATE_LIMITS.publish.limit; index += 1) {
      expect(await check(env, "publish", "cache-key", { now, cache })).toBe(true);
    }
    expect(await check(env, "publish", "cache-key", { now, cache })).toBe(false);
    expect([...cache.entries.keys()]).toEqual([
      `https://atoms-rate.invalid/publish/2/${encodeURIComponent("cache-key")}`,
    ]);
    expect([...cache.entries.values()][0]).toBe(String(RATE_LIMITS.publish.limit));
    // A different window gets a fresh bucket.
    expect(await check(env, "publish", "cache-key", { now: now + 60_000, cache })).toBe(true);
  });

  it("uses globalThis.caches.default automatically when present", async () => {
    const cache = new FakeCache();
    vi.stubGlobal("caches", { default: cache });
    for (let index = 0; index < RATE_LIMITS.publish.limit; index += 1) {
      expect(await check(testEnv(), "publish", "global-cache", 0)).toBe(true);
    }
    expect(await check(testEnv(), "publish", "global-cache", 0)).toBe(false);
    expect(cache.entries.size).toBe(1);
  });

  it("falls back when the binding throws instead of failing the request", async () => {
    const env = testEnv({
      RL_PUBLISH: {
        limit: async () => {
          throw new Error("binding unavailable");
        },
      },
    });
    expect(await check(env, "publish", "throwing-binding", 0)).toBe(true);
  });
});
