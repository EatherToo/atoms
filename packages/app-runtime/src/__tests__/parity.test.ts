// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyQuery, validateQuery, type AtomsDbQuery, type AtomsDbRecord } from "../engine/index.js";
import { createLocalAtomsDb } from "../local-db.js";
import { createRemoteAtomsDb } from "../remote-db.js";
import { PREVIEW_BRIDGE_SOURCE } from "../shim-text.generated.js";
import type { AtomsDbApi } from "../api.js";
import { createMemoryBackend } from "./memory-backend.js";

const MANIFEST = {
  collections: {
    notes: { unique: [], maxRows: 500 },
    slots: { unique: [["slot", "phone"]], maxRows: 500 },
  },
};

const BASE_TIME = Date.UTC(2024, 0, 1, 0, 0, 0);
const PARITY_NS = "parity";

const READ_ROWS: AtomsDbRecord[] = [
  { id: "r3", createdAt: "2024-01-03T00:00:00.000Z", updatedAt: "2024-01-03T00:00:00.000Z", name: "beta", n: 2, slot: "b", note: null, active: true },
  { id: "r1", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-05T00:00:00.000Z", name: "alpha", n: 10, slot: "a", active: true },
  { id: "r2", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-04T00:00:00.000Z", name: "alpine", n: 1, slot: "a", note: null, active: false },
  { id: "r4", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-02T00:00:00.000Z", name: "alpha", n: 1, slot: "b", active: false },
];

type Kind = "engine" | "local" | "preview" | "remote";
const KINDS: Kind[] = ["engine", "local", "preview", "remote"];

interface Adapter {
  kind: Kind;
  db: AtomsDbApi;
  seed(collection: string, rows: AtomsDbRecord[]): void;
  close(): void;
}

let post: any;
let previewBackend: ReturnType<typeof createMemoryBackend> | undefined;

function incApi(): AtomsDbApi["inc"] {
  return (n, opts) => {
    const result: { $inc: number; $min?: number } = { $inc: n };
    if (opts !== undefined && opts.min !== undefined) result.$min = opts.min;
    return result;
  };
}

function makeEngineApi(backend: ReturnType<typeof createMemoryBackend>): AtomsDbApi {
  return {
    collection(name) {
      return {
        list: async (query) => backend.backend.list(name, query),
        get: async (id) => backend.backend.get(name, id),
        count: async (where) => backend.backend.count(name, where),
        insert: async (record) => backend.backend.insert(name, record),
        update: async (id, patch) => backend.backend.update(name, id, patch),
        remove: async (id) => backend.backend.remove(name, id),
      };
    },
    inc: incApi(),
  };
}

function createAdapter(kind: Kind): Adapter {
  const backend = createMemoryBackend(MANIFEST);
  if (kind === "engine") {
    return {
      kind,
      db: makeEngineApi(backend),
      seed: (collection, rows) => backend.backend.seed(collection, rows),
      close: () => {},
    };
  }
  if (kind === "local") {
    localStorage.clear();
    return {
      kind,
      db: createLocalAtomsDb(PARITY_NS, localStorage, MANIFEST),
      seed: (collection, rows) =>
        localStorage.setItem(
          `atoms.local.${PARITY_NS}.${collection}`,
          JSON.stringify(rows),
        ),
      close: () => {},
    };
  }
  if (kind === "remote") {
    return {
      kind,
      db: createRemoteAtomsDb("parity", backend.fetchImpl),
      seed: (collection, rows) => backend.backend.seed(collection, rows),
      close: () => {},
    };
  }
  previewBackend = backend;
  new Function(PREVIEW_BRIDGE_SOURCE)();
  const db = (window as unknown as { atoms: { db: AtomsDbApi } }).atoms.db;
  return {
    kind,
    db,
    seed: (collection, rows) => backend.backend.seed(collection, rows),
    close: () => {
      (window as unknown as { __atomsBridgeCleanup?: () => void }).__atomsBridgeCleanup?.();
      delete (window as unknown as { atoms?: unknown }).atoms;
      previewBackend = undefined;
    },
  };
}

async function errorOf(promise: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await promise;
    return {};
  } catch (error) {
    const value = error as { code?: string; message?: string };
    return { code: value.code, message: value.message };
  }
}

async function runAll<T>(
  scenario: (adapter: Adapter, tick: () => void) => Promise<T>,
): Promise<Record<Kind, T>> {
  const results = {} as Record<Kind, T>;
  for (const kind of KINDS) {
    vi.setSystemTime(BASE_TIME);
    const adapter = createAdapter(kind);
    try {
      results[kind] = await scenario(adapter, () => {
        vi.advanceTimersByTime(1);
      });
    } finally {
      adapter.close();
    }
  }
  return results;
}

function expectParity<T>(results: Record<Kind, T>): void {
  expect(results.local).toEqual(results.engine);
  expect(results.preview).toEqual(results.engine);
  expect(results.remote).toEqual(results.engine);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_TIME);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  localStorage.clear();
  document.body.innerHTML = "";
  delete (window as unknown as { atoms?: unknown }).atoms;
  post = vi.spyOn(window, "postMessage").mockImplementation((message: any) => {
    if (message?.source === "atoms-app" && message.type === "db:req" && previewBackend) {
      const response = previewBackend.handleRpc(message);
      void Promise.resolve().then(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { source: "atoms-host", type: "db:res", id: message.id, ...response },
          }),
        );
      });
    }
  });
});

