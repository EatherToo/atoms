import { expect, it } from "vitest";
import { preview } from "./preview";

const path = "/api/v1/tasks";
const task = { id: "one", title: "Plan", done: false };

it("allows the published Pages origin to call the Worker API cross-origin", async () => {
  const origin = "https://app-123.pages.dev";
  const app = preview(origin);
  const preflight = await app.request(path, {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
  expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
  expect(preflight.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("content-type");

  const allowed = await app.request(path, { headers: { origin } });
  expect(allowed.headers.get("access-control-allow-origin")).toBe(origin);
  const denied = await app.request(path, { headers: { origin: "https://evil.example" } });
  expect(denied.headers.get("access-control-allow-origin")).toBeNull();
});

it("runs CRUD through the preview routes and deduplicates retries", async () => {
  const app = preview();
  const create = () => app.request(path, { method: "POST", body: JSON.stringify(task) });
  expect((await create()).status).toBe(201);
  await create();
  expect(await (await app.request(path)).json()).toEqual({ ok: true, data: [task] });
  const change = { title: "Finish", done: true };
  const update = await app.request(path + "/one", { method: "PATCH", body: JSON.stringify(change) });
  expect(await update.json()).toEqual({ ok: true, data: { ...task, ...change } });
  expect((await app.request(path + "/one", { method: "DELETE" })).status).toBe(200);
  expect(await (await app.request(path)).json()).toEqual({ ok: true, data: [] });
});

it("rejects invalid inputs and isolates preview sessions", async () => {
  const app = preview();
  for (const body of ["{", "null", JSON.stringify({ ...task, title: " " })]) {
    expect((await app.request(path, { method: "POST", body })).status).toBe(400);
  }
  await app.request(path, { method: "POST", body: JSON.stringify(task) });
  expect(await (await preview().request(path)).json()).toEqual({ ok: true, data: [] });
  expect((await app.request(path + "/missing", { method: "DELETE" })).status).toBe(404);
});
