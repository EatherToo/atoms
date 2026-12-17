import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../store/dexie";
import { createProject } from "../store/projectStore";
import { commitVersion } from "../store/versionStore";
import type { VersionMeta } from "../store/types";
import { handlePreviewDbRequest, newRecordId } from "./previewDbHandler";

const meta = (collections: VersionMeta["collections"]): VersionMeta => ({
  title: "演示",
  pages: [],
  accent: "#6C5CE7",
  bytes: 1,
  lines: 1,
  fidCount: 0,
  collections,
  warnings: [],
  generatedAt: "2026-01-01T00:00:00.000Z",
  path: "generate",
});

async function setup(collections: VersionMeta["collections"] = [{ name: "bookings", unique: [["slot", "phone"]], maxRows: 5 }]) {
  const project = await createProject({ name: "p", accent: "#000000" });
  await commitVersion({
    projectId: project.id,
    html: "<html></html>",
    label: "生成",
    source: "generate",
    meta: meta(collections),
  });
  return project.id;
}

async function call(projectId: string, method: string, collection: string, args: Record<string, unknown> = {}) {
  return handlePreviewDbRequest(projectId, { method: method as never, collection, args });
}

async function dataOf(projectId: string, method: string, collection: string, args: Record<string, unknown> = {}) {
  const response = await call(projectId, method, collection, args);
  if (!response.ok) throw new Error(response.error.message);
  return response.data;
}

beforeEach(async () => {
  await db.appData.clear();
  await db.versions.clear();
  await db.projects.clear();
});