afterEach(() => {
  (window as unknown as { __atomsBridgeCleanup?: () => void }).__atomsBridgeCleanup?.();
  previewBackend = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as unknown as { atoms?: unknown }).atoms;
  localStorage.clear();
});

describe("three-end parity: read semantics", () => {
  it("matches applyQuery for where/null/orderBy/offset/limit/count", async () => {
    const queries: Array<[string, AtomsDbQuery]> = [
      ["default", {}],
      ["whereSlot", { where: { slot: "a" } }],
      ["whereNull", { where: { note: null } }],
      ["whereSlotNull", { where: { slot: "a", note: null } }],
      ["whereId", { where: { id: "r3" } }],
      ["whereNumber", { where: { n: 1 } }],
      ["whereBoolean", { where: { active: true } }],
      ["nAsc", { orderBy: ["n", "asc"] }],
      ["nDesc", { orderBy: ["n", "desc"] }],
      ["noteAsc", { orderBy: ["note", "asc"] }],
      ["noteDesc", { orderBy: ["note", "desc"] }],
      ["nameAsc", { orderBy: ["name", "asc"] }],
      ["limit", { limit: 2 }],
      ["offsetLimit", { offset: 1, limit: 2 }],
      ["offsetOut", { offset: 99 }],
    ];
    const results = await runAll(async (adapter) => {
      adapter.seed("notes", READ_ROWS);
      const notes = adapter.db.collection("notes");
      const out: Record<string, unknown> = {};
      for (const [name, query] of queries) {
        out[name] = (await notes.list(query)).map((row) => row.id);
      }
      out.countAll = await notes.count();
      out.countSlot = await notes.count({ slot: "a" });
      out.countNull = await notes.count({ note: null });
      out.getMissing = await notes.get("missing");
      out.updateMissing = await notes.update("missing", { a: 1 });
      out.removeMissing = await notes.remove("missing");
      return out;
    });
    expectParity(results);

    const engine = results.engine as Record<string, unknown>;
    expect(engine.default).toEqual(applyQuery(READ_ROWS, validateQuery({})).map((row) => row.id));
    expect(engine.whereSlot).toEqual(
      applyQuery(READ_ROWS, validateQuery({ where: { slot: "a" } })).map((row) => row.id),
    );
    expect(engine.countAll).toBe(4);
    expect(engine.countSlot).toBe(2);
    expect(engine.countNull).toBe(4);
  });

  it("rejects illegal query shapes identically", async () => {
    const results = await runAll(async (adapter) => {
      adapter.seed("notes", READ_ROWS);
      const notes = adapter.db.collection("notes");
      return {
        limitZero: await errorOf(notes.list({ limit: 0 })),
        limitTooBig: await errorOf(notes.list({ limit: 501 })),
        offsetNegative: await errorOf(notes.list({ offset: -1 })),
        tooManyWhere: await errorOf(
          notes.list({ where: { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1 } }),
        ),
        badWhereKey: await errorOf(notes.list({ where: { "a.b": 1 } })),
        badOrderField: await errorOf(notes.list({ orderBy: ["a.b", "asc"] })),
        badOrderDirection: await errorOf(
          notes.list({ orderBy: ["id", "sideways"] } as unknown as AtomsDbQuery),
        ),
        whereInjection: await errorOf(notes.list({ where: { "$x": 1 } })),
        missingCollection: await errorOf(adapter.db.collection("nope").list()),
      };
    });
    expectParity(results);
    expect((results.engine as Record<string, { code?: string }>).limitZero!.code).toBe(
      "DB_VALIDATION",
    );
  });
});

