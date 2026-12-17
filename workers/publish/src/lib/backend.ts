import {
  AtomsDbError,
  applyInc,
  uniqueKeysOf,
  assertFieldName,
  type AtomsDbRecord,
  type NormalizedManifest,
  type ValidatedPatch,
} from "@atoms/app-runtime/engine";
import { rowToRecord } from "./query.js";

export interface ReleaseRow {
  slug: string;
  workspace_id: string;
  project_id: string;
  title: string;
  description: string;
  html: string;
  manifest: string;
  version: number;
  size: number;
  owner_token_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface BackendCollection {
  name: string;
  records: number;
}

export interface BackendSummary {
  collections: BackendCollection[];
  records: number;
}

export interface AppCollectionRef {
  slug: string;
  collection: string;
  unique: string[][];
  maxRows: number;
}

interface RecordRow {
  id: string;
  data: string;
  created_at: string;
  updated_at: string;
}

interface CountRow {
  count: number;
}

interface CollectionCountRow {
  collection: string;
  count: number;
}

export function isUniqueConstraintError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message);
}

export async function findRelease(
  db: D1Database,
  slug: string,
): Promise<ReleaseRow | null> {
  return db
    .prepare("SELECT * FROM releases WHERE slug = ? LIMIT 1")
    .bind(slug)
    .first<ReleaseRow>();
}

export async function findReleaseManifest(
  db: D1Database,
  slug: string,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT manifest FROM releases WHERE slug = ? LIMIT 1")
    .bind(slug)
    .first<{ manifest: string }>();
  return row?.manifest ?? null;
}

export async function collectionCounts(
  db: D1Database,
  slug: string,
): Promise<Record<string, number>> {
  const result = await db
    .prepare(
      "SELECT collection, COUNT(*) AS count FROM app_records WHERE slug = ? GROUP BY collection",
    )
    .bind(slug)
    .all<CollectionCountRow>();
  const counts: Record<string, number> = {};
  for (const row of result.results) counts[row.collection] = Number(row.count);
  return counts;
}

export function backendSummary(
  manifest: NormalizedManifest,
  counts: Record<string, number>,
): BackendSummary {
  const collections: BackendCollection[] = [];
  let records = 0;
  for (const name of Object.keys(manifest.collections)) {
    const count = counts[name] ?? 0;
    collections.push({ name, records: count });
    records += count;
  }
  return { collections, records };
}

export async function getBackendSummary(
  db: D1Database,
  slug: string,
  manifest: NormalizedManifest,
): Promise<BackendSummary> {
  return backendSummary(manifest, await collectionCounts(db, slug));
}

export async function deleteRelease(db: D1Database, slug: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM app_unique WHERE slug = ?").bind(slug),
    db.prepare("DELETE FROM app_records WHERE slug = ?").bind(slug),
    db.prepare("DELETE FROM releases WHERE slug = ?").bind(slug),
  ]);
}

export function newRecordId(nowMs: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  const suffix = (value % 36 ** 4).toString(36).padStart(4, "0");
  return `r${nowMs.toString(36)}${suffix}`;
}

function nextUniqueRecordId(nowMs: number, used: Set<string>): string {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const id = newRecordId(nowMs);
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  throw new Error("failed to generate a unique record id");
}

