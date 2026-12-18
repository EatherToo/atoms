import { useLiveQuery } from "dexie-react-hooks";
import { getProjectSnapshot, type ProjectSnapshot } from "../../store/project-snapshot";
import { createProjectZip } from "../../lib/project-zip";
import { useUiStore } from "../../store/uiStore";

export function useProjectSource(id: string | undefined, revision: number | undefined) {
  const result = useLiveQuery(async () => {
    if (!id || !revision) return null;
    try {
      const snapshot = await getProjectSnapshot(id, revision);
      return { id, revision, snapshot, error: snapshot ? "" : "未找到当前工程版本" };
    } catch (err) {
      return { id, revision, snapshot: undefined, error: err instanceof Error ? err.message : "读取工程失败" };
    }
  }, [id, revision]);
  // A live query may retain the prior result while switching revisions.
  return result && result.id === id && result.revision === revision ? result : undefined;
}

export function downloadProjectZip(name: string, snapshot: ProjectSnapshot) {
  try {
    const url = URL.createObjectURL(createProjectZip(snapshot.files));
    const anchor = document.createElement("a");
    anchor.download = `${name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "app"}-v${snapshot.revision}.zip`;
    anchor.href = url;
    document.body.appendChild(anchor);
    try { anchor.click(); } finally {
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  } catch {
    useUiStore.getState().pushToast({ message: "工程 ZIP 导出失败，请检查源码后重试" });
  }
}
