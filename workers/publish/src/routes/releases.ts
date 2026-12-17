import { Hono, type Context } from "hono";
import { MAX_HTML_BYTES } from "@atoms/app-runtime/engine";
import type { AppEnv, Env } from "../types.js";
import { AppError, forbidden, invalidRequest } from "../lib/errors.js";
import { isValidSlug } from "../lib/slug.js";
import { check } from "../lib/rate.js";
import { generateOwnerToken, hashOwnerToken, verifyOwnerToken, verifySecret } from "../lib/owner.js";
import { validateInitialData } from "../lib/validate.js";
import { parseStoredManifest, validateManifestForRelease } from "../lib/manifest.js";
import {
  backendSummary,
  buildSeedStatements,
  collectionCounts,
  deleteRelease,
  findRelease,
  isUniqueConstraintError,
} from "../lib/backend.js";

const releases = new Hono<AppEnv>();

function clientIp(c: Context<AppEnv>): string {
  return c.req.header("cf-connecting-ip") ?? "unknown";
}

async function readObjectBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    throw invalidRequest("invalid JSON body");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw invalidRequest("body must be an object");
  }
  return payload as Record<string, unknown>;
}

releases.get("/v1/slugs/:slug/available", async (c) => {
  const slug = c.req.param("slug");
  if (!isValidSlug(slug)) {
    return c.json({ ok: true, data: { available: false, reason: "INVALID_SLUG" } });
  }
  const existing = await c.env.DB.prepare("SELECT slug FROM releases WHERE slug = ? LIMIT 1")
    .bind(slug)
    .first<{ slug: string }>();
  if (existing) {
    return c.json({ ok: true, data: { available: false, reason: "SLUG_TAKEN" } });
  }
  return c.json({ ok: true, data: { available: true } });
});

releases.get("/v1/releases/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!isValidSlug(slug)) throw new AppError(400, "INVALID_SLUG", "invalid slug");
  const existing = await findRelease(c.env.DB, slug);
  if (!existing) throw new AppError(404, "NOT_FOUND", "release not found");
  const manifest = parseStoredManifest(existing.manifest);
  const counts = await collectionCounts(c.env.DB, slug);
  return c.json({
    ok: true,
    data: {
      slug: existing.slug,
      title: existing.title,
      version: existing.version,
      size: existing.size,
      updatedAt: existing.updated_at,
      backend: backendSummary(manifest, counts),
    },
  });
});

releases.get("/v1/workspace/:workspaceId/releases", async (c) => {
  const workspaceId = c.req.param("workspaceId");
  const result = await c.env.DB.prepare(
    "SELECT slug, title, description, version, size, updated_at FROM releases WHERE workspace_id = ? ORDER BY updated_at DESC, slug ASC",
  )
    .bind(workspaceId)
    .all<{
      slug: string;
      title: string;
      description: string;
      version: number;
      size: number;
      updated_at: string;
    }>();
  return c.json({
    ok: true,
    data: result.results.map((row) => ({
      slug: row.slug,
      title: row.title,
      description: row.description,
      version: row.version,
      size: row.size,
      updatedAt: row.updated_at,
    })),
  });
});

