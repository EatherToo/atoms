import { Hono } from "hono";

// 骨架入口：发布管理与应用数据后端按 docs/技术方案/09-发布服务与云数据后端.md 实现。
const app = new Hono();

app.get("/health", (c) => c.json({ ok: true, data: { status: "ok" } }));

app.notFound((c) => c.json({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }, 404));

export default app;
