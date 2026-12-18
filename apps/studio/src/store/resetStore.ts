import { db } from "./dexie";
import { useUiStore } from "./uiStore";

export interface LocalDataSummary {
  projects: number;
  revisions: number;
  messages: number;
}

/** 清空前的二次确认用：列出将被删除的量。 */
export async function countLocalData(): Promise<LocalDataSummary> {
  const [projects, revisions, messages] = await Promise.all([
    db.projects.count(),
    db.projectSnapshots.count(),
    db.messages.count(),
  ]);
  return { projects, revisions, messages };
}

/** 清空本地数据：线上数据不受影响。 */
export async function clearLocalData(): Promise<void> {
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
  });
  useUiStore.getState().reset();
}
