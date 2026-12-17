import { describe, expect, it } from "vitest";
import { applyQuery, validateQuery } from "@atoms/app-runtime/engine";
import {
  call,
  createPublished,
  jsonBody,
  makeEnv,
  type TestEnv,
} from "../test-utils/harness";
import type { TestD1 } from "../test-utils/d1";

const SLUG = "app-db";
const MANIFEST = {
  collections: {
    items: { unique: [["code"]], maxRows: 200 },
    notes: {},
    pairs: { unique: [["slot", "phone"]] },
  },
};

interface AppFixture {
  env: TestEnv;
  db: TestD1;
  ownerToken: string;
}

async function newApp(overrides: Record<string, unknown> = {}): Promise<AppFixture> {
  const { env, db } = makeEnv();
  const { ownerToken } = await createPublished(env, SLUG, {
    manifest: MANIFEST,
    ...overrides,
  });
  return { env, db, ownerToken };
}

function listPath(collection: string, params: Record<string, unknown> = {}): string {
  const search = new URLSearchParams();
  if (params.where !== undefined) search.set("where", JSON.stringify(params.where));
  if (params.orderBy !== undefined) search.set("orderBy", String(params.orderBy));
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  const query = search.toString();
  return `/s/${SLUG}/api/db/${collection}${query ? `?${query}` : ""}`;
}

function engineQuery(params: Record<string, unknown>) {
  const copy: Record<string, unknown> = { ...params };
  if (typeof copy.orderBy === "string") {
    const [field, direction] = copy.orderBy.split(":");
    copy.orderBy = [field, direction];
  }
  return validateQuery(copy);
}

async function insert(
  env: TestEnv,
  collection: string,
  record: Record<string, unknown>,
): Promise<Response> {
  return call(env, `/s/${SLUG}/api/db/${collection}`, {
    method: "POST",
    body: { record },
  });
}

async function insertOk(env: TestEnv, collection: string, record: Record<string, unknown>): Promise<any> {
  const response = await insert(env, collection, record);
  const body = await jsonBody(response);
  if (response.status !== 201) {
    throw new Error(`insert failed: ${response.status} ${JSON.stringify(body)}`);
  }
  return body.data.item;
}

