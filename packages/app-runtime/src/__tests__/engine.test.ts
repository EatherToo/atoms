import { describe, expect, it } from "vitest";
import {
  AtomsDbError,
  COLLECTION_RE,
  FIELD_NAME_RE,
  MAX_BODY_BYTES,
  MAX_COLLECTIONS,
  MAX_DEPTH,
  MAX_FIELDS,
  MAX_INITIAL_DATA_BYTES,
  MAX_RECORD_BYTES,
  MAX_ROWS,
  MAX_WHERE_KEYS,
  RESERVED_FIELDS,
  applyInc,
  applyQuery,
  assertCollectionName,
  assertFieldName,
  measureDepth,
  uniqueKeysOf,
  validateManifest,
  validatePatch,
  validateQuery,
  validateRecord,
  valueKey,
  type AtomsDbRecord,
  type NormalizedQuery,
} from "../engine/index.js";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("limits", () => {
  it("exposes the documented limits", () => {
    expect({
      MAX_COLLECTIONS,
      MAX_ROWS,
      MAX_RECORD_BYTES,
      MAX_FIELDS,
      MAX_DEPTH,
      MAX_WHERE_KEYS,
      MAX_BODY_BYTES,
      MAX_INITIAL_DATA_BYTES,
    }).toEqual({
      MAX_COLLECTIONS: 8,
      MAX_ROWS: 500,
      MAX_RECORD_BYTES: 4096,
      MAX_FIELDS: 32,
      MAX_DEPTH: 3,
      MAX_WHERE_KEYS: 5,
      MAX_BODY_BYTES: 16384,
      MAX_INITIAL_DATA_BYTES: 307200,
    });
  });
});

describe("names", () => {
  it("validates collection names at the regex boundaries", () => {
    expect(COLLECTION_RE.test("a")).toBe(true);
    expect(COLLECTION_RE.test("a" + "b".repeat(31))).toBe(true);
    expect(COLLECTION_RE.test("a" + "b".repeat(32))).toBe(false);
    for (const name of ["", "A", "1a", "_a", "a-b", "a.b", "中文", "a b"]) {
      expect(codeOf(() => assertCollectionName(name))).toBe("DB_VALIDATION");
    }
    expect(() => assertCollectionName("bookings_2")).not.toThrow();
  });

  it("validates field names and rejects reserved fields by default", () => {
    expect(FIELD_NAME_RE.test("a")).toBe(true);
    expect(FIELD_NAME_RE.test("_")).toBe(true);
    expect(FIELD_NAME_RE.test("A1_b")).toBe(true);
    expect(FIELD_NAME_RE.test("a" + "b".repeat(63))).toBe(true);
    expect(FIELD_NAME_RE.test("a" + "b".repeat(64))).toBe(false);
    for (const name of ["1a", "a.b", "x') --", "a[0]", "$x", "a-b", ""]) {
      expect(codeOf(() => assertFieldName(name))).toBe("DB_VALIDATION");
    }
    expect(RESERVED_FIELDS.has("id")).toBe(true);
    expect(RESERVED_FIELDS.has("createdAt")).toBe(true);
    expect(RESERVED_FIELDS.has("updatedAt")).toBe(true);
    expect(RESERVED_FIELDS.size).toBe(3);
    for (const field of RESERVED_FIELDS) {
      expect(codeOf(() => assertFieldName(field))).toBe("DB_VALIDATION");
    }
    expect(() => assertFieldName("id", { allowReserved: true })).not.toThrow();
  });

  it("throws AtomsDbError with a code", () => {
    try {
      assertCollectionName("BAD");
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AtomsDbError);
      expect(error).toBeInstanceOf(Error);
      expect((error as AtomsDbError).code).toBe("DB_VALIDATION");
      expect((error as AtomsDbError).name).toBe("AtomsDbError");
    }
  });
});

describe("measureDepth", () => {
  it("counts container layers", () => {
    expect(measureDepth(1)).toBe(0);
    expect(measureDepth("x")).toBe(0);
    expect(measureDepth({})).toBe(1);
    expect(measureDepth({ a: 1 })).toBe(1);
    expect(measureDepth({ a: { b: 1 } })).toBe(2);
    expect(measureDepth({ a: { b: { c: 1 } } })).toBe(3);
    expect(measureDepth({ a: { b: { c: { d: 1 } } } })).toBe(4);
    expect(measureDepth({ a: [{ b: 1 }] })).toBe(3);
    expect(measureDepth([[1]])).toBe(2);
    expect(measureDepth({ d: new Date() })).toBe(1);
  });
});

