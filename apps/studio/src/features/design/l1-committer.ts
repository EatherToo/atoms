import { applyL1Patch, extractMeta, l1OpLabel, type L1Op } from "@atoms/design-patch";
import { commitVersion, getDraftVersion, undoVersion } from "../../store/versionStore";
import { useUiStore } from "../../store/uiStore";
import { useDesignStore } from "./use-design-session";

const DEBOUNCE_MS = 300;

class L1Committer {
  private pendingHtml: string | null = null;
  private label = "样式";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private committing = false;

  constructor(private readonly projectId: string) {}

  apply = async (op: L1Op): Promise<boolean> => {
    const base =
      this.pendingHtml ?? (await getDraftVersion(this.projectId))?.html ?? null;
    if (base === null) {
      useUiStore.getState().pushToast({ message: "还没有可修改的版本" });
      return false;
    }
    const result = applyL1Patch(base, op);
    if (!result.ok) {
      useUiStore.getState().pushToast({ message: result.reason });
      return false;
    }
    this.pendingHtml = result.html;
    this.label = l1OpLabel(op);
    useDesignStore.getState().setOverrideHtml(result.html);
    this.schedule();
    return true;
  };

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, DEBOUNCE_MS);
  }

  flush = async (): Promise<void> => {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pendingHtml === null) return;
    if (this.committing) return;
    this.committing = true;
    const html = this.pendingHtml;
    this.pendingHtml = null;
    try {
      const meta = extractMeta(html);
      const version = await commitVersion({
        projectId: this.projectId,
        html,
        label: `L1 · ${this.label}`,
        source: "l1",
        meta,
      });
      useUiStore.getState().pushToast({
        message: `已更新 · v${version.n}`,
        actionLabel: "撤销",
        onAction: () => {
          void undoVersion(this.projectId).then((undone) => {
            useUiStore.getState().pushToast({ message: `已撤销 · v${undone.n}` });
          });
        },
      });
    } catch (error) {
      useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "保存版本失败" });
    } finally {
      this.committing = false;
      if (this.pendingHtml !== null) this.schedule();
    }
  };
}

const committers = new Map<string, L1Committer>();

export function getL1Committer(projectId: string): L1Committer {
  let committer = committers.get(projectId);
  if (!committer) {
    committer = new L1Committer(projectId);
    committers.set(projectId, committer);
  }
  return committer;
}

export async function flushAndUndo(projectId: string): Promise<void> {
  await getL1Committer(projectId).flush();
  try {
    const version = await undoVersion(projectId);
    useUiStore.getState().pushToast({ message: `已撤销 · v${version.n}` });
  } catch (error) {
    useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "没有可撤销的版本" });
  }
}
