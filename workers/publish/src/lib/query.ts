import {
  AtomsDbError,
  RESERVED_FIELDS,
  applyQuery,
  assertFieldName,
  type AtomsDbRecord,
  type NormalizedQuery,
  type QueryValue,
} from "@atoms/app-runtime/engine";

interface RecordRow {
  id: string;
  data: string;
  created_at: string;
  updated_at: string;
}

interface CountRow {
  count: number;
}

const COLUMN_FOR_RESERVED_FIELD: Record<string, string> = {
  id: "id",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

const TOTAL_QUERY_LIMIT = 1_000_000;

export interface SqlFragment {
  sql: string;
  params: unknown[];
}

export function rowToRecord(row: RecordRow): AtomsDbRecord {
  const business = JSON.parse(row.data) as Record<string, unknown>;
  return {
    ...business,
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function boundValue(value: QueryValue): unknown {
  return typeof value === "boolean" ? (value ? 1 : 0) : value;
}

/**
 * Build the SQL predicate for a normalized `where` object. Field names are
 * whitelisted before being placed into a JSON path; values are always bound.
 * The generated predicate matches engine equality semantics, including
 * null/missing-field matching and JSON type distinctions.
 */
export function buildWhereSql(where: Record<string, QueryValue>): SqlFragment {
  const conditions: string[] = [];
  const params: unknown[] = [];

  for (const field of Object.keys(where)) {
    assertFieldName(field, { allowReserved: true });
    const value = where[field];
    if (value === undefined) continue;
    const column = COLUMN_FOR_RESERVED_FIELD[field];
    if (column) {
      if (value === null) {
        conditions.push(`(${column} IS NULL)`);
      } else {
        conditions.push(`${column} = ?`);
        params.push(boundValue(value));
      }
      continue;
    }

    assertFieldName(field);
    const path = `'$.${field}'`;
    if (value === null) {
      conditions.push(
        `(json_extract(data, ${path}) IS NULL OR json_type(data, ${path}) IS NULL)`,
      );
    } else if (typeof value === "boolean") {
      conditions.push(`json_type(data, ${path}) = ?`);
      params.push(value ? "true" : "false");
    } else if (typeof value === "number") {
      conditions.push(
        `(json_type(data, ${path}) IN ('integer', 'real') AND json_extract(data, ${path}) = ?)`,
      );
      params.push(value);
    } else if (typeof value === "string") {
      conditions.push(
        `(json_type(data, ${path}) = 'text' AND json_extract(data, ${path}) = ?)`,
      );
      params.push(value);
    } else {
      throw new AtomsDbError("DB_VALIDATION", `非法查询字段值：${field}`);
    }
  }

  return {
    sql: conditions.length > 0 ? ` AND ${conditions.join(" AND ")}` : "",
    params,
  };
}

export function usesSqlOrder(orderBy: [string, "asc" | "desc"]): boolean {
  return RESERVED_FIELDS.has(orderBy[0]);
}

async function loadAllRows(
  db: D1Database,
  slug: string,
  collection: string,
): Promise<AtomsDbRecord[]> {
  const result = await db
    .prepare(
      "SELECT id, data, created_at, updated_at FROM app_records WHERE slug = ? AND collection = ?",
    )
    .bind(slug, collection)
    .all<RecordRow>();
  return result.results.map(rowToRecord);
}

function countFromRows(rows: AtomsDbRecord[], query: NormalizedQuery): number {
  return applyQuery(rows, {
    where: query.where,
    orderBy: query.orderBy,
    limit: TOTAL_QUERY_LIMIT,
    offset: 0,
  }).length;
}

export async function listRecords(
  db: D1Database,
  slug: string,
  collection: string,
  query: NormalizedQuery,
): Promise<{ items: AtomsDbRecord[]; total: number }> {
  const fragment = buildWhereSql(query.where);
  const [orderField, orderDirection] = query.orderBy;

  if (usesSqlOrder(query.orderBy)) {
    const column = COLUMN_FOR_RESERVED_FIELD[orderField];
    const direction = orderDirection === "desc" ? "DESC" : "ASC";
    try {
      const listSql =
        `SELECT id, data, created_at, updated_at FROM app_records ` +
        `WHERE slug = ? AND collection = ?${fragment.sql} ` +
        `ORDER BY ${column} ${direction}, id ASC LIMIT ? OFFSET ?`;
      const list = await db
        .prepare(listSql)
        .bind(slug, collection, ...fragment.params, query.limit, query.offset)
        .all<RecordRow>();
      const countRow = await db
        .prepare(
          `SELECT COUNT(*) AS count FROM app_records ` +
            `WHERE slug = ? AND collection = ?${fragment.sql}`,
        )
        .bind(slug, collection, ...fragment.params)
        .first<CountRow>();
      return {
        items: list.results.map(rowToRecord),
        total: Number(countRow?.count ?? 0),
      };
    } catch {
      // Fall through to the memory path when JSON functions/SQL fail.
    }
  }

  const rows = await loadAllRows(db, slug, collection);
  let total: number;
  try {
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS count FROM app_records ` +
          `WHERE slug = ? AND collection = ?${fragment.sql}`,
      )
      .bind(slug, collection, ...fragment.params)
      .first<CountRow>();
    total = Number(countRow?.count ?? 0);
  } catch {
    total = countFromRows(rows, query);
  }
  return {
    items: applyQuery(rows, query),
    total,
  };
}

export async function countRecords(
  db: D1Database,
  slug: string,
  collection: string,
  where: Record<string, QueryValue>,
): Promise<number> {
  const fragment = buildWhereSql(where);
  try {
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS count FROM app_records ` +
          `WHERE slug = ? AND collection = ?${fragment.sql}`,
      )
      .bind(slug, collection, ...fragment.params)
      .first<CountRow>();
    return Number(countRow?.count ?? 0);
  } catch {
    const rows = await loadAllRows(db, slug, collection);
    return countFromRows(rows, {
      where,
      orderBy: ["createdAt", "asc"],
      limit: TOTAL_QUERY_LIMIT,
      offset: 0,
    });
  }
}