function uniqueStatements(
  db: D1Database,
  slug: string,
  collection: string,
  recordId: string,
  keys: { fields: string; value: string }[],
): D1PreparedStatement[] {
  return keys.map((key) =>
    db
      .prepare(
        "INSERT INTO app_unique (slug, collection, fields, value, record_id) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(slug, collection, key.fields, key.value, recordId),
  );
}

/**
 * Prepare the record + unique-key inserts for an initialData payload. Used for
 * both brand-new releases and resetData. IDs are unique within the batch.
 */
export function buildSeedStatements(
  db: D1Database,
  slug: string,
  initialData: Record<string, Record<string, unknown>[]>,
  manifest: NormalizedManifest,
  nowMs: number = Date.now(),
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const used = new Set<string>();
  const timestamp = new Date(nowMs).toISOString();
  for (const [collection, rows] of Object.entries(initialData)) {
    const spec = manifest.collections[collection];
    if (!spec) continue;
    for (const record of rows) {
      const id = nextUniqueRecordId(nowMs, used);
      statements.push(
        db
          .prepare(
            "INSERT INTO app_records (slug, collection, id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(slug, collection, id, JSON.stringify(record), timestamp, timestamp),
      );
      statements.push(
        ...uniqueStatements(
          db,
          slug,
          collection,
          id,
          uniqueKeysOf(record, spec.unique),
        ),
      );
    }
  }
  return statements;
}

export async function getAppRecord(
  db: D1Database,
  slug: string,
  collection: string,
  id: string,
): Promise<AtomsDbRecord | null> {
  const row = await db
    .prepare(
      "SELECT id, data, created_at, updated_at FROM app_records WHERE slug = ? AND collection = ? AND id = ? LIMIT 1",
    )
    .bind(slug, collection, id)
    .first<RecordRow>();
  return row ? rowToRecord(row) : null;
}

function businessFields(record: AtomsDbRecord): Record<string, unknown> {
  const data: Record<string, unknown> = { ...record };
  delete data.id;
  delete data.createdAt;
  delete data.updatedAt;
  return data;
}

export async function insertAppRecord(
  db: D1Database,
  ref: AppCollectionRef,
  record: Record<string, unknown>,
  nowMs: number = Date.now(),
): Promise<AtomsDbRecord> {
  const countRow = await db
    .prepare(
      "SELECT COUNT(*) AS count FROM app_records WHERE slug = ? AND collection = ?",
    )
    .bind(ref.slug, ref.collection)
    .first<CountRow>();
  if (Number(countRow?.count ?? 0) >= ref.maxRows) {
    throw new AtomsDbError("DB_LIMIT", `集合 ${ref.collection} 已达条数上限`);
  }

  const timestamp = new Date(nowMs).toISOString();
  const dataJson = JSON.stringify(record);
  const keys = uniqueKeysOf(record, ref.unique);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const id = newRecordId(nowMs);
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          "INSERT INTO app_records (slug, collection, id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(ref.slug, ref.collection, id, dataJson, timestamp, timestamp),
      ...uniqueStatements(db, ref.slug, ref.collection, id, keys),
    ];
    try {
      await db.batch(statements);
      return { ...record, id, createdAt: timestamp, updatedAt: timestamp };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const message = error instanceof Error ? error.message : String(error);
      // A primary-key collision on a generated id is retried once. All other
      // unique violations belong to app_unique and surface as DB_UNIQUE.
      if (attempt === 0 && /app_records/i.test(message)) continue;
      throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
    }
  }
  throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
}

function incFailure(
  record: AtomsDbRecord,
  entries: [string, { $inc: number; $min?: number }][],
): string | null {
  for (const [field, operation] of entries) {
    const result = applyInc(record[field], operation.$inc, operation.$min);
    if (!result.ok) return result.reason;
  }
  return null;
}

async function assertUniqueKeysAvailable(
  db: D1Database,
  ref: AppCollectionRef,
  keys: { fields: string; value: string }[],
  recordId: string,
): Promise<void> {
  for (const key of keys) {
    const conflict = await db
      .prepare(
        "SELECT record_id FROM app_unique WHERE slug = ? AND collection = ? AND fields = ? AND value = ? AND record_id <> ? LIMIT 1",
      )
      .bind(ref.slug, ref.collection, key.fields, key.value, recordId)
      .first<{ record_id: string }>();
    if (conflict) throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
  }
}

function replaceUniqueStatements(
  db: D1Database,
  ref: AppCollectionRef,
  recordId: string,
  keys: { fields: string; value: string }[],
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        "DELETE FROM app_unique WHERE slug = ? AND collection = ? AND record_id = ?",
      )
      .bind(ref.slug, ref.collection, recordId),
    ...uniqueStatements(db, ref.slug, ref.collection, recordId, keys),
  ];
}

/**
 * Apply a validated patch. Plain fields are shallow-merged; `$inc` fields use
 * one conditional SQL statement per field (or a combined equivalent) so
 * concurrent decrements cannot oversell. Unique keys are recalculated when a
 * unique field is touched.
 */