describe("preview db handler", () => {
  it("inserts records with generated ids/timestamps and ignores reserved input fields", async () => {
    const projectId = await setup();
    const created = await call(projectId, "insert", "bookings", {
      record: { slot: "A1", phone: "123", id: "evil", createdAt: "x", updatedAt: "y" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const record = created.data as Record<string, unknown>;
    expect(record.id).not.toBe("evil");
    expect(String(record.id)).toMatch(/^r[0-9a-z]+$/);
    expect(record.createdAt).toBeTypeOf("string");
    expect(record.slot).toBe("A1");
    expect(await call(projectId, "get", "bookings", { id: record.id })).toMatchObject({ ok: true, data: record });
    expect(await dataOf(projectId, "count", "bookings")).toBe(1);
  });

  it("enforces uniqueness on insert and update", async () => {
    const projectId = await setup();
    const a = await call(projectId, "insert", "bookings", { record: { slot: "A1", phone: "123" } });
    expect(a.ok).toBe(true);
    const dup = await call(projectId, "insert", "bookings", { record: { slot: "A1", phone: "123" } });
    expect(dup).toMatchObject({ ok: false, error: { code: "DB_UNIQUE" } });
    const b = await call(projectId, "insert", "bookings", { record: { slot: "A1", phone: "456" } });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const conflict = await call(projectId, "update", "bookings", {
      id: (b.data as { id: string }).id,
      patch: { phone: "123" },
    });
    expect(conflict).toMatchObject({ ok: false, error: { code: "DB_UNIQUE" } });
    const ok = await call(projectId, "update", "bookings", {
      id: (b.data as { id: string }).id,
      patch: { phone: "789" },
    });
    expect(ok.ok).toBe(true);
  });

  it("applies $inc with the missing/null/number/min rules", async () => {
    const projectId = await setup([{ name: "slots", unique: [], maxRows: 5 }]);
    const inserted = await call(projectId, "insert", "slots", { record: { slot: "A1" } });
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    const id = (inserted.data as { id: string }).id;
    const first = await call(projectId, "update", "slots", { id, patch: { left: { $inc: 1, $min: 0 } } });
    expect(first).toMatchObject({ ok: true, data: { left: 1 } });
    const below = await call(projectId, "update", "slots", { id, patch: { left: { $inc: -2, $min: 0 } } });
    expect(below).toMatchObject({ ok: false, error: { code: "DB_VALIDATION", message: "低于最小值" } });
    const stringField = await call(projectId, "update", "slots", { id, patch: { slot: { $inc: 1 } } });
    expect(stringField).toMatchObject({ ok: false, error: { code: "DB_VALIDATION", message: "字段类型不可增减" } });
    const nullField = await call(projectId, "update", "slots", { id, patch: { left: null } });
    expect(nullField.ok).toBe(true);
    const fromNull = await call(projectId, "update", "slots", { id, patch: { left: { $inc: 2 } } });
    expect(fromNull).toMatchObject({ ok: true, data: { left: 2 } });
  });

  it("enforces maxRows, record size, field names and reserved fields without writing", async () => {
    const projectId = await setup([{ name: "bookings", unique: [], maxRows: 2 }]);
    await call(projectId, "insert", "bookings", { record: { n: 1 } });
    await call(projectId, "insert", "bookings", { record: { n: 2 } });
    expect(await call(projectId, "insert", "bookings", { record: { n: 3 } })).toMatchObject({
      ok: false,
      error: { code: "DB_LIMIT" },
    });
    const injected = await call(projectId, "insert", "bookings", { record: { "a.b": 1 } });
    expect(injected).toMatchObject({ ok: false, error: { code: "DB_VALIDATION" } });
    const huge = await call(projectId, "insert", "bookings", { record: { text: "x".repeat(4096) } });
    expect(huge).toMatchObject({ ok: false, error: { code: "DB_LIMIT" } });
    expect(await dataOf(projectId, "count", "bookings")).toBe(2);
    const reserved = await call(projectId, "update", "bookings", { id: "r1", patch: { id: "x" } });
    expect(reserved).toMatchObject({ ok: false, error: { code: "DB_VALIDATION" } });
  });

  it("validates collection whitelist and query handling", async () => {
    const projectId = await setup([{ name: "bookings", unique: [], maxRows: 5 }]);
    expect(await call(projectId, "list", "unknown")).toMatchObject({ ok: false, error: { code: "DB_VALIDATION" } });
    await call(projectId, "insert", "bookings", { record: { slot: "A1", done: false } });
    await call(projectId, "insert", "bookings", { record: { slot: "A2", done: true } });
    const filtered = await call(projectId, "list", "bookings", { query: { where: { done: false } } });
    expect(filtered).toMatchObject({ ok: true, data: [{ slot: "A1" }] });
    const sorted = await call(projectId, "list", "bookings", { query: { orderBy: ["slot", "desc"], limit: 1 } });
    expect(sorted).toMatchObject({ ok: true, data: [{ slot: "A2" }] });
    const nullWhere = await call(projectId, "list", "bookings", { query: { where: { missing: null } } });
    expect(nullWhere.ok).toBe(true);
    if (nullWhere.ok) expect((nullWhere.data as unknown[]).length).toBe(2);
    const badQuery = await call(projectId, "list", "bookings", { query: { where: { "a.b": 1 } } });
    expect(badQuery).toMatchObject({ ok: false, error: { code: "DB_VALIDATION" } });
  });

  it("update/remove handle missing ids with null/false and update preserves timestamps", async () => {
    const projectId = await setup();
    expect(await call(projectId, "get", "bookings", { id: "nope" })).toEqual({ ok: true, data: null });
    expect(await call(projectId, "update", "bookings", { id: "nope", patch: { a: 1 } })).toEqual({ ok: true, data: null });
    expect(await call(projectId, "remove", "bookings", { id: "nope" })).toEqual({ ok: true, data: false });
    const created = await call(projectId, "insert", "bookings", { record: { slot: "A1", phone: "1" } });
    if (!created.ok) return;
    const record = created.data as { id: string; createdAt: string; updatedAt: string };
    const updated = await call(projectId, "update", "bookings", { id: record.id, patch: { phone: "2" } });
    if (!updated.ok) return;
    expect((updated.data as { createdAt: string }).createdAt).toBe(record.createdAt);
    expect((updated.data as { phone: string }).phone).toBe("2");
    expect(await call(projectId, "remove", "bookings", { id: record.id })).toEqual({ ok: true, data: true });
    expect(await call(projectId, "remove", "bookings", { id: record.id })).toEqual({ ok: true, data: false });
  });

  it("generates distinct-looking record ids", () => {
    const ids = new Set(Array.from({ length: 20 }, () => newRecordId()));
    expect(ids.size).toBe(20);
    expect([...ids].every((id) => /^r[0-9a-z]+$/.test(id))).toBe(true);
  });
});
