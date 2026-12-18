import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

const migrationPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "migrations",
);
const schemaSql = readdirSync(migrationPath).filter(name => name.endsWith(".sql")).sort()
  .map(name => readFileSync(join(migrationPath, name), "utf8")).join("\n");

interface D1MetaLike {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
}

export interface ExecutedQuery {
  sql: string;
  params: unknown[];
}

function toSqlValue(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return value as SQLInputValue;
  return String(value);
}

function makeMeta(changes: number, lastRowId: number): D1MetaLike {
  return {
    duration: 0,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

function isSelect(sql: string): boolean {
  return /^\s*(?:select|pragma|with)\b/i.test(sql);
}

export class TestD1Statement {
  readonly sql: string;
  readonly params: unknown[];
  private readonly db: TestD1;

  constructor(db: TestD1, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): TestD1Statement {
    return new TestD1Statement(this.db, this.sql, values);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const rows = this.db.executeRows(this.sql, this.params);
    const row = rows[0];
    if (!row) return null;
    if (colName !== undefined) return (row[colName] as T) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<unknown> {
    if (isSelect(this.sql)) {
      const results = this.db.executeRows(this.sql, this.params) as T[];
      return { success: true, results, meta: this.db.lastMeta };
    }
    const result = this.db.executeWrite(this.sql, this.params);
    return { success: true, results: [], meta: result };
  }

  async run(): Promise<unknown> {
    if (isSelect(this.sql)) {
      const results = this.db.executeRows(this.sql, this.params);
      return { success: true, results, meta: this.db.lastMeta };
    }
    const meta = this.db.executeWrite(this.sql, this.params);
    return { success: true, results: [], meta };
  }

  /** Internal helper used by TestD1.batch. */
  executeForBatch(): unknown {
    if (isSelect(this.sql)) {
      const results = this.db.executeRows(this.sql, this.params);
      return { success: true, results, meta: this.db.lastMeta };
    }
    const meta = this.db.executeWrite(this.sql, this.params);
    return { success: true, results: [], meta };
  }
}

export class TestD1 {
  readonly sqlite: DatabaseSync;
  readonly log: ExecutedQuery[] = [];
  lastMeta: D1MetaLike = makeMeta(0, 0);

  constructor(schema: string = schemaSql) {
    this.sqlite = new DatabaseSync(":memory:");
    this.sqlite.exec(schema);
  }

  prepare(query: string): TestD1Statement {
    return new TestD1Statement(this, query, []);
  }

  async batch<T = unknown>(statements: TestD1Statement[]): Promise<unknown[]> {
    this.sqlite.exec("BEGIN");
    try {
      const results: unknown[] = [];
      for (const statement of statements) {
        if (!(statement instanceof TestD1Statement)) {
          throw new TypeError("batch expects statements created by this database");
        }
        results.push(statement.executeForBatch());
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      try {
        this.sqlite.exec("ROLLBACK");
      } catch {
        // ignore rollback failures
      }
      throw error;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    this.sqlite.exec(query);
    return { count: 1, duration: 0 };
  }

  clearLog(): void {
    this.log.length = 0;
  }

  close(): void {
    this.sqlite.close();
  }

  executeRows(sql: string, params: unknown[]): Record<string, unknown>[] {
    this.log.push({ sql, params: [...params] });
    const statement = this.sqlite.prepare(sql);
    const rows = statement.all(...params.map(toSqlValue)) as Record<string, unknown>[];
    this.lastMeta = makeMeta(0, 0);
    return rows.map((row) => ({ ...row }));
  }

  executeWrite(sql: string, params: unknown[]): D1MetaLike {
    this.log.push({ sql, params: [...params] });
    const statement = this.sqlite.prepare(sql);
    const result = statement.run(...params.map(toSqlValue));
    const changes = Number(result.changes ?? 0);
    const lastRowId = Number(result.lastInsertRowid ?? 0);
    this.lastMeta = makeMeta(changes, lastRowId);
    return this.lastMeta;
  }
}

/** Convenience for tests that just want an empty D1 database. */
export function createTestD1(): TestD1 {
  return new TestD1();
}
