export type QueryValue = string | number | boolean | null;
export type OrderDirection = "asc" | "desc";
export type OrderBy = [string, OrderDirection];

export interface AtomsDbRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface AtomsDbQuery {
  where?: Record<string, QueryValue>;
  orderBy?: OrderBy;
  limit?: number;
  offset?: number;
}

export interface CollectionRules {
  unique: string[][];
  maxRows: number;
}

export interface NormalizedManifest {
  collections: Record<string, CollectionRules>;
}

export interface CollectionSpec {
  name: string;
  unique: string[][];
  maxRows: number;
}
