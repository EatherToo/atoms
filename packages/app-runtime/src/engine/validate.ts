import {
  MAX_COLLECTIONS,
  MAX_DEPTH,
  MAX_FIELDS,
  MAX_RECORD_BYTES,
  MAX_ROWS,
  MAX_UNIQUE_COMBOS,
  MAX_UNIQUE_FIELDS,
  MAX_WHERE_KEYS,
} from "./limits.js";
import {
  AtomsDbError,
  RESERVED_FIELDS,
  assertCollectionName,
  assertFieldName,
} from "./names.js";
import type {
  AtomsDbQuery,
  NormalizedManifest,
  OrderBy,
  QueryValue,
} from "./types.js";
import type { NormalizedQuery } from "./query.js";

export interface ValidatedPatch {
  plain: Record<string, unknown>;
  incs: Record<string, { $inc: number; $min?: number }>;
}

function invalid(message: string): never {
  throw new AtomsDbError("DB_VALIDATION", message);
}

function limitError(message: string): never {
  throw new AtomsDbError("DB_LIMIT", message);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function measureDepth(value: unknown, seen: Set<object> = new Set()): number {
  if (value === null || typeof value !== "object" || value instanceof Date) return 0;
  if (seen.has(value)) invalid("cycle");
  seen.add(value);
  let max = 0;
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    const depth = measureDepth(child, seen);
    if (depth > max) max = depth;
  }
  seen.delete(value);
  return 1 + max;
}

function cleanValue(value: unknown, depth: number, stack: Set<object>): unknown {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("number");
    return value;
  }
  if (typeof value === "undefined") return undefined;
  if (typeof value !== "object") invalid("value");
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) invalid("date");
    return value.toISOString();
  }
  const objectValue = value as object;
  if (stack.has(objectValue)) invalid("cycle");
  if (depth > MAX_DEPTH) invalid("depth");
  stack.add(objectValue);
  try {
    if (Array.isArray(value)) {
      const result: unknown[] = new Array(value.length);
      for (let index = 0; index < value.length; index++) {
        const cleaned = cleanValue(value[index], depth + 1, stack);
        result[index] = cleaned === undefined ? null : cleaned;
      }
      return result;
    }
    if (!isPlainObject(value)) invalid("value");
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const field = value[key];
      if (field !== undefined) result[key] = cleanValue(field, depth + 1, stack);
    }
    return result;
  } finally {
    stack.delete(objectValue);
  }
}

function cleanRecordFields(input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let count = 0;
  for (const key of Object.keys(input)) {
    if (RESERVED_FIELDS.has(key)) continue;
    assertFieldName(key);
    const value = input[key];
    if (value === undefined) continue;
    if (++count > MAX_FIELDS) invalid("fields");
    result[key] = cleanValue(value, 2, new Set());
  }
  return result;
}

export function validateRecord(input: unknown): Record<string, unknown> {
  if (!isPlainObject(input)) invalid("record");
  const cleaned = cleanRecordFields(input);
  if (byteLength(cleaned) > MAX_RECORD_BYTES) limitError("record size");
  return cleaned;
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function rejectNestedInc(value: unknown, seen: Set<object> = new Set()): void {
  if (value === null || typeof value !== "object" || value instanceof Date) return;
  if (seen.has(value)) return;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) rejectNestedInc(item, seen);
      return;
    }
    if (!isPlainObject(value)) return;
    if (hasOwn(value, "$inc")) invalid("nested $inc");
    for (const key of Object.keys(value)) rejectNestedInc(value[key], seen);
  } finally {
    seen.delete(value);
  }
}

function validateIncObject(value: Record<string, unknown>): { $inc: number; $min?: number } {
  for (const key of Object.keys(value)) {
    if (key !== "$inc" && key !== "$min") invalid("atomic");
  }
  if (!hasOwn(value, "$inc")) invalid("atomic");
  const inc = value.$inc;
  if (typeof inc !== "number" || !Number.isFinite(inc)) invalid("$inc");
  if (!hasOwn(value, "$min")) return { $inc: inc };
  const min = value.$min;
  if (typeof min !== "number" || !Number.isFinite(min)) invalid("$min");
  return { $inc: inc, $min: min };
}

export function validatePatch(patch: unknown): ValidatedPatch {
  if (!isPlainObject(patch)) invalid("patch");
  const plain: Record<string, unknown> = {};
  const incs: Record<string, { $inc: number; $min?: number }> = {};
  for (const key of Object.keys(patch)) {
    assertFieldName(key);
    const value = patch[key];
    if (value === undefined) continue;
    if (isPlainObject(value) && (hasOwn(value, "$inc") || hasOwn(value, "$min"))) {
      incs[key] = validateIncObject(value);
      continue;
    }
    rejectNestedInc(value);
    const cleaned = cleanValue(value, 2, new Set());
    if (cleaned !== undefined) plain[key] = cleaned;
  }
  if (Object.keys(plain).length + Object.keys(incs).length > MAX_FIELDS) invalid("fields");
  if (byteLength({ ...plain, ...incs }) > MAX_RECORD_BYTES) limitError("patch size");
  return { plain, incs };
}