describe("app data API · routing, auth-free access and error mapping", () => {
  it("returns no-store on every response and 404 for a missing release", async () => {
    const { env } = makeEnv();
    const missing = await call(env, "/s/missing-release/api/db/items");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect((await jsonBody(missing)).error.code).toBe("NOT_FOUND");
  });

  it("rejects collections outside the manifest and reports no-store", async () => {
    const { env } = await newApp();
    const unknown = await call(env, `/s/${SLUG}/api/db/nope`);
    expect(unknown.status).toBe(422);
    expect(unknown.headers.get("cache-control")).toBe("no-store");
    const body = await jsonBody(unknown);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("DB_VALIDATION");

    const uppercase = await call(env, `/s/${SLUG}/api/db/Items`);
    expect(uppercase.status).toBe(422);
  });

  it("inserts records with server-generated ids and timestamps, ignoring reserved input fields", async () => {
    const { env } = await newApp();
    const response = await insert(env, "notes", {
      text: "hello",
      id: "client-id",
      createdAt: "client-time",
      updatedAt: "client-time",
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await jsonBody(response);
    const item = body.data.item;
    expect(item.id).toMatch(/^r[0-9a-z]+$/);
    expect(item.id).not.toBe("client-id");
    expect(item.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(item.updatedAt).toBe(item.createdAt);
    expect(item.text).toBe("hello");
    expect(item).not.toHaveProperty("client-id");

    const fetched = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`);
    expect(fetched.status).toBe(200);
    expect((await jsonBody(fetched)).data.item).toEqual(item);

    const missing = await call(env, `/s/${SLUG}/api/db/notes/does-not-exist`);
    expect(missing.status).toBe(404);
    expect((await jsonBody(missing)).error.code).toBe("NOT_FOUND");
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects invalid record shapes/names without changing data", async () => {
    const { env, db } = await newApp();
    const fieldNames = ["a.b", "x') --", "a[0]", "$inc", "1bad"];
    for (const name of fieldNames) {
      const response = await insert(env, "notes", { [name]: 1 });
      expect(response.status).toBe(422);
      expect((await jsonBody(response)).error.code).toBe("DB_VALIDATION");
    }
    const item = await insertOk(env, "notes", { ok: true });
    const badIncField = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { "x') --": { $inc: 1 } } },
    });
    expect(badIncField.status).toBe(422);
    expect((await jsonBody(badIncField)).error.code).toBe("DB_VALIDATION");
    const afterBadInc = (await jsonBody(await call(env, `/s/${SLUG}/api/db/notes/${item.id}`))).data.item;
    expect(afterBadInc).toEqual(item);

    const manyFields = Object.fromEntries(
      Array.from({ length: 33 }, (_, index) => [`f${index}`, index]),
    );
    expect((await insert(env, "notes", manyFields)).status).toBe(422);

    const deep = await insert(env, "notes", { a: { b: { c: { d: 1 } } } });
    expect(deep.status).toBe(422);

    const tooLarge = await insert(env, "notes", { text: "x".repeat(5000) });
    expect(tooLarge.status).toBe(413);
    expect((await jsonBody(tooLarge)).error.code).toBe("DB_LIMIT");

    const row = db.sqlite.prepare("SELECT COUNT(*) AS count FROM app_records WHERE slug = ?").get(SLUG) as { count: number };
    expect(Number(row.count)).toBe(1);
  });

  it("limits the request body to 16KB with DB_LIMIT", async () => {
    const { env } = await newApp();
    const rawBody = JSON.stringify({ record: { text: "x".repeat(17000) } });
    expect(new TextEncoder().encode(rawBody).length).toBeGreaterThan(16384);
    const response = await call(env, `/s/${SLUG}/api/db/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      rawBody,
    });
    expect(response.status).toBe(413);
    expect((await jsonBody(response)).error.code).toBe("DB_LIMIT");

    const badJson = await call(env, `/s/${SLUG}/api/db/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      rawBody: "{not json",
    });
    expect(badJson.status).toBe(422);
    expect((await jsonBody(badJson)).error.code).toBe("DB_VALIDATION");
  });
});

describe("app data API · query pushdown and parity with applyQuery", () => {
  const rows = [
    { code: "a1", name: "Alpha", n: 1, flag: true, tag: "red" },
    { code: "a2", name: "beta", n: 2, flag: false, tag: null },
    { code: "a3", name: "Gamma", n: 10, flag: true },
    { code: "a4", name: "delta", n: null, flag: false, tag: "blue" },
    { code: "a5", name: "", n: 1.5, tag: "red" },
    { code: "a6", n: 3, tag: "red" },
  ];

  async function seed(): Promise<AppFixture> {
    const fixture = await newApp({ initialData: { items: rows } });
    return fixture;
  }

  it("matches the engine for where/orderBy/limit/offset including null and missing fields", async () => {
    const { env } = await seed();
    const allResponse = await call(env, listPath("items", { limit: 500 }));
    const all = (await jsonBody(allResponse)).data.items as any[];
    expect(all).toHaveLength(rows.length);

    const cases: Array<Record<string, unknown>> = [
      {},
      { where: { tag: null } },
      { where: { flag: true } },
      { where: { flag: false, tag: null } },
      { where: { name: "Alpha" } },
      { where: { n: 1 } },
      { where: { n: 1.5 } },
      { where: { flag: 1 } },
      { where: { n: true } },
      { orderBy: "name:asc" },
      { orderBy: "name:desc", limit: 3, offset: 1 },
      { orderBy: "n:asc" },
      { orderBy: "n:desc", limit: 4 },
      { orderBy: "tag:asc", where: { flag: true } },
      { orderBy: "createdAt:desc", limit: 2, offset: 1 },
      { orderBy: "createdAt:asc", limit: 3, offset: 2 },
      { orderBy: "updatedAt:asc" },
      { orderBy: "id:desc", limit: 2 },
      { where: { tag: null }, orderBy: "name:asc" },
      { limit: 2, offset: 100 },
    ];
    cases.push(
      { where: { id: all[0].id } },
      { where: { createdAt: all[0].createdAt } },
      { where: { createdAt: null } },
      { orderBy: "id:asc", where: { id: all[0].id } },
    );

    for (const params of cases) {
      const response = await call(env, listPath("items", params));
      expect(response.status).toBe(200);
      const body = await jsonBody(response);
      const normalized = engineQuery(params);
      const expected = applyQuery(all, normalized);
      const expectedTotal = applyQuery(all, { ...normalized, limit: 1000, offset: 0 }).length;
      expect(body.data.items).toEqual(expected);
      expect(body.data.total).toBe(expectedTotal);
    }
  });

  it("binds where values and pushes json_extract into SQL", async () => {
    const { env, db } = await seed();
    db.clearLog();
    const response = await call(env, listPath("items", { where: { name: "Alpha" } }));
    expect(response.status).toBe(200);
    const selectQueries = db.log.filter((entry) => entry.sql.includes("json_extract"));
    expect(selectQueries.length).toBeGreaterThan(0);
    for (const query of selectQueries) {
      expect(query.sql).toContain("json_extract(data");
      expect(query.sql).not.toContain("Alpha");
    }
    expect(selectQueries.some((query) => query.params.includes("Alpha"))).toBe(true);
    // Values and injection-like strings are never interpolated into the SQL text.
    const injected = await call(env, listPath("items", { where: { name: "x') OR 1=1 --" } }));
    expect(injected.status).toBe(200);
    expect((await jsonBody(injected)).data.items).toEqual([]);
    expect(db.log.every((entry) => !entry.sql.includes("OR 1=1"))).toBe(true);
  });

  it("pushes default/createdAt/updatedAt ordering and paging into SQL, but sorts business fields in memory", async () => {
    const { env, db } = await seed();

    db.clearLog();
    await call(env, listPath("items", { where: { flag: true }, orderBy: "name:desc", limit: 1 }));
    const businessOrderSql = db.log.filter((entry) => entry.sql.includes("FROM app_records"));
    expect(businessOrderSql.length).toBeGreaterThan(0);
    for (const entry of businessOrderSql) {
      expect(entry.sql).not.toContain("ORDER BY");
      expect(entry.sql).not.toContain("LIMIT");
    }

    db.clearLog();
    await call(env, listPath("items", { orderBy: "createdAt:desc", limit: 2, offset: 1 }));
    const pushed = db.log.find((entry) => entry.sql.includes("ORDER BY created_at DESC"));
    expect(pushed).toBeDefined();
    expect(pushed!.sql).toContain("LIMIT ? OFFSET ?");
    expect(pushed!.sql).toContain("id ASC");
    expect(pushed!.params.slice(-2)).toEqual([2, 1]);
  });

  it("matches applyQuery when D1 JSON functions are unavailable by falling back to memory", async () => {
    const { env, db } = await seed();
    const all = (await jsonBody(await call(env, listPath("items", { limit: 500 })))).data.items;
    const originalPrepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      if (sql.includes("json_extract")) throw new Error("JSON functions unavailable");
      return originalPrepare(sql);
    }) as typeof db.prepare;

    const params = { where: { tag: null }, orderBy: "name:desc", limit: 1, offset: 0 };
    const response = await call(env, listPath("items", params));
    expect(response.status).toBe(200);
    const body = await jsonBody(response);
    const normalized = engineQuery(params);
    expect(body.data.items).toEqual(applyQuery(all, normalized));
    expect(body.data.total).toBe(2);

    const countCorrect = await call(env, `/s/${SLUG}/api/db/items/count?where=${encodeURIComponent(JSON.stringify({ tag: null }))}`);
    expect(countCorrect.status).toBe(200);
    expect((await jsonBody(countCorrect)).data.count).toBe(2);
  });

  it("validates query parameters and count uses COUNT(*)", async () => {
    const { env, db } = await seed();
    const sixKeys = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };
    expect((await call(env, listPath("items", { where: sixKeys }))).status).toBe(422);
    expect((await call(env, listPath("items", { where: { "a.b": 1 } }))).status).toBe(422);
    expect((await call(env, listPath("items", { orderBy: "name:up" }))).status).toBe(422);
    expect((await call(env, listPath("items", { limit: 0 }))).status).toBe(422);
    expect((await call(env, listPath("items", { limit: 501 }))).status).toBe(422);
    expect((await call(env, listPath("items", { offset: -1 }))).status).toBe(422);
    const badWhere = await call(env, `/s/${SLUG}/api/db/items?where=%7Bbad`);
    expect(badWhere.status).toBe(422);
    expect((await jsonBody(badWhere)).error.code).toBe("DB_VALIDATION");

    db.clearLog();
    const countResponse = await call(
      env,
      `/s/${SLUG}/api/db/items/count?where=${encodeURIComponent(JSON.stringify({ tag: null }))}`,
    );
    expect(countResponse.status).toBe(200);
    expect((await jsonBody(countResponse)).data.count).toBe(2);
    const log = db.log.map((entry) => entry.sql);
    expect(log.some((sql) => /COUNT\(\*\)/i.test(sql))).toBe(true);
    expect(log.every((sql) => !/SELECT id,\s*data/i.test(sql))).toBe(true);

    const countAll = await call(env, `/s/${SLUG}/api/db/items/count`);
    expect((await jsonBody(countAll)).data.count).toBe(rows.length);
  });
});

describe("app data API · insert, update, remove and uniqueness", () => {
  it("enforces unique constraints on insert and update and frees keys on remove", async () => {
    const { env } = await newApp();
    const first = await insert(env, "items", { code: "u1", name: "one" });
    expect(first.status).toBe(201);
    const firstItem = (await jsonBody(first)).data.item;

    const dup = await insert(env, "items", { code: "u1", name: "dup" });
    expect(dup.status).toBe(409);
    expect((await jsonBody(dup)).error.code).toBe("DB_UNIQUE");
    expect(dup.headers.get("cache-control")).toBe("no-store");

    const secondItem = await insertOk(env, "items", { code: "u2", name: "two" });
    // Changing another record to an existing unique value is rejected and leaves it unchanged.
    const conflict = await call(env, `/s/${SLUG}/api/db/items/${firstItem.id}`, {
      method: "PATCH",
      body: { patch: { code: "u2" } },
    });
    expect(conflict.status).toBe(409);
    expect((await jsonBody(conflict)).error.code).toBe("DB_UNIQUE");
    const unchanged = await jsonBody(
      await call(env, `/s/${SLUG}/api/db/items/${firstItem.id}`),
    );
    expect(unchanged.data.item.code).toBe("u1");

    const freed = await call(env, `/s/${SLUG}/api/db/items/${secondItem.id}`, {
      method: "PATCH",
      body: { patch: { code: "u3" } },
    });
    expect(freed.status).toBe(200);
    expect((await jsonBody(freed)).data.item.code).toBe("u3");

    // u2 is now free and u3 is taken.
    expect((await insert(env, "items", { code: "u2" })).status).toBe(201);
    expect((await insert(env, "items", { code: "u3" })).status).toBe(409);

    const removed = await call(env, `/s/${SLUG}/api/db/items/${firstItem.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect((await jsonBody(removed)).data.removed).toBe(true);
    expect((await call(env, `/s/${SLUG}/api/db/items/${firstItem.id}`)).status).toBe(404);
    // Unique key from the removed record is free again.
    expect((await insert(env, "items", { code: "u1" })).status).toBe(201);

    const missing = await call(env, `/s/${SLUG}/api/db/items/nope`, { method: "DELETE" });
    expect(missing.status).toBe(200);
    expect((await jsonBody(missing)).data.removed).toBe(false);
  });

  it("treats missing/null multi-field unique values as equal keys", async () => {
    const { env } = await newApp();
    expect((await insert(env, "pairs", { slot: "s1" })).status).toBe(201);
    const dup = await insert(env, "pairs", { slot: "s1", phone: null });
    expect(dup.status).toBe(409);
    expect((await jsonBody(dup)).error.code).toBe("DB_UNIQUE");
    expect((await insert(env, "pairs", { slot: "s1", phone: "p2" })).status).toBe(201);
    expect((await insert(env, "pairs", { slot: "s2", phone: "p2" })).status).toBe(201);
  });

  it("enforces maxRows with DB_LIMIT", async () => {
    const { env } = makeEnv();
    await createPublished(env, "limits", { manifest: { collections: { items: { maxRows: 2 } } } });
    const post = (name: string) =>
      call(env, "/s/limits/api/db/items", { method: "POST", body: { record: { name } } });
    expect((await post("a")).status).toBe(201);
    expect((await post("b")).status).toBe(201);
    const third = await post("c");
    expect(third.status).toBe(413);
    expect((await jsonBody(third)).error.code).toBe("DB_LIMIT");
    const list = await jsonBody(await call(env, "/s/limits/api/db/items"));
    expect(list.data.total).toBe(2);
  });

  it("ignores reserved insert fields, rejects reserved patch fields, and shallow-merges plain patches", async () => {
    const { env } = await newApp();
    const item = await insertOk(env, "notes", { text: "hello", meta: { x: 1, y: 2 } });

    await new Promise((resolve) => setTimeout(resolve, 5));
    const patched = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { text: "bye", meta: { x: 9 } } },
    });
    expect(patched.status).toBe(200);
    const after = (await jsonBody(patched)).data.item;
    expect(after.text).toBe("bye");
    expect(after.meta).toEqual({ x: 9 });
    expect(after.id).toBe(item.id);
    expect(after.createdAt).toBe(item.createdAt);
    expect(after.updatedAt >= item.updatedAt).toBe(true);

    const reserved = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { id: "other" } },
    });
    expect(reserved.status).toBe(422);
    expect((await jsonBody(reserved)).error.code).toBe("DB_VALIDATION");

    const badField = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { "a.b": 1 } },
    });
    expect(badField.status).toBe(422);

    const nestedInc = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { meta: { inner: { $inc: 1 } } } },
    });
    expect(nestedInc.status).toBe(422);

    const unchanged = (await jsonBody(await call(env, `/s/${SLUG}/api/db/notes/${item.id}`))).data.item;
    expect(unchanged).toEqual(after);

    const missing = await call(env, `/s/${SLUG}/api/db/notes/nope`, {
      method: "PATCH",
      body: { patch: { text: "x" } },
    });
    expect(missing.status).toBe(404);
    expect((await jsonBody(missing)).error.code).toBe("NOT_FOUND");
  });
});

