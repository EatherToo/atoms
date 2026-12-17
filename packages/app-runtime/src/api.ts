import type { AtomsDbQuery, AtomsDbRecord, QueryValue } from "./engine/index.js";
import type { AiChatMessage } from "./protocol.js";

export interface AtomsCollection {
  list(query?: AtomsDbQuery): Promise<AtomsDbRecord[]>;
  get(id: string): Promise<AtomsDbRecord | null>;
  count(where?: Record<string, QueryValue>): Promise<number>;
  insert(record: Record<string, unknown>): Promise<AtomsDbRecord>;
  update(id: string, patch: Record<string, unknown>): Promise<AtomsDbRecord | null>;
  remove(id: string): Promise<boolean>;
}

export interface AtomsIncOptions {
  min?: number;
}

export interface AtomsInc {
  $inc: number;
  $min?: number;
}

export interface AtomsDbApi {
  collection(name: string): AtomsCollection;
  inc(n: number, opts?: AtomsIncOptions): AtomsInc;
}

export interface AtomsAiApi {
  /** Ask the Studio-configured model for one text reply. Preview host only. */
  chat(messages: readonly AiChatMessage[]): Promise<string>;
}

export interface AtomsAppGlobal {
  db: AtomsDbApi;
  ai?: AtomsAiApi;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
