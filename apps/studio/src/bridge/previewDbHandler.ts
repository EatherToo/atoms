import {
  AtomsDbError,
  applyInc,
  applyQuery,
  uniqueKeysOf,
  validatePatch,
  validateQuery,
  validateRecord,
} from "@atoms/app-runtime/engine";
import type { AtomsDbRecord, CollectionRules, QueryValue } from "@atoms/app-runtime/engine";
import { getDraftVersion } from "../store/versionStore";
import { listRecords, transactRecords } from "../store/appDataStore";
import type { AppRecord, CollectionSpec } from "../store/types";

export type PreviewDbMethod = "list" | "get" | "count" | "insert" | "update" | "remove";

export interface PreviewDbRequest {
  id?: string;
  method: PreviewDbMethod;
  collection: string;
  args?: Record<string, unknown>;
}

export type PreviewDbResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

export function newRecordId(now = Date.now()): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  let suffix = "";
  for (let index = 0; index < 4; index += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `r${now.toString(36)}${suffix}`;
}

function parseFields(record: AppRecord): Record<string, unknown> {
  try {
    const parsed = JSON.parse(record.data) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through to an empty record — data is validated on write
  }
  return {};
}

function toAtomsRecord(record: AppRecord): AtomsDbRecord {
  const fields = parseFields(record);
  return {
    ...fields,
    id: record.id,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function specFor(collections: CollectionSpec[], name: string): CollectionSpec {
  const found = collections.find((collection) => collection.name === name);
  if (!found) throw new AtomsDbError("DB_VALIDATION", `未声明的集合：${name}`);
  return found;
}

function rulesOf(spec: CollectionSpec): CollectionRules {
  return { unique: spec.unique ?? [], maxRows: spec.maxRows ?? 500 };
}

function assertUnique(fields: Record<string, unknown>, spec: CollectionSpec, others: AppRecord[], selfId?: string): void {
  const keys = uniqueKeysOf(fields, spec.unique ?? []);
  if (keys.length === 0) return;
  const wanted = new Set(keys.map((key) => `${key.fields}\u0000${key.value}`));
  for (const other of others) {
    if (other.id === selfId) continue;
    const otherKeys = uniqueKeysOf(parseFields(other), spec.unique ?? []);
    for (const key of otherKeys) {
      if (wanted.has(`${key.fields}\u0000${key.value}`)) {
        throw new AtomsDbError("DB_UNIQUE", "唯一约束冲突");
      }
    }
  }
}

function assertId(id: unknown): string {
  if (typeof id !== "string" || id.length === 0) throw new AtomsDbError("DB_VALIDATION", "id 必须为非空字符串");
  return id;
}

async function collectionsOf(projectId: string): Promise<CollectionSpec[]> {
  const draft = await getDraftVersion(projectId);
  return draft?.meta.collections ?? [];
}

/** Execute a preview `db:req` against IndexedDB-backed appData; throws AtomsDbError. */
export async function executePreviewDbRequest(projectId: string, req: PreviewDbRequest): Promise<unknown> {
  const args = req.args ?? {};
  const collection = req.collection;
  const spec = specFor(await collectionsOf(projectId), collection);
  const rules = rulesOf(spec);

  switch (req.method) {
    case "list": {
      const query = validateQuery(args.query);
      const rows = (await listRecords(projectId, collection)).map(toAtomsRecord);
      return applyQuery(rows, query);
    }
    case "count": {
      const query = validateQuery(args.where === undefined ? {} : { where: args.where });
      const rows = (await listRecords(projectId, collection)).map(toAtomsRecord);
      return applyQuery(rows, { ...query, limit: 500, offset: 0 }).length;
    }
    case "get": {
      const id = assertId(args.id);
      const records = await listRecords(projectId, collection);
      const found = records.find((record) => record.id === id);
      return found ? toAtomsRecord(found) : null;
    }
    case "insert": {
      const fields = validateRecord(args.record);
      return transactRecords(projectId, collection, async (tx) => {
        const all = await tx.list();
        if (all.length >= rules.maxRows) throw new AtomsDbError("DB_LIMIT", `集合条数超过上限 ${rules.maxRows}`);
        assertUnique(fields, spec, all);
        let id = newRecordId();
        while (all.some((record) => record.id === id)) id = newRecordId();
        const timestamp = new Date().toISOString();
        const record: AppRecord = {
          projectId,
          collection,
          id,
          data: JSON.stringify(fields),
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        await tx.put(record);
        return toAtomsRecord(record);
      });
    }
    case "update": {
      const id = assertId(args.id);
      const { plain, incs } = validatePatch(args.patch);
      return transactRecords(projectId, collection, async (tx) => {
        const current = await tx.get(id);
        if (!current) return null;
        const fields = parseFields(current);
        for (const [field, value] of Object.entries(plain)) fields[field] = value;
        for (const [field, operation] of Object.entries(incs)) {
          const next = applyInc(fields[field], operation.$inc, operation.$min);
          if (!next.ok) throw new AtomsDbError("DB_VALIDATION", next.reason);
          fields[field] = next.next;
        }
        const cleaned = validateRecord(fields);
        const all = await tx.list();
        assertUnique(cleaned, spec, all, id);
        const updated: AppRecord = {
          ...current,
          data: JSON.stringify(cleaned),
          updatedAt: new Date().toISOString(),
        };
        await tx.put(updated);
        return toAtomsRecord(updated);
      });
    }
    case "remove": {
      const id = assertId(args.id);
      return transactRecords(projectId, collection, async (tx) => tx.delete(id));
    }
    default: {
      throw new AtomsDbError("DB_VALIDATION", `未知的数据方法：${String(req.method)}`);
    }
  }
}

/** Envelope version used by the message bridge. Never throws. */
export async function handlePreviewDbRequest(
  projectId: string,
  req: PreviewDbRequest,
): Promise<PreviewDbResponse> {
  try {
    return { ok: true, data: await executePreviewDbRequest(projectId, req) };
  } catch (error) {
    if (error instanceof AtomsDbError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    return {
      ok: false,
      error: { code: "DB_VALIDATION", message: error instanceof Error ? error.message : "预览数据处理失败" },
    };
  }
}

export type { QueryValue };
