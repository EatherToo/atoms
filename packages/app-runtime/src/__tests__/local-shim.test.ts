// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "parse5";
import {
  applyQuery,
  validateQuery,
  type AtomsDbQuery,
  type AtomsDbRecord,
} from "../engine/index.js";
import { createLocalAtomsDb } from "../local-db.js";
import { composeExportHtml } from "../compose.js";
import type { StorageLike } from "../api.js";

const manifest = {
  collections: {
    notes: { unique: [], maxRows: 500 },
    slots: { unique: [["slot", "phone"]], maxRows: 500 },
    limited: { unique: [], maxRows: 2 },
  },
};

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

async function messageOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

function seed(namespace: string, collection: string, rows: AtomsDbRecord[]): void {
  localStorage.setItem(`atoms.local.${namespace}.${collection}`, JSON.stringify(rows));
}

function headInner(html: string): string {
  const document = parse(html, { sourceCodeLocationInfo: true }) as any;
  const htmlNode = document.childNodes.find((node: any) => node.tagName === "html");
  const head = htmlNode.childNodes.find((node: any) => node.tagName === "head");
  return html.slice(head.sourceCodeLocation.startTag.endOffset, head.sourceCodeLocation.endTag.startOffset);
}

function bodyInner(html: string): string {
  const start = html.indexOf("<body>") + "<body>".length;
  const end = html.lastIndexOf("</body>");
  return html.slice(start, end);
}

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete (window as unknown as { atoms?: unknown }).atoms;
});

