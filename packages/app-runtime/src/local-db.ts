import {
  AtomsDbError,
  COLLECTION_RE,
  FIELD_NAME_RE,
  RESERVED_FIELDS,
  assertCollectionName,
  validatePatch,
  validateQuery,
  validateRecord,
  applyInc,
  applyQuery,
  uniqueKeysOf,
} from "./engine/index.js";
import type {
  AtomsDbRecord,
  NormalizedManifest,
  QueryValue,
} from "./engine/index.js";
import type {
  AtomsCollection,
  AtomsDbApi,
  AtomsInc,
  AtomsIncOptions,
  StorageLike,
} from "./api.js";

function readDocumentManifest(): unknown {
  if (typeof document === "undefined") return { collections: {} };
  try {
    const element = document.getElementById("atoms-backend");
    return element ? JSON.parse(element.textContent ?? "") : { collections: {} };
  } catch {
    return { collections: {} };
  }
}

function normalizeManifest(input: unknown): NormalizedManifest {
  try {
    const raw = input as Record<string, unknown> | unknown[] | null | undefined;
    const root: unknown =
      Array.isArray(raw) ? raw : raw && typeof raw === "object" && "collections" in raw ? raw.collections : raw;
    const entries: Array<[string, Record<string, unknown>]> = [];
    if (Array.isArray(root)) {
      for (const spec of root) {
        if (spec && typeof spec === "object" && typeof spec.name === "string") {
          entries.push([spec.name, spec as Record<string, unknown>]);
        }
      }
    } else if (root && typeof root === "object") {
      for (const name of Object.keys(root)) {
        const spec = (root as Record<string, unknown>)[name];
        if (spec && typeof spec === "object" && !Array.isArray(spec)) {
          entries.push([name, spec as Record<string, unknown>]);
        } else if (spec === undefined) {
          entries.push([name, {}]);
        }
      }
    }
    if (entries.length > 8) return { collections: {} };
    const collections: NormalizedManifest["collections"] = {};
    for (const [name, spec] of entries) {
      if (!COLLECTION_RE.test(name)) continue;
      const unique: string[][] = [];
      if (Array.isArray(spec.unique)) {
        for (const combination of spec.unique.slice(0, 4)) {
          if (
            !Array.isArray(combination) ||
            combination.length < 1 ||
            combination.length > 4 ||
            combination.some(
              (field) =>
                typeof field !== "string" ||
                !FIELD_NAME_RE.test(field) ||
                RESERVED_FIELDS.has(field),
            )
          ) {
            continue;
          }
          unique.push(combination.slice() as string[]);
        }
      }
      const maxRowsValue = spec.maxRows;
      collections[name] = {
        unique,
        maxRows:
          typeof maxRowsValue === "number" &&
          Number.isInteger(maxRowsValue) &&
          maxRowsValue >= 1 &&
          maxRowsValue <= 500
            ? maxRowsValue
            : 500,
      };
    }
    return { collections };
  } catch {
    return { collections: {} };
  }
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function randomSuffix(): string {
  let suffix = "";
  for (let index = 0; index < 4; index++) suffix += Math.floor(Math.random() * 36).toString(36);
  return suffix;
}

export function createLocalAtomsDb(
  namespace: string,
  storage?: StorageLike,
  manifest?: unknown,
): AtomsDbApi {
  const rules = normalizeManifest(manifest === undefined ? readDocumentManifest() : manifest);
  const resolvedStorage = storage ?? defaultStorage();
  const keyOf = (collection: string) => `atoms.local.${namespace}.${collection}`;

  function rulesFor(collection: string) {
    assertCollectionName(collection);
    const found = rules.collections[collection];
    if (!found) throw new AtomsDbError("DB_VALIDATION", `未声明的集合：${collection}`);
    return found;
  }

  function readRows(collection: string): AtomsDbRecord[] {
    if (!resolvedStorage) throw new AtomsDbError("DB_LIMIT", "storage");
    let raw: string | null;
    try {
      raw = resolvedStorage.getItem(keyOf(collection));
    } catch {
      throw new AtomsDbError("DB_LIMIT", "storage");
    }
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as AtomsDbRecord[]) : [];
    } catch {
      return [];
    }
  }

  function writeRows(collection: string, rows: AtomsDbRecord[]): void {
    if (!resolvedStorage) throw new AtomsDbError("DB_LIMIT", "storage");
    try {
      resolvedStorage.setItem(keyOf(collection), JSON.stringify(rows));
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      throw new AtomsDbError(
        "DB_LIMIT",
        name === "QuotaExceededError" ? "quota" : "storage",
      );
    }
  }

  function assertUnique(
    collection: string,
    rulesSpec: { unique: string[][] },
    candidate: Record<string, unknown>,
    rows: AtomsDbRecord[],
    ignoreId?: string,
  ): void {
    const incoming = uniqueKeysOf(candidate, rulesSpec.unique);
    if (incoming.length === 0) return;
    for (const row of rows) {
      if (ignoreId !== undefined && row.id === ignoreId) continue;
      for (const key of incoming) {
        for (const other of uniqueKeysOf(row, rulesSpec.unique)) {
          if (key.fields === other.fields && key.value === other.value) {
            throw new AtomsDbError("DB_UNIQUE", `${collection}.${key.fields}`);
          }
        }
      }
    }
  }

  function makeId(rows: AtomsDbRecord[]): string {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = `r${Date.now().toString(36)}${randomSuffix()}`;
      if (!rows.some((row) => row.id === id)) return id;
    }
    return `r${Date.now().toString(36)}${randomSuffix()}`;
  }

  function makeCollection(collection: string): AtomsCollection {
    return {
      async list(query) {
        rulesFor(collection);
        return applyQuery(readRows(collection), validateQuery(query));
      },
      async get(id) {
        rulesFor(collection);
        return readRows(collection).find((row) => row.id === id) ?? null;
      },
      async count(where) {
        rulesFor(collection);
        const normalized = validateQuery(where === undefined ? {} : { where });
        return applyQuery(readRows(collection), normalized).length;
      },
      async insert(record) {
        const collectionRules = rulesFor(collection);
        const business = validateRecord(record);
        const rows = readRows(collection);
        if (rows.length >= collectionRules.maxRows) {
          throw new AtomsDbError("DB_LIMIT", "rows");
        }
        assertUnique(collection, collectionRules, business, rows);
        const timestamp = new Date().toISOString();
        const id = makeId(rows);
        const row: AtomsDbRecord = { ...business, id, createdAt: timestamp, updatedAt: timestamp };
        rows.push(row);
        writeRows(collection, rows);
        return row;
      },
      async update(id, patch) {
        const collectionRules = rulesFor(collection);
        const { plain, incs } = validatePatch(patch);
        const rows = readRows(collection);
        const index = rows.findIndex((row) => row.id === id);
        if (index < 0) return null;
        const current = rows[index]!;
        const merged: Record<string, unknown> = { ...current };
        for (const key of Object.keys(plain)) merged[key] = plain[key];
        for (const key of Object.keys(incs)) {
          const operation = incs[key]!;
          const result = applyInc(current[key], operation.$inc, operation.$min);
          if (!result.ok) throw new AtomsDbError("DB_VALIDATION", result.reason);
          merged[key] = result.next;
        }
        const business = validateRecord(merged);
        assertUnique(collection, collectionRules, business, rows, id);
        const updated: AtomsDbRecord = {
          ...business,
          id: current.id,
          createdAt: current.createdAt,
          updatedAt: new Date().toISOString(),
        };
        const nextRows = rows.slice();
        nextRows[index] = updated;
        writeRows(collection, nextRows);
        return updated;
      },
      async remove(id) {
        rulesFor(collection);
        const rows = readRows(collection);
        const index = rows.findIndex((row) => row.id === id);
        if (index < 0) return false;
        rows.splice(index, 1);
        writeRows(collection, rows);
        return true;
      },
    };
  }

  function inc(n: number, opts?: AtomsIncOptions): AtomsInc {
    const result: AtomsInc = { $inc: n };
    if (opts !== undefined && opts.min !== undefined) result.$min = opts.min;
    return result;
  }

  return { collection: makeCollection, inc };
}

export function installLocalAtomsDb(explicitNamespace?: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  let namespace = explicitNamespace ?? "";
  if (explicitNamespace === undefined) {
    try {
      const current = document.currentScript as HTMLScriptElement | null;
      namespace =
        current?.getAttribute("data-atoms-ns") ??
        document.getElementById("atoms-runtime")?.getAttribute("data-atoms-ns") ??
        "";
    } catch {
      namespace = "";
    }
  }
  const holder = window as unknown as { atoms?: { db?: unknown } };
  holder.atoms = holder.atoms ?? {};
  holder.atoms.db = createLocalAtomsDb(namespace);
}
