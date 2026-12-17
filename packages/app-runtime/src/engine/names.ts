export const COLLECTION_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const RESERVED_FIELDS: ReadonlySet<string> = new Set(["id", "createdAt", "updatedAt"]);

export type DbErrorCode =
  | "DB_VALIDATION"
  | "DB_UNIQUE"
  | "DB_LIMIT"
  | "DB_RATE_LIMITED"
  | "DB_NETWORK"
  | "DB_TIMEOUT";

export class AtomsDbError extends Error {
  readonly code: DbErrorCode;

  constructor(code: DbErrorCode, message: string) {
    super(message);
    this.name = "AtomsDbError";
    this.code = code;
  }
}

export function isAtomsDbError(value: unknown): value is AtomsDbError {
  return value instanceof AtomsDbError;
}

export function assertCollectionName(name: string): void {
  if (typeof name !== "string" || !COLLECTION_RE.test(name)) {
    throw new AtomsDbError("DB_VALIDATION", `非法集合名：${String(name)}`);
  }
}

export function assertFieldName(name: string, options?: { allowReserved?: boolean }): void {
  if (typeof name !== "string" || !FIELD_NAME_RE.test(name)) {
    throw new AtomsDbError("DB_VALIDATION", `非法字段名：${String(name)}`);
  }
  if (!options?.allowReserved && RESERVED_FIELDS.has(name)) {
    throw new AtomsDbError("DB_VALIDATION", `保留字段不可写入：${name}`);
  }
}
