export type Task = { id: string; title: string; done: boolean };
const key = "tasks:v1";

export function localTasks(storage?: Pick<Storage, "getItem" | "setItem">) {
  function read(): Task[] {
    const raw = (storage ?? localStorage).getItem(key);
    if (raw === null) return [];
    const invalid = Object.assign(new Error("本机记录损坏，已停止写入"), { code: "INVALID_STORAGE" });
    let rows: unknown;
    try { rows = JSON.parse(raw); } catch { throw invalid; }
    if (!Array.isArray(rows) || !rows.every(t => t && typeof t.id === "string" &&
      typeof t.title === "string" && typeof t.done === "boolean")) throw invalid;
    return rows;
  }
  function save(rows: Task[]) {
    (storage ?? localStorage).setItem(key, JSON.stringify(rows));
  }
  return {
    async list() { return read(); },
    async add(task: Task) {
      const rows = read();
      if (!rows.some(t => t.id === task.id)) save([task, ...rows]);
    },
    async update(id: string, patch: Partial<Omit<Task, "id">>) {
      save(read().map(t => t.id === id ? { ...t, ...patch } : t));
    },
    async remove(id: string) { save(read().filter(t => t.id !== id)); },
  };
}
export const tasks = localTasks();
