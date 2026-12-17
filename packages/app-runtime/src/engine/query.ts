import type { AtomsDbQuery, AtomsDbRecord, OrderBy, QueryValue } from "./types.js";

export interface NormalizedQuery {
  where: Record<string, QueryValue>;
  orderBy: OrderBy;
  limit: number;
  offset: number;
}

function compareValues(a: unknown, b: unknown): number {
  const aEmpty = a === null || a === undefined;
  const bEmpty = b === null || b === undefined;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function isNullish(value: unknown): boolean {
  return value === null || value === undefined;
}

function matchesWhere(row: AtomsDbRecord, where: Record<string, QueryValue>): boolean {
  for (const key of Object.keys(where)) {
    const expected = where[key];
    if (expected === null) {
      if (row[key] !== null && row[key] !== undefined) return false;
    } else if (row[key] !== expected) {
      return false;
    }
  }
  return true;
}

/**
 * Sorts values by the documented comparator: null/missing always last, numbers
 * numerically, everything else via localeCompare. Equal values fall back to
 * ascending id without being reversed by a descending orderBy; that keeps
 * pagination stable.
 */
export function applyQuery<T extends AtomsDbRecord>(
  rows: readonly T[],
  q?: NormalizedQuery | AtomsDbQuery,
): T[] {
  const where = q?.where ?? {};
  const orderBy: OrderBy = q?.orderBy ?? ["createdAt", "asc"];
  const field = orderBy[0];
  const ascending = orderBy[1] !== "desc";
  const limit = q?.limit ?? 500;
  const offset = q?.offset ?? 0;

  const filtered = rows.filter((row) => matchesWhere(row, where));
  filtered.sort((left, right) => {
    const compared = compareValues(left[field], right[field]);
    if (compared !== 0) {
      if (isNullish(left[field]) || isNullish(right[field])) return compared;
      return ascending ? compared : -compared;
    }
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
  return filtered.slice(offset, offset + limit);
}
