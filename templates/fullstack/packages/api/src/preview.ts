import type { Task } from "@app/contracts";
import { createApp } from "./app";

export function preview(appOrigin?: string) {
  const rows = new Map<string, Task>();
  return createApp({
    async health() {},
    async list() { return [...rows.values()].reverse(); },
    async add(task) {
      const existing = rows.get(task.id);
      if (existing) return existing;
      rows.set(task.id, task);
      return task;
    },
    async update(id, change) {
      const old = rows.get(id);
      if (!old) return null;
      const task = { ...old, ...change };
      rows.set(id, task);
      return task;
    },
    async remove(id) { return rows.delete(id); },
  }, appOrigin);
}
