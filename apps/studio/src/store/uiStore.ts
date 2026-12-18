import { create } from "zustand";
import { newId } from "../lib/id";

export type BuildState = "idle" | "running";
export type BuildOutcome = "success" | "error";
export type ModalKind = "connectors" | "model" | "publish" | "usage";

export interface Toast {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

/** 只管内存 / UI 态；持久层的唯一真源是 Dexie。 */
interface UiState {
  currentProjectId: string | null;
  buildState: BuildState;
  lastOutcome: BuildOutcome | null;
  rightTab: "preview" | "code";
  activeModal: ModalKind | null;
  toasts: Toast[];

  setCurrentProject(projectId: string | null): void;
  startBuild(): boolean;
  finishBuild(outcome: BuildOutcome): void;
  setRightTab(tab: "preview" | "code"): void;
  openModal(modal: ModalKind): void;
  closeModal(): void;
  pushToast(toast: Omit<Toast, "id">): void;
  dismissToast(id: string): void;
  reset(): void;
}

const initial = {
  currentProjectId: null,
  buildState: "idle" as BuildState,
  lastOutcome: null,
  rightTab: "preview" as const,
  activeModal: null,
  toasts: [] as Toast[],
};

export const useUiStore = create<UiState>((set, get) => ({
  ...initial,

  setCurrentProject: (projectId) => set({ currentProjectId: projectId }),

  // 单例运行：running 期间禁止并发构建（03 §3.1）
  startBuild: () => {
    if (get().buildState === "running") return false;
    set({ buildState: "running", lastOutcome: null });
    return true;
  },

  finishBuild: (outcome) => set({ buildState: "idle", lastOutcome: outcome }),

  setRightTab: (tab) => set({ rightTab: tab }),

  openModal: (modal) => set({ activeModal: modal }),

  closeModal: () => set({ activeModal: null }),

  pushToast: (toast) => set({ toasts: [...get().toasts, { ...toast, id: newId(12) }] }),

  dismissToast: (id) => set({ toasts: get().toasts.filter((toast) => toast.id !== id) }),

  reset: () => set({ ...initial }),
}));
