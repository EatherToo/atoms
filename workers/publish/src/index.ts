import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "./types.js";
import { AppError } from "./lib/errors.js";
import { corsHeaders, isV1Path } from "./lib/cors.js";
import { createPrebuiltRoutes, type PrebuiltRouteOptions } from "./routes/prebuilt.js";
import { cloudflareDeploymentDriver } from "./lib/cloudflare-deploy.js";

function applyCors(c: Context<AppEnv>): void {
  if (!isV1Path(c.req.path)) return;
  const headers = corsHeaders(c.env, c.req.header("origin"), c.req.path);
  for (const [name, value] of Object.entries(headers)) c.header(name, value);
}

function errorJson(c: Context<AppEnv>, status: number, code: string, message: string): Response {
  return c.json({ ok: false, error: { code, message } }, status as ContentfulStatusCode);
}

export function createApp(options: PrebuiltRouteOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("/v1/*", async (c, next) => {
    applyCors(c);
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, data: { status: "ok" } }));
  app.route("/v1/prebuilt", createPrebuiltRoutes({ deployer: options.deployer ?? cloudflareDeploymentDriver }));

  app.notFound((c) => {
    applyCors(c);
    return errorJson(c, 404, "NOT_FOUND", "not found");
  });

  app.onError((error, c) => {
    applyCors(c);
    if (error instanceof AppError) return errorJson(c, error.status, error.code, error.message);
    // Never echo arbitrary D1/runtime messages: they can contain bound values.
    return errorJson(c, 500, "INTERNAL_ERROR", "internal error");
  });

  return app;
}

export const app = createApp();

export type { Env } from "./types.js";
export default app;