describe("app data API · $inc semantics", () => {
  it("treats a missing or null field as zero on first $inc", async () => {
    const { env } = await newApp();
    const missing = await insertOk(env, "notes", { name: "missing" });
    const first = await call(env, `/s/${SLUG}/api/db/notes/${missing.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 1, $min: 0 } } },
    });
    expect(first.status).toBe(200);
    expect((await jsonBody(first)).data.item.count).toBe(1);

    const nullField = await insertOk(env, "notes", { name: "null", count: null });
    const second = await call(env, `/s/${SLUG}/api/db/notes/${nullField.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 2 } } },
    });
    expect(second.status).toBe(200);
    expect((await jsonBody(second)).data.item.count).toBe(2);
  });

  it("adds numbers, allows negative results without min, and rejects non-numeric fields", async () => {
    const { env } = await newApp();
    const numeric = await insertOk(env, "notes", { name: "num", count: 5 });
    const added = await call(env, `/s/${SLUG}/api/db/notes/${numeric.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 2.5 } } },
    });
    expect((await jsonBody(added)).data.item.count).toBe(7.5);

    const negative = await insertOk(env, "notes", { name: "neg", count: 0 });
    const belowZero = await call(env, `/s/${SLUG}/api/db/notes/${negative.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: -5 } } },
    });
    expect((await jsonBody(belowZero)).data.item.count).toBe(-5);

    const stringField = await insertOk(env, "notes", { name: "str", count: "5" });
    const badType = await call(env, `/s/${SLUG}/api/db/notes/${stringField.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 1 } } },
    });
    expect(badType.status).toBe(422);
    const badBody = await jsonBody(badType);
    expect(badBody.error.code).toBe("DB_VALIDATION");
    expect(badBody.error.message).toContain("字段类型不可增减");
    const unchanged = (await jsonBody(await call(env, `/s/${SLUG}/api/db/notes/${stringField.id}`))).data.item;
    expect(unchanged.count).toBe("5");

    const unknown = await call(env, `/s/${SLUG}/api/db/notes/${stringField.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 1, $min: 0 } } },
    });
    expect(unknown.status).toBe(422);
  });

  it("applies the $min boundary and never writes below the minimum", async () => {
    const { env } = await newApp();
    const item = await insertOk(env, "notes", { name: "min", count: 1 });
    const toZero = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: -1, $min: 0 } } },
    });
    expect(toZero.status).toBe(200);
    expect((await jsonBody(toZero)).data.item.count).toBe(0);

    const belowMin = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { count: { $inc: -1, $min: 0 } } },
    });
    expect(belowMin.status).toBe(422);
    const body = await jsonBody(belowMin);
    expect(body.error.code).toBe("DB_VALIDATION");
    expect(body.error.message).toContain("低于最小值");
    const unchanged = (await jsonBody(await call(env, `/s/${SLUG}/api/db/notes/${item.id}`))).data.item;
    expect(unchanged.count).toBe(0);
  });

  it("supports plain + inc in one patch and multiple inc fields", async () => {
    const { env } = await newApp();
    const item = await insertOk(env, "notes", { name: "mix", count: 0, a: 1, b: 2 });
    const response = await call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
      method: "PATCH",
      body: { patch: { name: "mix2", count: { $inc: 3 }, a: { $inc: 1 }, b: { $inc: -1 } } },
    });
    expect(response.status).toBe(200);
    const updated = (await jsonBody(response)).data.item;
    expect(updated.name).toBe("mix2");
    expect(updated.count).toBe(3);
    expect(updated.a).toBe(2);
    expect(updated.b).toBe(1);
  });

  it("returns 404 for $inc on a missing record", async () => {
    const { env } = await newApp();
    const response = await call(env, `/s/${SLUG}/api/db/notes/missing`, {
      method: "PATCH",
      body: { patch: { count: { $inc: 1 } } },
    });
    expect(response.status).toBe(404);
    expect((await jsonBody(response)).error.code).toBe("NOT_FOUND");
  });

  it("serialises 20 concurrent decrements of 10 slots into exactly 10 successes", async () => {
    const { env } = await newApp();
    const item = await insertOk(env, "notes", { name: "race", count: 10 });
    const ip = "203.0.113.77";
    const requests = Array.from({ length: 20 }, () =>
      call(env, `/s/${SLUG}/api/db/notes/${item.id}`, {
        method: "PATCH",
        body: { patch: { count: { $inc: -1, $min: 0 } } },
        ip,
      }),
    );
    const responses = await Promise.all(requests);
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(10);
    expect(statuses.filter((status) => status === 422)).toHaveLength(10);
    const timeout = responses.filter((response) => response.status === 429);
    expect(timeout).toHaveLength(0);
    const final = (await jsonBody(await call(env, `/s/${SLUG}/api/db/notes/${item.id}`))).data.item;
    expect(final.count).toBe(0);
  });

  it("allows exactly one concurrent insert for the same composite unique key", async () => {
    const { env } = await newApp();
    const requests = Array.from({ length: 2 }, () =>
      call(env, `/s/${SLUG}/api/db/pairs`, {
        method: "POST",
        body: { record: { slot: "race", phone: "123" } },
      }),
    );
    const responses = await Promise.all(requests);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    const list = await jsonBody(await call(env, `/s/${SLUG}/api/db/pairs`));
    expect(list.data.total).toBe(1);
  });
});