describe("three-end parity: write semantics", () => {
  it("matches inserts, updates, $inc, unique, limits and validation errors", async () => {
    const results = await runAll(async (adapter, tick) => {
      const notes = adapter.db.collection("notes");
      const slots = adapter.db.collection("slots");
      const out: Record<string, unknown> = {};
      tick();
      const insertA = await notes.insert({ title: "a", n: 1 });
      out.insertA = insertA;
      tick();
      const insertB = await notes.insert({ title: "b", n: 2, note: null });
      out.insertB = insertB;
      tick();
      out.updateA = await notes.update(insertA.id, { title: "c" });
      tick();
      out.incMissing = await notes.update(insertA.id, { score: adapter.db.inc(5, { min: 0 }) });
      tick();
      out.incAgain = await notes.update(insertA.id, { score: adapter.db.inc(-2) });
      out.minFail = await errorOf(
        notes.update(insertA.id, { score: adapter.db.inc(-100, { min: 0 }) }),
      );
      out.typeFail = await errorOf(notes.update(insertA.id, { title: adapter.db.inc(1) }));
      out.reservedFail = await errorOf(notes.update(insertA.id, { id: "x" }));
      out.badField = await errorOf(notes.insert({ "a.b": 1 }));
      out.badField2 = await errorOf(notes.insert({ "x') --": 1 }));
      out.badField3 = await errorOf(notes.insert({ "a[0]": 1 }));
      out.badField4 = await errorOf(notes.insert({ "$x": 1 }));
      out.nestedInc = await errorOf(notes.update(insertA.id, { meta: { x: { $inc: 1 } } }));
      out.badPatchPatch = await errorOf(notes.update(insertA.id, [] as unknown as Record<string, unknown>));
      out.depthFail = await errorOf(notes.insert({ a: { b: { c: { d: 1 } } } }));
      const fields: Record<string, number> = {};
      for (let index = 0; index < 33; index++) fields[`f${index}`] = index;
      out.fieldCountFail = await errorOf(notes.insert(fields));
      out.tooBig = await errorOf(notes.insert({ s: "x".repeat(4096) }));
      out.bigOkLength = (await notes.insert({ s: "x".repeat(4088) })).s;
      out.getA = await notes.get(insertA.id);
      out.getMissing = await notes.get("missing");
      out.updateMissing = await notes.update("missing", { a: 1 });
      out.removeMissing = await notes.remove("missing");
      out.listAfter = (await notes.list()).map((row) => row.id);
      out.countAfter = await notes.count();

      tick();
      const slot1 = await slots.insert({ slot: "A1", phone: "1" });
      out.slot1 = slot1;
      out.uniqueDup = await errorOf(slots.insert({ slot: "A1", phone: "1" }));
      tick();
      const slot2 = await slots.insert({ slot: "A1", phone: "2" });
      out.slot2 = slot2;
      out.uniqueConflict = await errorOf(slots.update(slot1.id, { phone: "2" }));
      out.uniqueSame = await slots.update(slot1.id, { phone: "1" });
      tick();
      const slotMissing = await slots.insert({ slot: "B1" });
      out.slotMissing = slotMissing;
      out.uniqueMissingDup = await errorOf(slots.insert({ slot: "B1", phone: null }));
      out.removeB = await notes.remove(insertB.id);
      out.removeBAgain = await notes.remove(insertB.id);
      out.getB = await notes.get(insertB.id);
      return out;
    });
    expectParity(results);
    expect((results.engine as Record<string, { code?: string }>).minFail).toEqual({
      code: "DB_VALIDATION",
      message: "低于最小值",
    });
    expect((results.engine as Record<string, { code?: string }>).typeFail).toEqual({
      code: "DB_VALIDATION",
      message: "字段类型不可增减",
    });
    expect((results.engine as Record<string, { code?: string }>).uniqueDup!.code).toBe("DB_UNIQUE");
    expect((results.engine as Record<string, unknown>).getMissing).toBeNull();
    expect((results.engine as Record<string, unknown>).updateMissing).toBeNull();
    expect((results.engine as Record<string, unknown>).removeMissing).toBe(false);
  });

  it("matches list ordering after mutations and computes the same timestamps and ids", async () => {
    const results = await runAll(async (adapter, tick) => {
      const notes = adapter.db.collection("notes");
      tick();
      const first = await notes.insert({ name: "first" });
      tick();
      const second = await notes.insert({ name: "second" });
      tick();
      await notes.update(first.id, { name: "updated" });
      tick();
      await notes.update(second.id, { count: { $inc: 3 } });
      return { first, second, list: await notes.list() };
    });
    expectParity(results);
  });
});
