import { Hono } from "hono";
import type { AppEnv } from "../types.js";

const discoverRoutes = new Hono<AppEnv>();

discoverRoutes.get("/v1/discover", async (c) => {
  const result = await c.env.DB.prepare(
    "SELECT slug, title, description FROM releases WHERE workspace_id = 'seed' ORDER BY slug ASC",
  ).all<{ slug: string; title: string; description: string }>();
  return c.json({
    ok: true,
    data: result.results.map((row) => ({
      slug: row.slug,
      title: row.title,
      description: row.description,
    })),
  });
});

export default discoverRoutes;