describe("app data API · rate limiting", () => {
  it("returns 429 DB_RATE_LIMITED after 240 reads from one IP and still sets no-store", async () => {
    const { env } = await newApp();
    const ip = "203.0.113.91";
    for (let index = 0; index < 240; index++) {
      const response = await call(env, `/s/${SLUG}/api/db/notes`, { ip });
      expect(response.status).toBe(200);
    }
    const limited = await call(env, `/s/${SLUG}/api/db/notes`, { ip });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect((await jsonBody(limited)).error.code).toBe("DB_RATE_LIMITED");

    const otherIp = await call(env, `/s/${SLUG}/api/db/notes`, { ip: "203.0.113.92" });
    expect(otherIp.status).toBe(200);
  });

  it("returns 429 DB_RATE_LIMITED after 60 writes from one IP", async () => {
    const { env } = await newApp();
    const ip = "203.0.113.90";
    for (let index = 0; index < 60; index++) {
      const response = await call(env, `/s/${SLUG}/api/db/notes`, {
        method: "POST",
        body: { record: { index } },
        ip,
      });
      expect(response.status).toBe(201);
    }
    const limited = await call(env, `/s/${SLUG}/api/db/notes`, {
      method: "POST",
      body: { record: { index: 61 } },
      ip,
    });
    expect(limited.status).toBe(429);
    expect((await jsonBody(limited)).error.code).toBe("DB_RATE_LIMITED");
    expect(limited.headers.get("cache-control")).toBe("no-store");
  });

  it("uses the configured rate limit binding with the documented key", async () => {
    const keys: string[] = [];
    const binding = {
      limit: async (options: { key: string }) => {
        keys.push(options.key);
        return { success: false };
      },
    };
    const { env } = makeEnv({ RL_APP_READ: binding });
    await createPublished(env, SLUG, { manifest: MANIFEST });
    const limited = await call(env, `/s/${SLUG}/api/db/notes`, { ip: "203.0.113.33" });
    expect(limited.status).toBe(429);
    expect((await jsonBody(limited)).error.code).toBe("DB_RATE_LIMITED");
    expect(keys).toContain(`${SLUG}:notes:203.0.113.33`);
  });
});
