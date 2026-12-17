import { create } from "zustand";
import { newId } from "../lib/id";

export type ConsoleLevel = "error" | "warn";

export interface ConsoleEntry {
  id: string;
  level: ConsoleLevel;
  message: string;
  ts: number;
  versionN: number;
}

export interface ConsoleState {
  entries: ConsoleEntry[];
  errorCount: number;
  truncated: boolean;
}

export const CONSOLE_MAX_ENTRIES = 200;
export const CONSOLE_MESSAGE_LIMIT = 500;

function emptyState(): ConsoleState {
  return { entries: [], errorCount: 0, truncated: false };
}

interface ConsoleStoreState {
  projects: Record<string, ConsoleState>;
  versionByProject: Record<string, number>;
  push(projectId: string, versionN: number, level: ConsoleLevel, message: string, ts?: number): void;
  reset(projectId: string, versionN: number): void;
  clear(projectId: string): void;
  clearAll(): void;
}

export const useConsoleStore = create<ConsoleStoreState>((set, get) => ({
  projects: {},
  versionByProject: {},

  push: (projectId, versionN, level, message, ts = Date.now()) => {
    const existing = get().versionByProject[projectId];
    if (existing !== undefined && existing !== versionN) {
      set({
        versionByProject: { ...get().versionByProject, [projectId]: versionN },
        projects: { ...get().projects, [projectId]: emptyState() },
      });
    } else if (existing === undefined) {
      set({ versionByProject: { ...get().versionByProject, [projectId]: versionN } });
    }
    const current = get().projects[projectId] ?? emptyState();
    const entry: ConsoleEntry = {
      id: newId(),
      level,
      message: message.slice(0, CONSOLE_MESSAGE_LIMIT),
      ts,
      versionN,
    };
    const entries = [...current.entries, entry];
    let truncated = current.truncated;
    if (entries.length > CONSOLE_MAX_ENTRIES) {
      entries.splice(0, entries.length - CONSOLE_MAX_ENTRIES);
      truncated = true;
    }
    set({
      projects: {
        ...get().projects,
        [projectId]: {
          entries,
          errorCount: current.errorCount + (level === "error" ? 1 : 0),
          truncated,
        },
      },
    });
  },

  reset: (projectId, versionN) => {
    set({
      projects: { ...get().projects, [projectId]: emptyState() },
      versionByProject: { ...get().versionByProject, [projectId]: versionN },
    });
  },

  clear: (projectId) => {
    set({ projects: { ...get().projects, [projectId]: emptyState() } });
  },

  clearAll: () => set({ projects: {}, versionByProject: {} }),
}));

export function getConsoleState(projectId: string): ConsoleState {
  return useConsoleStore.getState().projects[projectId] ?? emptyState();
}

export function pushConsoleEntry(
  projectId: string,
  versionN: number,
  level: ConsoleLevel,
  message: string,
  ts?: number,
): void {
  useConsoleStore.getState().push(projectId, versionN, level, message, ts);
}

export function resetConsole(projectId: string, versionN: number): void {
  useConsoleStore.getState().reset(projectId, versionN);
}

export function clearConsole(projectId: string): void {
  useConsoleStore.getState().clear(projectId);
}

export function consoleErrorSummary(projectId: string, limit = 3): string {
  const state = getConsoleState(projectId);
  return state.entries
    .filter((entry) => entry.level === "error")
    .slice(0, limit)
    .map((entry) => entry.message)
    .join("\n");
}
