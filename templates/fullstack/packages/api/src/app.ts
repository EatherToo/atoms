import { Hono } from "hono";
import { cors } from "hono/cors";
import { parseChange } from "@app/contracts";
import type { TaskRepository } from "./ports/task-repository";

export function createApp(tasks: TaskRepository, appOrigin?: string) {
  const app = new Hono();
  const path = "/api/v1/tasks";
  const invalid = { ok: false, error: { code: "INVALID_TASK", message: "请检查任务内容" } };
  const missing = { ok: false, error: { code: "NOT_FOUND", message: "未找到记录" } };
  if (appOrigin) app.use("/api/*", cors({
    origin: origin => origin === appOrigin ? origin : null,
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type"],
    maxAge: 86400,
  }));
  app.use("*", async (c, next) => { await next(); c.header("Cache-Control", "no-store"); });
  app.onError((_error, c) => c.json({ ok: false, error: { code: "DB_ERROR", message: "暂时无法访问数据" } }, 500));
  app.notFound(c => c.json(missing, 404));
  app.get("/api/health", async c => {
    await tasks.health();
    return c.json({ ok: true, data: { status: "ok" } });
  });
  app.get(path, async c => c.json({ ok: true, data: await tasks.list() }));
  app.post(path, async c => {
    const body: unknown = await c.req.json().catch(() => null);
    const change = parseChange(body);
    if (!change?.title || !body || typeof body !== "object" || !("id" in body) ||
        typeof body.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(body.id)) return c.json(invalid, 400);
    const task = await tasks.add({ id: body.id, title: change.title, done: change.done ?? false });
    return c.json({ ok: true, data: task }, 201);
  });
  app.patch(`${path}/:id`, async c => {
    const change = parseChange(await c.req.json().catch(() => null));
    if (!change) return c.json(invalid, 400);
    const data = await tasks.update(c.req.param("id"), change);
    return data ? c.json({ ok: true, data }) : c.json(missing, 404);
  });
  app.delete(`${path}/:id`, async c => (await tasks.remove(c.req.param("id")))
    ? c.json({ ok: true, data: null }) : c.json(missing, 404));
  return app;
}