export async function updateAppRecord(
  db: D1Database,
  ref: AppCollectionRef,
  id: string,
  patch: ValidatedPatch,
  nowMs: number = Date.now(),
): Promise<AtomsDbRecord | null> {
  const current = await getAppRecord(db, ref.slug, ref.collection, id);
  if (!current) return null;

  const currentData = businessFields(current);
  const incEntries = Object.entries(patch.incs);
  for (const [field] of incEntries) {
    if (Object.prototype.hasOwnProperty.call(patch.plain, field)) {
      throw new AtomsDbError("DB_VALIDATION", "字段不能同时普通更新与增减");
    }
  }

  const merged: Record<string, unknown> = { ...currentData, ...patch.plain };
  for (const [field, operation] of incEntries) {
    const result = applyInc(currentData[field], operation.$inc, operation.$min);
    if (!result.ok) throw new AtomsDbError("DB_VALIDATION", result.reason);
    merged[field] = result.next;
  }

  const uniqueAffected = ref.unique.some((fields) =>
    fields.some(
      (field) =>
        Object.prototype.hasOwnProperty.call(patch.plain, field) ||
        Object.prototype.hasOwnProperty.call(patch.incs, field),
    ),
  );
  const newKeys = uniqueKeysOf(merged, ref.unique);
  if (uniqueAffected) await assertUniqueKeysAvailable(db, ref, newKeys, id);

  const timestamp = new Date(nowMs).toISOString();

  if (incEntries.length === 0) {
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          "UPDATE app_records SET data = ?, updated_at = ? WHERE slug = ? AND collection = ? AND id = ?",
        )
        .bind(
          JSON.stringify(merged),
          timestamp,
          ref.slug,
          ref.collection,
          id,
        ),
    ];
    if (uniqueAffected) {
      statements.push(...replaceUniqueStatements(db, ref, id, newKeys));
    }
    try {
      const results = await db.batch(statements);
      const changes = Number(results[0]?.meta.changes ?? 0);
      if (changes === 0) return null;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
      }
      throw error;
    }
    return getAppRecord(db, ref.slug, ref.collection, id);
  }

  // Build one conditional UPDATE. Plain fields are set through json(?) so their
  // JSON types survive; inc fields are recomputed from the row in SQL.
  const setParts: string[] = [];
  const params: unknown[] = [];
  for (const [field, value] of Object.entries(patch.plain)) {
    assertFieldName(field);
    setParts.push(`'$.${field}', json(?)`);
    params.push(JSON.stringify(value));
  }
  for (const [field, operation] of incEntries) {
    assertFieldName(field);
    setParts.push(
      `'$.${field}', COALESCE(json_extract(data, '$.${field}'), 0) + ?`,
    );
    params.push(operation.$inc);
  }
  let sql =
    `UPDATE app_records SET data = json_set(data, ${setParts.join(", ")}), ` +
    "updated_at = ? WHERE slug = ? AND collection = ? AND id = ?";
  params.push(timestamp, ref.slug, ref.collection, id);
  const conditions: string[] = [];
  for (const [field, operation] of incEntries) {
    conditions.push(
      `(json_type(data, '$.${field}') IS NULL OR json_type(data, '$.${field}') IN ('null', 'integer', 'real'))`,
    );
    if (operation.$min !== undefined) {
      conditions.push(
        `COALESCE(json_extract(data, '$.${field}'), 0) + ? >= ?`,
      );
      params.push(operation.$inc, operation.$min);
    }
  }
  sql += ` AND ${conditions.join(" AND ")}`;

  let updated = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await db.prepare(sql).bind(...params).run();
    if (Number(result.meta.changes ?? 0) > 0) {
      updated = true;
      break;
    }
    const fresh = await getAppRecord(db, ref.slug, ref.collection, id);
    if (!fresh) return null;
    const reason = incFailure(fresh, incEntries);
    if (reason) throw new AtomsDbError("DB_VALIDATION", reason);
  }
  if (!updated) throw new AtomsDbError("DB_VALIDATION", "低于最小值");

  if (uniqueAffected) {
    try {
      await db.batch(replaceUniqueStatements(db, ref, id, newKeys));
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
      }
      throw error;
    }
  }
  return getAppRecord(db, ref.slug, ref.collection, id);
}

export async function removeAppRecord(
  db: D1Database,
  slug: string,
  collection: string,
  id: string,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        "DELETE FROM app_records WHERE slug = ? AND collection = ? AND id = ?",
      )
      .bind(slug, collection, id),
    db
      .prepare(
        "DELETE FROM app_unique WHERE slug = ? AND collection = ? AND record_id = ?",
      )
      .bind(slug, collection, id),
  ]);
  return Number(results[0]?.meta.changes ?? 0) > 0;
}
