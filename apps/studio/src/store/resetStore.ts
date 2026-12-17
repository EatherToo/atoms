import { db } from "./dexie";
import { useUiStore } from "./uiStore";

export interface LocalDataSummary {
  projects: number;
  versions: number;
  messages: number;
  appData: number;
}

/** 清空前的二次确认用：列出将被删除的量（03 §7）。 */
export async function countLocalData(): Promise<LocalDataSummary> {
  const [projects, versions, messages, appData] = await Promise.all([
    db.projects.count(),
    db.versions.count(),
    db.messages.count(),
    db.appData.count(),
  ]);
  return { projects, versions, messages, appData };
}

/** 清空本地数据：线上数据不受影响，但会失去控制权——调用方必须先提示导出项目 JSON。 */
export async function clearLocalData(): Promise<void> {
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
  });
  useUiStore.getState().reset();
}
