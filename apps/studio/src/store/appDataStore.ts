import { db } from "./dexie";
import type { AppRecord } from "./types";

/** 预览期 atoms.db 的存储层：只负责落库与事务原子性；
 *  查询 / 校验 / 唯一 / $inc 语义由 `@atoms/app-runtime/engine`（08）提供，宿主侧组合。 */

export async function listRecords(projectId: string, collection: string): Promise<AppRecord[]> {
  const records = await db.appData.where("[projectId+collection]").equals([projectId, collection]).toArray();
  return records.sort((left, right) =>
    left.createdAt === right.createdAt
      ? left.id < right.id
        ? -1
        : 1
      : left.createdAt < right.createdAt
        ? -1
        : 1,
  );
}

export async function getRecord(
  projectId: string,
  collection: string,
  id: string,
): Promise<AppRecord | undefined> {
  return db.appData.get([projectId, collection, id]);
}

export async function countRecords(projectId: string, collection: string): Promise<number> {
  return db.appData.where("[projectId+collection]").equals([projectId, collection]).count();
}

export async function putRecord(record: AppRecord): Promise<void> {
  await db.appData.put(record);
}

export async function deleteRecord(projectId: string, collection: string, id: string): Promise<boolean> {
  const key: [string, string, string] = [projectId, collection, id];
  const existing = await db.appData.get(key);
  if (!existing) return false;
  await db.appData.delete(key);
  return true;
}

export async function clearProjectData(projectId: string): Promise<void> {
  await db.appData
    .where("[projectId+collection]")
    .between([projectId, ""], [projectId, "\uffff"])
    .delete();
}

export interface RecordsTransaction {
  get(id: string): Promise<AppRecord | undefined>;
  list(): Promise<AppRecord[]>;
  count(): Promise<number>;
  put(record: AppRecord): Promise<void>;
  delete(id: string): Promise<boolean>;
}

/**
 * 读 → 校验 → 写的整段在一个 Dexie readwrite 事务内完成，
 * 因此同一浏览器 profile 内跨标签页是原子的（03 §6）。跨设备原子性由云端 D1 保证。
 */
export async function transactRecords<T>(
  projectId: string,
  collection: string,
  body: (tx: RecordsTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction("rw", db.appData, async () => {
    const tx: RecordsTransaction = {
      get: (id) => getRecord(projectId, collection, id),
      list: () => listRecords(projectId, collection),
      count: () => countRecords(projectId, collection),
      put: (record) => putRecord(record),
      delete: (id) => deleteRecord(projectId, collection, id),
    };
    return body(tx);
  });
}
