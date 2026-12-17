import { create } from "zustand";
import type { Step } from "../../store/types";

export interface ActiveRunView {
  projectId: string;
  text: string;
  mode: string;
  steps: Step[];
  streamText: string;
  startedAt: number;
}

interface RunViewState {
  active: Record<string, ActiveRunView | undefined>;
  begin(view: ActiveRunView): void;
  setSteps(projectId: string, steps: Step[]): void;
  appendStream(projectId: string, delta: string): void;
  clear(projectId: string): void;
}

/** Ephemeral streaming state only; messages/versions stay authoritative in Dexie. */
export const useRunViewStore = create<RunViewState>((set, get) => ({
  active: {},
  begin: (view) => set({ active: { ...get().active, [view.projectId]: view } }),
  setSteps: (projectId, steps) => {
    const current = get().active[projectId];
    if (!current) return;
    set({ active: { ...get().active, [projectId]: { ...current, steps } } });
  },
  appendStream: (projectId, delta) => {
    const current = get().active[projectId];
    if (!current) return;
    set({
      active: {
        ...get().active,
        [projectId]: { ...current, streamText: current.streamText + delta },
      },
    });
  },
  clear: (projectId) => {
    const next = { ...get().active };
    delete next[projectId];
    set({ active: next });
  },
}));