describe("validateRecord", () => {
  it("rejects non plain objects", () => {
    for (const value of [null, undefined, [], "x", 1, true, new Date(), Object.create(null)]) {
      expect(codeOf(() => validateRecord(value))).toBe("DB_VALIDATION");
    }
  });

  it("returns cleaned fields and silently ignores reserved fields", () => {
    const result = validateRecord({
      id: "ignore",
      createdAt: "2000-01-01T00:00:00.000Z",
      updatedAt: "2000-01-01T00:00:00.000Z",
      name: "Ada",
      count: 1,
      active: false,
      none: null,
    });
    expect(result).toEqual({ name: "Ada", count: 1, active: false, none: null });
    expect("id" in result).toBe(false);
  });

  it("drops undefined fields and serializes dates", () => {
    const at = new Date("2024-01-02T03:04:05.000Z");
    expect(validateRecord({ a: undefined, d: at, nested: { u: undefined, d: at } })).toEqual({
      d: at.toISOString(),
      nested: { d: at.toISOString() },
    });
  });

  it("rejects functions, symbols, bigint, non finite numbers and cycles", () => {
    expect(codeOf(() => validateRecord({ a: () => 1 }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateRecord({ a: Symbol("x") }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateRecord({ a: 1n }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateRecord({ a: Number.NaN }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateRecord({ a: Number.POSITIVE_INFINITY }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateRecord({ a: { b: Number.NEGATIVE_INFINITY } }))).toBe("DB_VALIDATION");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(codeOf(() => validateRecord(cyclic))).toBe("DB_VALIDATION");
  });

  it("rejects bad field names, including injection-shaped names", () => {
    for (const name of ["a.b", "x') --", "a[0]", "$x", "a-b"]) {
      expect(codeOf(() => validateRecord({ [name]: 1 }))).toBe("DB_VALIDATION");
    }
  });

  it("enforces the 32 field boundary", () => {
    const ok: Record<string, number> = {};
    for (let i = 0; i < 32; i++) ok[`f${i}`] = i;
    expect(Object.keys(validateRecord(ok))).toHaveLength(32);
    const tooMany = { ...ok, extra: 1 };
    expect(codeOf(() => validateRecord(tooMany))).toBe("DB_VALIDATION");
  });

  it("enforces the depth boundary", () => {
    expect(() => validateRecord({ a: { b: { c: 1 } } })).not.toThrow();
    expect(codeOf(() => validateRecord({ a: { b: { c: { d: 1 } } } }))).toBe("DB_VALIDATION");
    expect(() => validateRecord({ a: [[1]] })).not.toThrow();
    expect(codeOf(() => validateRecord({ a: [[[1]]] }))).toBe("DB_VALIDATION");
  });

  it("enforces the 4KB boundary in UTF-8 bytes", () => {
    const make = (bytes: number) => ({ s: "x".repeat(bytes - '{"s":""}'.length) });
    const exact = make(4096);
    expect(new TextEncoder().encode(JSON.stringify(exact)).length).toBe(4096);
    expect(() => validateRecord(exact)).not.toThrow();
    expect(codeOf(() => validateRecord(make(4097)))).toBe("DB_LIMIT");
    // Multi-byte characters are measured after UTF-8 encoding.
    expect(codeOf(() => validateRecord({ s: "中".repeat(1365) }))).toBe("DB_LIMIT");
  });
});

describe("validatePatch", () => {
  it("splits plain fields and atomic operations", () => {
    const result = validatePatch({
      title: "new",
      count: { $inc: 2, $min: 0 },
      meta: { a: 1 },
    });
    expect(result.plain).toEqual({ title: "new", meta: { a: 1 } });
    expect(result.incs).toEqual({ count: { $inc: 2, $min: 0 } });
    expect(result).toEqual({ plain: { title: "new", meta: { a: 1 } }, incs: { count: { $inc: 2, $min: 0 } } });
  });

  it("rejects reserved fields and invalid field names", () => {
    for (const field of ["id", "createdAt", "updatedAt"]) {
      expect(codeOf(() => validatePatch({ [field]: "x" }))).toBe("DB_VALIDATION");
    }
    for (const field of ["a.b", "x') --", "a[0]", "$x"]) {
      expect(codeOf(() => validatePatch({ [field]: 1 }))).toBe("DB_VALIDATION");
    }
    expect(codeOf(() => validatePatch([]))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch(null))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch(undefined))).toBe("DB_VALIDATION");
  });

  it("validates atomic operation shape", () => {
    expect(codeOf(() => validatePatch({ n: { $inc: "1" } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $inc: Number.NaN } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $inc: Number.POSITIVE_INFINITY } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $inc: 1, $min: "0" } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $inc: 1, $min: Number.NaN } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $inc: 1, extra: 2 } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ n: { $min: 0 } }))).toBe("DB_VALIDATION");
  });

  it("rejects $inc nested below the top level", () => {
    expect(codeOf(() => validatePatch({ meta: { count: { $inc: 1 } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ list: [{ $inc: 1 }] }))).toBe("DB_VALIDATION");
  });

  it("rejects invalid plain values and enforces record-level limits", () => {
    expect(codeOf(() => validatePatch({ a: Number.NaN }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ a: () => 1 }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ a: { b: { c: { d: 1 } } } }))).toBe("DB_VALIDATION");
    expect(validatePatch({ a: undefined })).toEqual({ plain: {}, incs: {} });

    const many: Record<string, number> = {};
    for (let i = 0; i < 33; i++) many[`f${i}`] = i;
    expect(codeOf(() => validatePatch(many))).toBe("DB_VALIDATION");
    expect(codeOf(() => validatePatch({ s: "x".repeat(4096) }))).toBe("DB_LIMIT");
  });

  it("serializes dates inside plain patch values", () => {
    const at = new Date("2024-01-02T03:04:05.000Z");
    expect(validatePatch({ at }).plain).toEqual({ at: at.toISOString() });
  });
});