function isQueryValue(value: unknown): value is QueryValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function validateQuery(q: unknown): NormalizedQuery {
  if (q === undefined) q = {};
  if (!isPlainObject(q)) invalid("query");
  const input = q as AtomsDbQuery & Record<string, unknown>;

  let where: Record<string, QueryValue> = {};
  if (input.where !== undefined) {
    if (!isPlainObject(input.where)) invalid("where");
    const keys = Object.keys(input.where);
    if (keys.length > MAX_WHERE_KEYS) invalid("where keys");
    for (const key of keys) {
      assertFieldName(key, { allowReserved: true });
      const value = input.where[key];
      if (!isQueryValue(value)) invalid("where value");
      where[key] = value;
    }
  }

  let orderBy: OrderBy = ["createdAt", "asc"];
  if (input.orderBy !== undefined) {
    const raw: unknown = input.orderBy;
    if (!Array.isArray(raw) || raw.length !== 2) invalid("orderBy");
    const [field, direction] = raw;
    if (typeof field !== "string") invalid("orderBy");
    assertFieldName(field, { allowReserved: true });
    if (direction !== "asc" && direction !== "desc") invalid("orderBy");
    orderBy = [field, direction];
  }

  let limit = MAX_ROWS;
  if (input.limit !== undefined) {
    if (!isPositiveInteger(input.limit) || input.limit < 1 || input.limit > MAX_ROWS) {
      invalid("limit");
    }
    limit = input.limit;
  }

  let offset = 0;
  if (input.offset !== undefined) {
    if (!isPositiveInteger(input.offset) || input.offset < 0) invalid("offset");
    offset = input.offset;
  }

  return { where, orderBy, limit, offset };
}

function normalizeCollectionRules(spec: unknown): { unique: string[][]; maxRows: number } {
  if (spec === undefined) return { unique: [], maxRows: MAX_ROWS };
  if (!isPlainObject(spec)) invalid("collection");
  let unique: string[][] = [];
  if (spec.unique !== undefined) {
    if (!Array.isArray(spec.unique)) invalid("unique");
    if (spec.unique.length > MAX_UNIQUE_COMBOS) invalid("unique");
    unique = spec.unique.map((combination) => {
      if (
        !Array.isArray(combination) ||
        combination.length === 0 ||
        combination.length > MAX_UNIQUE_FIELDS
      ) {
        invalid("unique");
      }
      const fields: string[] = [];
      for (const field of combination) {
        if (typeof field !== "string") invalid("unique");
        assertFieldName(field);
        if (fields.includes(field)) invalid("unique");
        fields.push(field);
      }
      return fields;
    });
  }
  let maxRows = MAX_ROWS;
  if (spec.maxRows !== undefined) {
    if (!isPositiveInteger(spec.maxRows) || spec.maxRows < 1 || spec.maxRows > MAX_ROWS) {
      invalid("maxRows");
    }
    maxRows = spec.maxRows;
  }
  return { unique, maxRows };
}

interface NamedSpec {
  name: string;
  spec: unknown;
}

function readCollectionList(input: unknown): NamedSpec[] {
  if (Array.isArray(input)) {
    return input.map((item) => {
      if (!isPlainObject(item) || typeof item.name !== "string") invalid("collections");
      return { name: item.name, spec: item };
    });
  }
  if (isPlainObject(input)) {
    return Object.keys(input).map((name) => ({ name, spec: input[name] }));
  }
  invalid("collections");
}

export function validateManifest(input: unknown): NormalizedManifest {
  let rawCollections: unknown;
  if (Array.isArray(input)) {
    rawCollections = input;
  } else if (isPlainObject(input)) {
    rawCollections = hasOwn(input, "collections") ? input.collections : input;
  } else {
    invalid("manifest");
  }
  if (rawCollections === undefined) rawCollections = {};

  const list = readCollectionList(rawCollections);
  if (list.length > MAX_COLLECTIONS) invalid("collections");
  const collections: NormalizedManifest["collections"] = {};
  for (const item of list) {
    assertCollectionName(item.name);
    if (hasOwn(collections, item.name)) invalid("collections");
    collections[item.name] = normalizeCollectionRules(item.spec);
  }
  return { collections };
}
