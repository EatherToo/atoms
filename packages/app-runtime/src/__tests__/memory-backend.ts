import {
  AtomsDbError,
  applyInc,
  applyQuery,
  assertCollectionName,
  uniqueKeysOf,
  validateManifest,
  validatePatch,
  validateQuery,
  validateRecord,
  type AtomsDbRecord,
  type NormalizedManifest,
} from "../engine/index.js";
import type { DbReqMessage } from "../protocol.js";

export type MemoryResponse = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

export interface MemoryBackendOptions {
  now?: () => string;
  random?: () => string;
  manifest?: unknown;
}

export function createMemoryBackend(inputManifest: unknown, options: MemoryBackendOptions = {}) {
  const manifest: NormalizedManifest = validateManifest(inputManifest);
  const rows = new Map<string, AtomsDbRecord[]>();
  for (const name of Object.keys(manifest.collections)) rows.set(name, []);
  const now = options.now ?? (() => new Date().toISOString());
  const random =
    options.random ??
    (() => {
      let suffix = "";
      for (let index = 0; index < 4; index++) {
        suffix += Math.floor(Math.random() * 36).toString(36);
      }
      return suffix;
    });

  function rulesFor(collection: string) {
    assertCollectionName(collection);
    const rules = manifest.collections[collection];
    if (!rules) throw new AtomsDbError("DB_VALIDATION", `未声明的集合：${collection}`);
    return rules;
  }

  function table(collection: string): AtomsDbRecord[] {
    let list = rows.get(collection);
    if (!list) {
      list = [];
      rows.set(collection, list);
    }
    return list;
  }

  function seed(collection: string, records: AtomsDbRecord[]): void {
    rulesFor(collection);
    rows.set(collection, records.map((record) => ({ ...record })));
  }

  function snapshot(): Record<string, AtomsDbRecord[]> {
    const result: Record<string, AtomsDbRecord[]> = {};
    for (const [name, list] of rows) result[name] = list.map((row) => ({ ...row }));
    return result;
  }

  function checkUnique(
    collection: string,
    candidate: Record<string, unknown>,
    ignoreId?: string,
  ): void {
    const rules = rulesFor(collection);
    const incoming = uniqueKeysOf(candidate, rules.unique);
    if (incoming.length === 0) return;
    for (const row of table(collection)) {
      if (ignoreId !== undefined && row.id === ignoreId) continue;
      for (const key of incoming) {
        for (const other of uniqueKeysOf(row, rules.unique)) {
          if (key.fields === other.fields && key.value === other.value) {
            throw new AtomsDbError("DB_UNIQUE", `${collection}.${key.fields}`);
          }
        }
      }
    }
  }

  function makeId(collection: string): string {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = `r${Date.now().toString(36)}${random()}`;
      if (!table(collection).some((row) => row.id === id)) return id;
    }
    return `r${Date.now().toString(36)}${random()}`;
  }

  const backend = {
    manifest,
    seed,
    snapshot,
    rulesFor,
    list(collection: string, query?: unknown): AtomsDbRecord[] {
      rulesFor(collection);
      return applyQuery(table(collection), validateQuery(query));
    },
    get(collection: string, id: string): AtomsDbRecord | null {
      rulesFor(collection);
      return table(collection).find((row) => row.id === id) ?? null;
    },
    count(collection: string, where?: unknown): number {
      rulesFor(collection);
      const normalized = validateQuery(where === undefined ? {} : { where });
      return applyQuery(table(collection), normalized).length;
    },
    insert(collection: string, record: unknown): AtomsDbRecord {
      const rules = rulesFor(collection);
      const business = validateRecord(record);
      if (table(collection).length >= rules.maxRows) {
        throw new AtomsDbError("DB_LIMIT", "rows");
      }
      checkUnique(collection, business);
      const timestamp = now();
      const row: AtomsDbRecord = {
        ...business,
        id: makeId(collection),
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      table(collection).push(row);
      return row;
    },
    update(collection: string, id: string, patch: unknown): AtomsDbRecord | null {
      const rules = rulesFor(collection);
      const { plain, incs } = validatePatch(patch);
      const list = table(collection);
      const index = list.findIndex((row) => row.id === id);
      if (index < 0) return null;
      const current = list[index]!;
      const merged: Record<string, unknown> = { ...current };
      for (const key of Object.keys(plain)) merged[key] = plain[key];
      for (const key of Object.keys(incs)) {
        const operation = incs[key]!;
        const result = applyInc(current[key], operation.$inc, operation.$min);
        if (!result.ok) throw new AtomsDbError("DB_VALIDATION", result.reason);
        merged[key] = result.next;
      }
      const business = validateRecord(merged);
      checkUnique(collection, business, id);
      const updated: AtomsDbRecord = {
        ...business,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: now(),
      };
      list[index] = updated;
      return updated;
    },
    remove(collection: string, id: string): boolean {
      rulesFor(collection);
      const list = table(collection);
      const index = list.findIndex((row) => row.id === id);
      if (index < 0) return false;
      list.splice(index, 1);
      return true;
    },
  };

  function handleRpc(request: DbReqMessage): MemoryResponse {
    try {
      const args = request.args;
      switch (request.method) {
        case "list":
          return { ok: true, data: backend.list(request.collection, args.query) };
        case "get":
          return { ok: true, data: backend.get(request.collection, args.id as string) };
        case "count":
          return { ok: true, data: backend.count(request.collection, args.where) };
        case "insert":
          return { ok: true, data: backend.insert(request.collection, args.record) };
        case "update":
          return {
            ok: true,
            data: backend.update(request.collection, args.id as string, args.patch),
          };
        case "remove":
          return { ok: true, data: backend.remove(request.collection, args.id as string) };
      }
    } catch (error) {
      if (error instanceof AtomsDbError) {
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      return { ok: false, error: { code: "DB_NETWORK", message: String(error) } };
    }
  }

  function statusForCode(code: string): number {
    switch (code) {
      case "DB_VALIDATION":
        return 422;
      case "DB_UNIQUE":
        return 409;
      case "DB_LIMIT":
        return 413;
      case "DB_RATE_LIMITED":
        return 429;
      case "NOT_FOUND":
        return 404;
      default:
        return 500;
    }
  }

  function response(status: number, payload: unknown): Response {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => payload,
    } as unknown as Response;
  }

  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input, "http://atoms.test");
    if (!url.pathname.startsWith("/s/") || !url.pathname.includes("/api/db/")) {
      return response(404, { ok: false, error: { code: "NOT_FOUND", message: "no route" } });
    }
    const path = url.pathname.slice(url.pathname.indexOf("/api/db/") + "/api/db/".length);
    const segments = path.split("/").map((segment) => decodeURIComponent(segment));
    const collection = segments[0] ?? "";
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    try {
      if (method === "GET" && segments[1] === "count") {
        const whereParam = url.searchParams.get("where");
        const where = whereParam === null ? undefined : JSON.parse(whereParam);
        const count = backend.count(collection, where);
        return response(200, { ok: true, data: { count } });
      }
      if (method === "GET" && segments.length === 1) {
        const params = url.searchParams;
        const query: Record<string, unknown> = {};
        if (params.has("where")) query.where = JSON.parse(params.get("where")!);
        if (params.has("orderBy")) query.orderBy = params.get("orderBy")!.split(":");
        if (params.has("limit")) query.limit = Number(params.get("limit"));
        if (params.has("offset")) query.offset = Number(params.get("offset"));
        const items = backend.list(collection, query);
        return response(200, { ok: true, data: { items, total: items.length } });
      }
      if (method === "GET" && segments.length === 2) {
        const item = backend.get(collection, segments[1]!);
        if (!item) {
          return response(404, { ok: false, error: { code: "NOT_FOUND", message: "not found" } });
        }
        return response(200, { ok: true, data: { item } });
      }
      if (method === "POST" && segments.length === 1) {
        const item = backend.insert(collection, body.record);
        return response(201, { ok: true, data: { item } });
      }
      if (method === "PATCH" && segments.length === 2) {
        const item = backend.update(collection, segments[1]!, body.patch);
        if (!item) {
          return response(404, { ok: false, error: { code: "NOT_FOUND", message: "not found" } });
        }
        return response(200, { ok: true, data: { item } });
      }
      if (method === "DELETE" && segments.length === 2) {
        const removed = backend.remove(collection, segments[1]!);
        if (!removed) {
          return response(404, { ok: false, error: { code: "NOT_FOUND", message: "not found" } });
        }
        return response(200, { ok: true, data: { removed: true } });
      }
      return response(404, { ok: false, error: { code: "NOT_FOUND", message: "no route" } });
    } catch (error) {
      if (error instanceof AtomsDbError) {
        return response(statusForCode(error.code), {
          ok: false,
          error: { code: error.code, message: error.message },
        });
      }
      return response(500, {
        ok: false,
        error: { code: "DB_NETWORK", message: String(error) },
      });
    }
  };

  return { backend, handleRpc, fetchImpl };
}

export type MemoryBackend = ReturnType<typeof createMemoryBackend>;
