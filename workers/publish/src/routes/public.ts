import { Hono } from "hono";
import { CSP_PUBLISH_HEADER } from "@atoms/app-runtime/protocol";
import type { AppEnv } from "../types.js";
import { findRelease } from "../lib/backend.js";
import {
  PUBLIC_PAGE_CACHE_CONTROL,
  etagForVersion,
  matchesIfNoneMatch,
  notFoundHtmlResponse,
} from "../lib/cache.js";

const publicRoutes = new Hono<AppEnv>();

publicRoutes.get("/s/:slug", async (c) => {
  const slug = c.req.param("slug");
  const release = await findRelease(c.env.DB, slug);
  if (!release) return notFoundHtmlResponse();

  const etag = etagForVersion(release.version);
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": PUBLIC_PAGE_CACHE_CONTROL,
    ETag: etag,
    "Content-Security-Policy": CSP_PUBLISH_HEADER,
  };
  if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(release.html, { status: 200, headers });
});

export default publicRoutes;
