import { create } from "zustand";
import type { DesignHover, DesignSelection, L2State } from "../../bridge/designBridge";

export interface DesignStoreState {
  on: boolean;
  hovered?: DesignHover;
  selected?: DesignSelection;
  panelTab: "text" | "style" | "ai";
  l2: L2State;
  /** L1 optimistic html rendered before the debounced version commit lands. */
  overrideHtml: string | null;
  setOn(on: boolean): void;
  setHovered(hover: DesignHover | undefined): void;
  select(selection: DesignSelection): void;
  clearSelection(): void;
  setPanelTab(tab: "text" | "style" | "ai"): void;
  setL2(patch: Partial<L2State>): void;
  setOverrideHtml(html: string | null): void;
  reset(): void;
}

const initial = {
  on: false,
  hovered: undefined,
  selected: undefined,
  panelTab: "text" as const,
  l2: { status: "idle" as const, instruction: "" },
  overrideHtml: null,
};

export const useDesignStore = create<DesignStoreState>((set) => ({
  ...initial,
  setOn: (on) =>
    set(
      on
        ? { on: true }
        : { on: false, hovered: undefined, selected: undefined, l2: { status: "idle", instruction: "" } },
    ),
  setHovered: (hovered) => set({ hovered }),
  select: (selected) => set({ selected, hovered: undefined, l2: { status: "idle", instruction: "" } }),
  clearSelection: () => set({ selected: undefined, hovered: undefined }),
  setPanelTab: (panelTab) => set({ panelTab }),
  setL2: (patch) => set((state) => ({ l2: { ...state.l2, ...patch } })),
  setOverrideHtml: (overrideHtml) => set({ overrideHtml }),
  reset: () => set({ ...initial }),
}));

export function useDesignSession(): DesignStoreState {
  return useDesignStore();
}
