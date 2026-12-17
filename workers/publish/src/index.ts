import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AtomsDbError } from "@atoms/app-runtime/engine";
import type { AppEnv } from "./types.js";
import { AppError } from "./lib/errors.js";
import { corsHeaders, isV1Path } from "./lib/cors.js";
import { isAppDbPath } from "./lib/cache.js";
import releases from "./routes/releases.js";
import discover from "./routes/discover.js";
import appDb from "./routes/appDb.js";
import publicRoutes from "./routes/public.js";

function applyCors(c: Context<AppEnv>): void {
  if (!isV1Path(c.req.path)) return;
  const headers = corsHeaders(c.env, c.req.header("origin"));
  for (const [name, value] of Object.entries(headers)) c.header(name, value);
}

function applyNoStoreWhereNeeded(c: Context<AppEnv>): void {
  if (isAppDbPath(c.req.path)) c.header("Cache-Control", "no-store");
}

function errorJson(
  c: Context<AppEnv>,
  status: number,
  code: string,
  message: string,
): Response {
  return c.json(
    { ok: false, error: { code, message } },
    status as ContentfulStatusCode,
  );
}

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("/v1/*", async (c, next) => {
    applyCors(c);
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  });

  app.use("*", async (c, next) => {
    applyNoStoreWhereNeeded(c);
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, data: { status: "ok" } }));

  app.route("/", releases);
  app.route("/", discover);
  app.route("/", appDb);
  app.route("/", publicRoutes);

  app.notFound((c) => {
    applyCors(c);
    applyNoStoreWhereNeeded(c);
    return errorJson(c, 404, "NOT_FOUND", "not found");
  });

  app.onError((error, c) => {
    applyCors(c);
    applyNoStoreWhereNeeded(c);

    if (error instanceof AppError) {
      return errorJson(c, error.status, error.code, error.message);
    }
    if (error instanceof AtomsDbError) {
      const statuses: Record<string, number> = {
        DB_VALIDATION: 422,
        DB_UNIQUE: 409,
        DB_LIMIT: 413,
        DB_RATE_LIMITED: 429,
      };
      const status = statuses[error.code] ?? 500;
      return errorJson(
        c,
        status,
        error.code,
        status === 500 ? "internal error" : error.message,
      );
    }
    // Never echo arbitrary D1/runtime messages: they can contain bound values.
    return errorJson(c, 500, "INTERNAL_ERROR", "internal error");
  });

  return app;
}

export const app = createApp();

export type { Env } from "./types.js";
export default app;
