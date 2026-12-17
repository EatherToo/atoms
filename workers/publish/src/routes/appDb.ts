import { Hono, type Context } from "hono";
import {
  AtomsDbError,
  MAX_BODY_BYTES,
  validatePatch,
  validateQuery,
  validateRecord,
  type NormalizedManifest,
  type QueryValue,
} from "@atoms/app-runtime/engine";
import type { AppEnv } from "../types.js";
import { AppError } from "../lib/errors.js";
import { parseStoredManifest } from "../lib/manifest.js";
import { check } from "../lib/rate.js";
import { countRecords, listRecords } from "../lib/query.js";
import {
  findReleaseManifest,
  getAppRecord,
  insertAppRecord,
  removeAppRecord,
  updateAppRecord,
  type AppCollectionRef,
} from "../lib/backend.js";

const appDb = new Hono<AppEnv>();

interface AppDbContext {
  slug: string;
  collection: string;
  manifest: NormalizedManifest;
  ref: AppCollectionRef;
}

async function loadContext(
  c: Context<AppEnv>,
  write: boolean,
): Promise<AppDbContext> {
  const slug = c.req.param("slug") ?? "";
  const collection = c.req.param("collection") ?? "";
  const manifestRaw = await findReleaseManifest(c.env.DB, slug);
  if (manifestRaw === null) {
    throw new AppError(404, "NOT_FOUND", "release not found");
  }
  const manifest = parseStoredManifest(manifestRaw);
  if (!Object.prototype.hasOwnProperty.call(manifest.collections, collection)) {
    throw new AtomsDbError("DB_VALIDATION", `未声明的集合：${collection}`);
  }
  const spec = manifest.collections[collection]!;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const key = `${slug}:${collection}:${ip}`;
  if (!(await check(c.env, write ? "app-write" : "app-read", key))) {
    throw new AtomsDbError("DB_RATE_LIMITED", "请求过于频繁");
  }
  return {
    slug,
    collection,
    manifest,
    ref: {
      slug,
      collection,
      unique: spec.unique,
      maxRows: spec.maxRows,
    },
  };
}

async function readJsonBody(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new AtomsDbError("DB_LIMIT", "请求体超过 16KB");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AtomsDbError("DB_VALIDATION", "请求体不是合法 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AtomsDbError("DB_VALIDATION", "请求体必须是对象");
  }
  return parsed as Record<string, unknown>;
}

function parseWhere(raw: string): Record<string, QueryValue> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AtomsDbError("DB_VALIDATION", "where 必须是合法 JSON");
  }
  return parsed as Record<string, QueryValue>;
}

function parseNumericParam(raw: string, name: string): number {
  if (raw.trim() === "") {
    throw new AtomsDbError("DB_VALIDATION", `${name} 必须是整数`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new AtomsDbError("DB_VALIDATION", `${name} 必须是整数`);
  }
  return value;
}

function parseListQuery(c: Context<AppEnv>) {
  const input: Record<string, unknown> = {};
  const whereRaw = c.req.query("where");
  if (whereRaw !== undefined) input.where = parseWhere(whereRaw);
  const orderRaw = c.req.query("orderBy");
  if (orderRaw !== undefined) {
    const parts = orderRaw.split(":");
    if (parts.length !== 2) {
      throw new AtomsDbError("DB_VALIDATION", "orderBy 格式应为 field:asc|desc");
    }
    input.orderBy = [parts[0], parts[1]];
  }
  const limitRaw = c.req.query("limit");
  if (limitRaw !== undefined) input.limit = parseNumericParam(limitRaw, "limit");
  const offsetRaw = c.req.query("offset");
  if (offsetRaw !== undefined) input.offset = parseNumericParam(offsetRaw, "offset");
  return validateQuery(input);
}

appDb.get("/s/:slug/api/db/:collection/count", async (c) => {
  const context = await loadContext(c, false);
  const whereRaw = c.req.query("where");
  const input: Record<string, unknown> = {};
  if (whereRaw !== undefined) input.where = parseWhere(whereRaw);
  const query = validateQuery(input);
  const count = await countRecords(
    c.env.DB,
    context.slug,
    context.collection,
    query.where,
  );
  return c.json({ ok: true, data: { count } });
});

appDb.get("/s/:slug/api/db/:collection", async (c) => {
  const context = await loadContext(c, false);
  const query = parseListQuery(c);
  const { items, total } = await listRecords(
    c.env.DB,
    context.slug,
    context.collection,
    query,
  );
  return c.json({ ok: true, data: { items, total } });
});

appDb.get("/s/:slug/api/db/:collection/:id", async (c) => {
  const context = await loadContext(c, false);
  const id = c.req.param("id") ?? "";
  const item = await getAppRecord(c.env.DB, context.slug, context.collection, id);
  if (!item) throw new AppError(404, "NOT_FOUND", "record not found");
  return c.json({ ok: true, data: { item } });
});

appDb.post("/s/:slug/api/db/:collection", async (c) => {
  const context = await loadContext(c, true);
  const body = await readJsonBody(c);
  const record = validateRecord(body.record);
  const item = await insertAppRecord(c.env.DB, context.ref, record);
  return c.json({ ok: true, data: { item } }, 201);
});

appDb.patch("/s/:slug/api/db/:collection/:id", async (c) => {
  const context = await loadContext(c, true);
  const body = await readJsonBody(c);
  const patch = validatePatch(body.patch);
  const id = c.req.param("id") ?? "";
  const item = await updateAppRecord(c.env.DB, context.ref, id, patch);
  if (!item) throw new AppError(404, "NOT_FOUND", "record not found");
  return c.json({ ok: true, data: { item } });
});

appDb.delete("/s/:slug/api/db/:collection/:id", async (c) => {
  const context = await loadContext(c, true);
  const id = c.req.param("id") ?? "";
  const removed = await removeAppRecord(c.env.DB, context.slug, context.collection, id);
  return c.json({ ok: true, data: { removed } });
});

export default appDb;