describe("createLocalAtomsDb", () => {
  it("exposes collection methods returning promises and stores under atoms.local.<ns>.<collection>", async () => {
    const db = createLocalAtomsDb("p-test", localStorage, manifest);
    expect(db.inc(1)).toEqual({ $inc: 1 });
    expect(db.inc(1, { min: 0 })).toEqual({ $inc: 1, $min: 0 });
    const inserted = await db.collection("notes").insert({ title: "a", count: 0 });
    expect(typeof inserted.then).toBe("undefined");
    expect(inserted.id).toMatch(/^r[0-9a-z]+$/);
    expect(Number.isNaN(Date.parse(inserted.createdAt))).toBe(false);
    expect(inserted.updatedAt).toBe(inserted.createdAt);
    expect(inserted).toMatchObject({ title: "a", count: 0 });
    const raw = localStorage.getItem("atoms.local.p-test.notes");
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!)[0].id).toBe(inserted.id);
    expect(localStorage.getItem("atoms.local.other.notes")).toBeNull();
  });

  it("ignores reserved fields on insert but rejects them in patches", async () => {
    const db = createLocalAtomsDb("p", localStorage, manifest);
    const notes = db.collection("notes");
    const inserted = await notes.insert({
      id: "fake",
      createdAt: "fake",
      updatedAt: "fake",
      title: "ok",
    });
    expect(inserted.id).not.toBe("fake");
    expect(inserted.title).toBe("ok");
    for (const field of ["id", "createdAt", "updatedAt"]) {
      expect(await codeOf(notes.update(inserted.id, { [field]: "x" }))).toBe("DB_VALIDATION");
    }
    expect(await notes.get(inserted.id)).toEqual(inserted);
  });

  it("supports get / update / remove and their not-found semantics", async () => {
    const db = createLocalAtomsDb("p", localStorage, manifest);
    const notes = db.collection("notes");
    const inserted = await notes.insert({ title: "a", count: 1 });
    expect(await notes.get(inserted.id)).toEqual(inserted);
    const updated = await notes.update(inserted.id, { title: "b" });
    expect(updated).toMatchObject({ id: inserted.id, title: "b", count: 1, createdAt: inserted.createdAt });
    expect(await notes.update("missing", { title: "x" })).toBeNull();
    expect(await notes.remove("missing")).toBe(false);
    expect(await notes.remove(inserted.id)).toBe(true);
    expect(await notes.get(inserted.id)).toBeNull();
    expect(await notes.remove(inserted.id)).toBe(false);
  });

  it("lists with the same where/orderBy/offset/limit semantics as applyQuery", async () => {
    const rows: AtomsDbRecord[] = [
      { id: "r3", createdAt: "2024-01-03T00:00:00.000Z", updatedAt: "2024-01-03T00:00:00.000Z", name: "beta", n: 2, slot: "b", note: null },
      { id: "r1", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-05T00:00:00.000Z", name: "alpha", n: 10, slot: "a" },
      { id: "r2", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-04T00:00:00.000Z", name: "alpine", n: 1, slot: "a", note: null },
      { id: "r4", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-02T00:00:00.000Z", name: "alpha", n: 1, slot: "b" },
    ];
    seed("p", "notes", rows);
    const notes = createLocalAtomsDb("p", localStorage, manifest).collection("notes");
    const queries: AtomsDbQuery[] = [
      {},
      { where: { slot: "a" } },
      { where: { note: null } },
      { where: { slot: "a", note: null } },
      { orderBy: ["n", "asc"] as [string, "asc"] },
      { orderBy: ["n", "desc"] as [string, "desc"] },
      { orderBy: ["note", "asc"] as [string, "asc"] },
      { orderBy: ["note", "desc"] as [string, "desc"] },
      { orderBy: ["name", "asc"] as [string, "asc"] },
      { limit: 2 },
      { offset: 1, limit: 2 },
      { offset: 99 },
    ];
    for (const query of queries) {
      expect(await notes.list(query)).toEqual(applyQuery(rows, validateQuery(query)));
    }
    expect(await notes.count()).toBe(4);
    expect(await notes.count({ slot: "a" })).toBe(2);
    expect(await notes.count({ note: null })).toBe(4);
  });

  it("rejects invalid collection names, undeclared collections, queries and fields", async () => {
    const db = createLocalAtomsDb("p", localStorage, manifest);
    expect(await codeOf(db.collection("nope").list())).toBe("DB_VALIDATION");
    expect(await codeOf(db.collection("Bad").list())).toBe("DB_VALIDATION");
    const notes = db.collection("notes");
    expect(await codeOf(notes.list({ limit: 0 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.list({ limit: 501 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.list({ offset: -1 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.list({ where: { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1 } }))).toBe(
      "DB_VALIDATION",
    );
    expect(await codeOf(notes.list({ where: { "a.b": 1 } }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.list({ orderBy: ["a.b", "asc"] }))).toBe("DB_VALIDATION");
    expect(
      await codeOf(notes.list({ orderBy: ["id", "sideways"] } as unknown as AtomsDbQuery)),
    ).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ "x') --": 1 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ a: { b: { c: { d: 1 } } } }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ a: () => 1 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ a: Number.NaN }))).toBe("DB_VALIDATION");
    // reserved fields are allowed as query keys
    expect(await notes.list({ where: { id: "missing" } })).toEqual([]);
  });

  it("enforces field count, depth and 4KB limits", async () => {
    const notes = createLocalAtomsDb("p", localStorage, manifest).collection("notes");
    const ok: Record<string, number> = {};
    for (let index = 0; index < 32; index++) ok[`f${index}`] = index;
    expect((await notes.insert(ok)).f0).toBe(0);
    expect(await codeOf(notes.insert({ ...ok, extra: 1 }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ a: { b: { c: { d: 1 } } } }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.insert({ a: [[[1]]] }))).toBe("DB_VALIDATION");
    const value = "x".repeat(4096 - '{"s":""}'.length);
    expect((await notes.insert({ s: value })).s).toBe(value);
    expect(await codeOf(notes.insert({ s: "x".repeat(4097 - '{"s":""}'.length) }))).toBe("DB_LIMIT");
  });

  it("enforces manifest maxRows", async () => {
    const limited = createLocalAtomsDb("p", localStorage, manifest).collection("limited");
    await limited.insert({ a: 1 });
    await limited.insert({ a: 2 });
    expect(await codeOf(limited.insert({ a: 3 }))).toBe("DB_LIMIT");
    expect(await limited.count()).toBe(2);
  });

  it("enforces unique constraints on insert and update, including missing fields", async () => {
    const slots = createLocalAtomsDb("p", localStorage, manifest).collection("slots");
    const first = await slots.insert({ slot: "A1", phone: "123" });
    expect(await codeOf(slots.insert({ slot: "A1", phone: "123" }))).toBe("DB_UNIQUE");
    // A unique spec is a field combination, not a separate constraint per field.
    expect(await slots.insert({ slot: "A2", phone: "123" })).toMatchObject({ slot: "A2" });
    expect(await slots.insert({ slot: "A1", phone: "456" })).toMatchObject({ phone: "456" });
    // updating onto an existing key conflicts
    expect(await codeOf(slots.update(first.id, { phone: "456" }))).toBe("DB_UNIQUE");
    // updating a record to values that only match itself succeeds
    expect(await slots.update(first.id, { phone: "123" })).toMatchObject({ phone: "123" });
    // replacing the old key frees it for another record
    await slots.update(first.id, { phone: "999" });
    expect(await slots.insert({ slot: "A1", phone: "123" })).toMatchObject({ phone: "123" });
    // missing/null fields participate in the unique key as an empty string
    const missing1 = await slots.insert({ slot: "B1" });
    expect(await codeOf(slots.insert({ slot: "B1" }))).toBe("DB_UNIQUE");
    expect(await codeOf(slots.insert({ slot: "B1", phone: null }))).toBe("DB_UNIQUE");
    await slots.remove(missing1.id);
    expect(await slots.insert({ slot: "B1" })).toMatchObject({ slot: "B1" });
  });

  it("applies $inc semantics and rejects invalid targets", async () => {
    const notes = createLocalAtomsDb("p", localStorage, manifest).collection("notes");
    const inserted = await notes.insert({ text: "x" });
    const withInc = await notes.update(inserted.id, { count: { $inc: 2 } });
    expect(withInc?.count).toBe(2);
    const fromNull = await notes.update(inserted.id, { count: null });
    expect(fromNull?.count).toBeNull();
    expect((await notes.update(inserted.id, { count: { $inc: 1, $min: 1 } }))?.count).toBe(1);
    expect(await codeOf(notes.update(inserted.id, { count: { $inc: -2, $min: 0 } }))).toBe(
      "DB_VALIDATION",
    );
    expect(await messageOf(notes.update(inserted.id, { count: { $inc: -2, $min: 0 } }))).toBe(
      "低于最小值",
    );
    expect((await notes.update(inserted.id, { count: { $inc: -2 } }))?.count).toBe(-1);
    const stringy = await notes.insert({ text: "string", count: "1" });
    expect(await codeOf(notes.update(stringy.id, { count: { $inc: 1 } }))).toBe("DB_VALIDATION");
    expect(await messageOf(notes.update(stringy.id, { count: { $inc: 1 } }))).toBe("字段类型不可增减");
    const bool = await notes.insert({ flag: true });
    expect(await codeOf(notes.update(bool.id, { flag: { $inc: 1 } }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.update(inserted.id, { count: { $inc: "1" } }))).toBe("DB_VALIDATION");
    expect(await codeOf(notes.update(inserted.id, { meta: { count: { $inc: 1 } } }))).toBe(
      "DB_VALIDATION",
    );
    const combined = await notes.update(inserted.id, { title: "new", count: { $inc: 10 } });
    expect(combined).toMatchObject({ title: "new", count: 9 });
  });

  it("persists data across factory instances and isolates namespaces", async () => {
    const first = createLocalAtomsDb("ns-a", localStorage, manifest).collection("notes");
    const inserted = await first.insert({ title: "persisted" });
    const again = createLocalAtomsDb("ns-a", localStorage, manifest).collection("notes");
    expect(await again.get(inserted.id)).toEqual(inserted);
    const other = createLocalAtomsDb("ns-b", localStorage, manifest).collection("notes");
    expect(await other.list()).toEqual([]);
  });

  it("maps QuotaExceededError to DB_LIMIT", async () => {
    const storage: StorageLike = {
      getItem: () => "[]",
      setItem: () => {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      },
    };
    const notes = createLocalAtomsDb("p", storage, manifest).collection("notes");
    expect(await codeOf(notes.insert({ a: 1 }))).toBe("DB_LIMIT");
  });

  it("accepts studio-style manifest arrays and defaults maxRows/unique", async () => {
    const db = createLocalAtomsDb("p", localStorage, [
      { name: "notes", unique: [["email"]], maxRows: 500 },
      { name: "plain" },
    ]);
    await db.collection("notes").insert({ email: "a@b.c" });
    expect(await codeOf(db.collection("notes").insert({ email: "a@b.c" }))).toBe("DB_UNIQUE");
    await db.collection("plain").insert({ a: 1 });
    expect(await db.collection("plain").count()).toBe(1);
  });
});

describe("composed export HTML shim", () => {
  it("executes in jsdom against localStorage using the atoms-backend manifest", async () => {
    const app =
      '<!doctype html><html><head><script type="application/json" id="atoms-backend">' +
      JSON.stringify({ collections: { notes: { maxRows: 1 }, emails: { unique: [["email"]] } } }) +
      "</script><title>x</title></head><body><p>hi</p></body></html>";
    const html = composeExportHtml(app, "p-compose");
    document.head.innerHTML = headInner(html);
    document.body.innerHTML = bodyInner(html);
    const script = document.getElementById("atoms-runtime");
    expect(script).toBeTruthy();
    new Function(script!.textContent ?? "")();

    const atoms = (window as unknown as { atoms: { db: ReturnType<typeof createLocalAtomsDb> } }).atoms;
    expect(atoms.db).toBeTruthy();
    const notes = atoms.db.collection("notes");
    const inserted = await notes.insert({ title: "from shim" });
    expect(inserted).toMatchObject({ title: "from shim" });
    expect(localStorage.getItem("atoms.local.p-compose.notes")).toContain("from shim");
    expect(await codeOf(notes.insert({ title: "second" }))).toBe("DB_LIMIT");
    const emails = atoms.db.collection("emails");
    await emails.insert({ email: "a@b.c" });
    expect(await codeOf(emails.insert({ email: "a@b.c" }))).toBe("DB_UNIQUE");
    expect(await emails.count()).toBe(1);
  });
});