releases.put("/v1/releases/:slug", async (c) => {
  const env: Env = c.env;

  if (!(await check(env, "publish", clientIp(c)))) {
    throw new AppError(429, "RATE_LIMITED", "too many requests");
  }

  const payload = await readObjectBody(c);
  const seedMode = payload.workspaceId === "seed";
  if (seedMode) {
    if (!verifySecret(c.req.header("x-seed-token"), env.ADMIN_TOKEN)) {
      throw forbidden();
    }
  } else if (!verifySecret(c.req.header("x-atoms-publish-key"), env.PUBLISH_KEY)) {
    throw forbidden();
  }

  const slug = c.req.param("slug");
  if (!isValidSlug(slug)) throw new AppError(400, "INVALID_SLUG", "invalid slug");

  if (typeof payload.html !== "string") {
    throw new AppError(400, "INVALID_HTML", "html must be a string");
  }
  const html = payload.html;
  const size = new TextEncoder().encode(html).length;
  if (size > MAX_HTML_BYTES) {
    throw new AppError(413, "HTML_TOO_LARGE", "html exceeds 64KB");
  }
  if (!html.toLowerCase().includes("</html>")) {
    throw new AppError(400, "INVALID_HTML", "html must include </html>");
  }

  const manifest = validateManifestForRelease(payload.manifest);

  if (typeof payload.workspaceId !== "string" || payload.workspaceId.length === 0) {
    throw invalidRequest("workspaceId is required");
  }
  if (typeof payload.projectId !== "string") {
    throw invalidRequest("projectId is required");
  }
  if (typeof payload.title !== "string") {
    throw invalidRequest("title is required");
  }
  if (payload.description !== undefined && typeof payload.description !== "string") {
    throw invalidRequest("description must be a string");
  }
  if (
    typeof payload.version !== "number" ||
    !Number.isFinite(payload.version) ||
    !Number.isInteger(payload.version)
  ) {
    throw invalidRequest("version must be an integer");
  }
  if (payload.resetData !== undefined && typeof payload.resetData !== "boolean") {
    throw invalidRequest("resetData must be a boolean");
  }
  const workspaceId = payload.workspaceId;
  const projectId = payload.projectId;
  const title = payload.title;
  const version = payload.version;
  const description = typeof payload.description === "string" ? payload.description : "";
  const resetData = payload.resetData === true;

  const existing = await findRelease(env.DB, slug);

  let initialData: Record<string, Record<string, unknown>[]> = {};
  if (!existing || resetData) {
    initialData = validateInitialData(payload.initialData, manifest);
  }

  if (existing && !seedMode) {
    const ownerToken = c.req.header("x-atoms-owner-token");
    if (!(await verifyOwnerToken(ownerToken, existing.owner_token_hash))) {
      throw forbidden();
    }
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const manifestJson = JSON.stringify(manifest);
  let ownerToken: string | undefined;

  if (!existing) {
    ownerToken = generateOwnerToken();
    const ownerTokenHash = await hashOwnerToken(ownerToken);
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        "INSERT INTO releases (slug, workspace_id, project_id, title, description, html, manifest, version, size, owner_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        slug,
        workspaceId,
        projectId,
        title,
        description,
        html,
        manifestJson,
        version,
        size,
        ownerTokenHash,
        now,
        now,
      ),
      ...buildSeedStatements(env.DB, slug, initialData, manifest, nowMs),
    ];
    try {
      await env.DB.batch(statements);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(409, "SLUG_TAKEN", "slug already taken");
      }
      throw error;
    }
  } else {
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        "UPDATE releases SET html = ?, manifest = ?, version = ?, title = ?, description = ?, size = ?, updated_at = ? WHERE slug = ?",
      ).bind(
        html,
        manifestJson,
        version,
        title,
        description,
        size,
        now,
        slug,
      ),
    ];
    if (resetData) {
      statements.push(
        env.DB.prepare("DELETE FROM app_records WHERE slug = ?").bind(slug),
        env.DB.prepare("DELETE FROM app_unique WHERE slug = ?").bind(slug),
        ...buildSeedStatements(env.DB, slug, initialData, manifest, nowMs),
      );
    }
    await env.DB.batch(statements);
  }

  const counts = await collectionCounts(env.DB, slug);
  const data: Record<string, unknown> = {
    slug,
    version,
    url: `${new URL(c.req.url).origin}/s/${slug}`,
    updatedAt: now,
    backend: backendSummary(manifest, counts),
  };
  if (ownerToken !== undefined) data.ownerToken = ownerToken;
  return c.json({ ok: true, data });
});

releases.delete("/v1/releases/:slug", async (c) => {
  const env: Env = c.env;
  if (!(await check(env, "publish", clientIp(c)))) {
    throw new AppError(429, "RATE_LIMITED", "too many requests");
  }
  if (!verifySecret(c.req.header("x-atoms-publish-key"), env.PUBLISH_KEY)) {
    throw forbidden();
  }
  const slug = c.req.param("slug");
  if (!isValidSlug(slug)) throw new AppError(400, "INVALID_SLUG", "invalid slug");
  const existing = await findRelease(env.DB, slug);
  if (!existing) throw new AppError(404, "NOT_FOUND", "release not found");
  if (!(await verifyOwnerToken(c.req.header("x-atoms-owner-token"), existing.owner_token_hash))) {
    throw forbidden();
  }
  await deleteRelease(env.DB, slug);
  return c.json({ ok: true, data: { removed: true } });
});

export default releases;