describe("validateQuery", () => {
  it("applies documented defaults", () => {
    const normalized: NormalizedQuery = validateQuery(undefined);
    expect(normalized).toEqual({
      where: {},
      orderBy: ["createdAt", "asc"],
      limit: 500,
      offset: 0,
    });
    expect(validateQuery({}).where).not.toBe(validateQuery({}).where);
  });

  it("validates where keys and values", () => {
    const five = { a: 1, b: "x", c: true, d: null, id: "r1" };
    expect(validateQuery({ where: five }).where).toEqual(five);
    expect(codeOf(() => validateQuery({ where: { ...five, e: 1 } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateQuery({ where: [] }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateQuery({ where: { a: undefined } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateQuery({ where: { a: Number.NaN } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateQuery({ where: { a: Number.POSITIVE_INFINITY } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateQuery({ where: { a: { b: 1 } } }))).toBe("DB_VALIDATION");
    for (const key of ["a.b", "x') --", "a[0]", "$x"]) {
      expect(codeOf(() => validateQuery({ where: { [key]: 1 } }))).toBe("DB_VALIDATION");
    }
  });

  it("validates orderBy", () => {
    expect(validateQuery({ orderBy: ["name", "desc"] }).orderBy).toEqual(["name", "desc"]);
    expect(validateQuery({ orderBy: ["id", "asc"] }).orderBy).toEqual(["id", "asc"]);
    expect(validateQuery({ orderBy: ["updatedAt", "desc"] }).orderBy).toEqual(["updatedAt", "desc"]);
    for (const bad of [
      ["name"],
      ["name", "up"],
      ["name", "asc", "extra"],
      "name",
      [1, "asc"],
      ["a.b", "asc"],
      ["x') --", "asc"],
      ["$x", "asc"],
    ]) {
      expect(codeOf(() => validateQuery({ orderBy: bad }))).toBe("DB_VALIDATION");
    }
  });

  it("validates limit and offset boundaries", () => {
    expect(validateQuery({ limit: 1 }).limit).toBe(1);
    expect(validateQuery({ limit: 500 }).limit).toBe(500);
    for (const limit of [0, -1, 501, 1.5, "10", Number.NaN, null]) {
      expect(codeOf(() => validateQuery({ limit }))).toBe("DB_VALIDATION");
    }
    expect(validateQuery({ offset: 0 }).offset).toBe(0);
    expect(validateQuery({ offset: 100000 }).offset).toBe(100000);
    for (const offset of [-1, 1.5, "0", Number.NaN, null]) {
      expect(codeOf(() => validateQuery({ offset }))).toBe("DB_VALIDATION");
    }
  });

  it("rejects non-object query values", () => {
    for (const bad of [null, [], "x", 1]) {
      expect(codeOf(() => validateQuery(bad))).toBe("DB_VALIDATION");
    }
  });
});

describe("applyQuery", () => {
  const rows: AtomsDbRecord[] = [
    { id: "r3", createdAt: "2024-01-03T00:00:00.000Z", updatedAt: "2024-01-03T00:00:00.000Z", name: "beta", n: 2, slot: "b", note: null },
    { id: "r1", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-05T00:00:00.000Z", name: "alpha", n: 10, slot: "a" },
    { id: "r2", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-04T00:00:00.000Z", name: "alpine", n: 1, slot: "a", note: null },
    { id: "r4", createdAt: "2024-01-02T00:00:00.000Z", updatedAt: "2024-01-02T00:00:00.000Z", name: "alpha", n: 1, slot: "b" },
  ];
  const q = (value: Parameters<typeof validateQuery>[0]) => validateQuery(value);

  it("filters by equality and treats null as null-or-missing", () => {
    expect(applyQuery(rows, q({ where: { slot: "a" } })).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(applyQuery(rows, q({ where: { note: null } })).map((r) => r.id)).toEqual(["r1", "r2", "r4", "r3"]);
    expect(applyQuery(rows, q({ where: { slot: "a", note: null } })).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(applyQuery(rows, q({ where: { id: "r3" } })).map((r) => r.id)).toEqual(["r3"]);
    expect(applyQuery(rows, q({ where: { slot: "missing" } }))).toEqual([]);
  });

  it("defaults to createdAt asc with id fallback", () => {
    expect(applyQuery(rows, q({})).map((r) => r.id)).toEqual(["r1", "r2", "r4", "r3"]);
    expect(applyQuery(rows, q({ orderBy: ["createdAt", "desc"] })).map((r) => r.id)).toEqual(["r3", "r2", "r4", "r1"]);
  });

  it("sorts strings with localeCompare, numbers numerically, null last, id asc as fallback", () => {
    expect(applyQuery(rows, q({ orderBy: ["n", "asc"] })).map((r) => r.id)).toEqual(["r2", "r4", "r3", "r1"]);
    expect(applyQuery(rows, q({ orderBy: ["n", "desc"] })).map((r) => r.id)).toEqual(["r1", "r3", "r2", "r4"]);
    expect(applyQuery(rows, q({ orderBy: ["note", "asc"] })).map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(applyQuery(rows, q({ orderBy: ["note", "desc"] })).map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(applyQuery(rows, q({ orderBy: ["name", "asc"] })).map((r) => r.id)).toEqual(["r1", "r4", "r2", "r3"]);
    // equal createdAt: id ascending even when the value ordering is descending
    const same = applyQuery(rows, q({ orderBy: ["n", "desc"] })).filter((r) => r.n === 1);
    expect(same.map((r) => r.id)).toEqual(["r2", "r4"]);
  });

  it("applies offset and limit, and does not mutate the input", () => {
    const before = rows.map((r) => r.id);
    expect(applyQuery(rows, q({ limit: 2 })).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(applyQuery(rows, q({ offset: 1, limit: 2 })).map((r) => r.id)).toEqual(["r2", "r4"]);
    expect(applyQuery(rows, q({ offset: 99 }))).toEqual([]);
    expect(rows.map((r) => r.id)).toEqual(before);
  });
});

describe("unique", () => {
  it("builds value keys, escaping the separator", () => {
    expect(valueKey(["a"], { a: "x" })).toBe("x");
    expect(valueKey(["a", "b"], { a: "x", b: "y" })).toBe("x\u001fy");
    expect(valueKey(["a", "b"], { a: "x" })).toBe("x\u001f");
    expect(valueKey(["a", "b"], { a: null, b: undefined })).toBe("\u001f");
    expect(valueKey(["a"], { a: 1 })).toBe("1");
    expect(valueKey(["a"], { a: "x\u001fy" })).toBe("x\u001ey");
    expect(valueKey([], {})).toBe("");
  });

  it("emits one key per unique combination in declaration order", () => {
    const record = { slot: "A1", phone: "123", email: "a@b.c" };
    expect(uniqueKeysOf(record, [["slot", "phone"], ["email"]])).toEqual([
      { fields: "slot,phone", value: "A1\u001f123" },
      { fields: "email", value: "a@b.c" },
    ]);
    expect(uniqueKeysOf(record, [["slot", "missing"]])).toEqual([{ fields: "slot,missing", value: "A1\u001f" }]);
    expect(uniqueKeysOf(record, [])).toEqual([]);
  });
});

describe("applyInc", () => {
  it("treats missing and null as zero", () => {
    expect(applyInc(undefined, 1)).toEqual({ ok: true, next: 1 });
    expect(applyInc(null, 1)).toEqual({ ok: true, next: 1 });
    expect(applyInc(undefined, 1, 1)).toEqual({ ok: true, next: 1 });
  });

  it("adds integers and floats", () => {
    expect(applyInc(1, 2)).toEqual({ ok: true, next: 3 });
    expect(applyInc(1.5, 0.25)).toEqual({ ok: true, next: 1.75 });
    expect(applyInc(0, -3)).toEqual({ ok: true, next: -3 });
  });

  it("rejects non-numeric current values with a reason", () => {
    for (const current of ["1", true, {}, [], Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = applyInc(current, 1);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("字段类型不可增减");
    }
  });

  it("enforces min boundaries but allows negatives without min", () => {
    expect(applyInc(0, 1, 1)).toEqual({ ok: true, next: 1 });
    const below = applyInc(0, 1, 2);
    expect(below.ok).toBe(false);
    if (!below.ok) expect(below.reason).toBe("低于最小值");
    const missingBelow = applyInc(undefined, -1, 0);
    expect(missingBelow.ok).toBe(false);
    if (!missingBelow.ok) expect(missingBelow.reason).toBe("低于最小值");
    expect(applyInc(5, -10)).toEqual({ ok: true, next: -5 });
  });

  it("rejects invalid increment or min values", () => {
    const badInc = applyInc(0, Number.NaN);
    expect(badInc.ok).toBe(false);
    const badMin = applyInc(0, 1, Number.POSITIVE_INFINITY);
    expect(badMin.ok).toBe(false);
  });
});

describe("validateManifest", () => {
  it("accepts the publish payload record shape and fills defaults", () => {
    const manifest = validateManifest({
      collections: {
        bookings: { unique: [["slot", "phone"]], maxRows: 100 },
        notes: {},
      },
    });
    expect(manifest).toEqual({
      collections: {
        bookings: { unique: [["slot", "phone"]], maxRows: 100 },
        notes: { unique: [], maxRows: 500 },
      },
    });
  });

  it("is compatible with studio VersionMeta.collections arrays", () => {
    expect(
      validateManifest({
        collections: [
          { name: "bookings", unique: [["slot", "phone"]], maxRows: 10 },
          { name: "notes" },
        ],
      }),
    ).toEqual({
      collections: {
        bookings: { unique: [["slot", "phone"]], maxRows: 10 },
        notes: { unique: [], maxRows: 500 },
      },
    });
    expect(validateManifest([{ name: "notes", maxRows: 2 }])).toEqual({
      collections: { notes: { unique: [], maxRows: 2 } },
    });
  });

  it("accepts a bare collection record", () => {
    expect(validateManifest({ notes: { maxRows: 5 } })).toEqual({
      collections: { notes: { unique: [], maxRows: 5 } },
    });
    expect(validateManifest({ collections: {} })).toEqual({ collections: {} });
  });

  it("rejects invalid collection names, counts and specs", () => {
    expect(codeOf(() => validateManifest({ collections: { Bad: {} } }))).toBe("DB_VALIDATION");
    const nine: Record<string, object> = {};
    for (let i = 0; i < 9; i++) nine[`c${i}`] = {};
    expect(codeOf(() => validateManifest({ collections: nine }))).toBe("DB_VALIDATION");
    expect(validateManifest({ collections: [] })).toEqual({ collections: {} });
    expect(codeOf(() => validateManifest(null))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { unique: [["a.b"]] } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { unique: [["id"]] } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { unique: [["a", "b", "c", "d", "e"]] } } }))).toBe(
      "DB_VALIDATION",
    );
    expect(codeOf(() => validateManifest({ collections: { a: { unique: [[], []] } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { unique: "a" } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { maxRows: 0 } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { maxRows: 501 } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { maxRows: 1.5 } } }))).toBe("DB_VALIDATION");
    expect(codeOf(() => validateManifest({ collections: { a: { maxRows: "10" } } }))).toBe("DB_VALIDATION");
  });

  it("limits unique combinations", () => {
    const combos = [["a"], ["b"], ["c"], ["d"], ["e"]];
    expect(codeOf(() => validateManifest({ collections: { a: { unique: combos } } }))).toBe("DB_VALIDATION");
    expect(() => validateManifest({ collections: { a: { unique: combos.slice(0, 4) } } })).not.toThrow();
  });

  it("does not mutate its input", () => {
    const input = { collections: { a: { unique: [["x"]] } } };
    const frozen = JSON.stringify(input);
    validateManifest(input);
    expect(JSON.stringify(input)).toBe(frozen);
  });
});
