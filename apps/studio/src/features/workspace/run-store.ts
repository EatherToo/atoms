import { create } from "zustand";
import type { Step } from "../../store/types";

export interface StreamingToolCall {
  id: string;
  name: string;
  argsText: string;
}

export interface ActiveRunView {
  projectId: string;
  text: string;
  mode: string;
  steps: Step[];
  streamText: string;
  reasoningText: string;
  streamingTools: StreamingToolCall[];
  startedAt: number;
}

interface RunViewState {
  active: Record<string, ActiveRunView | undefined>;
  begin(view: ActiveRunView): void;
  setSteps(projectId: string, steps: Step[]): void;
  appendStream(projectId: string, delta: string): void;
  appendReasoning(projectId: string, delta: string): void;
  startToolDraft(projectId: string, id: string, name: string): void;
  appendToolDraftArgs(projectId: string, id: string, delta: string): void;
  clearToolDrafts(projectId: string): void;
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
  appendReasoning: (projectId, delta) => {
    const current = get().active[projectId];
    if (!current) return;
    const reasoningText = (current.reasoningText + delta).slice(-12_000);
    set({
      active: {
        ...get().active,
        [projectId]: { ...current, reasoningText },
      },
    });
  },
  startToolDraft: (projectId, id, name) => {
    const current = get().active[projectId];
    if (!current || current.streamingTools.some((tool) => tool.id === id)) return;
    set({
      active: {
        ...get().active,
        [projectId]: {
          ...current,
          streamingTools: [...current.streamingTools, { id, name, argsText: "" }],
        },
      },
    });
  },
  appendToolDraftArgs: (projectId, id, delta) => {
    const current = get().active[projectId];
    if (!current) return;
    set({
      active: {
        ...get().active,
        [projectId]: {
          ...current,
          streamingTools: current.streamingTools.map((tool) =>
            tool.id === id ? { ...tool, argsText: (tool.argsText + delta).slice(-4000) } : tool,
          ),
        },
      },
    });
  },
  clearToolDrafts: (projectId) => {
    const current = get().active[projectId];
    if (!current || current.streamingTools.length === 0) return;
    set({ active: { ...get().active, [projectId]: { ...current, streamingTools: [] } } });
  },
  clear: (projectId) => {
    const next = { ...get().active };
    delete next[projectId];
    set({ active: next });
  },
}));
