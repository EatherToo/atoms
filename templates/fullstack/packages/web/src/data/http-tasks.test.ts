import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("uses the Worker's public URL when the app is published on Pages", async () => {
  vi.stubEnv("VITE_API_BASE", "https://app-api.example.workers.dev/");
  const fetched = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, data: [] }), { status: 200 }));
  vi.stubGlobal("fetch", fetched);
  const { tasks } = await import("./http-tasks");
  await tasks.list();
  expect(fetched.mock.calls[0]![0]).toBe("https://app-api.example.workers.dev/api/v1/tasks");
});

it("keeps same-origin API calls for the browser preview", async () => {
  const fetched = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, data: [] }), { status: 200 }));
  vi.stubGlobal("fetch", fetched);
  const { tasks } = await import("./http-tasks");
  await tasks.list();
  expect(fetched.mock.calls[0]![0]).toBe("/api/v1/tasks");
});
