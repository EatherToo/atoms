import type { Change, Result, Task } from "@app/contracts";
export type { Task } from "@app/contracts";
const apiBase = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");
async function request<T>(method: string, id?: string, body?: unknown): Promise<T> {
  const url = apiBase + "/api/v1/tasks" + (id ? `/${encodeURIComponent(id)}` : "");
  const res = await fetch(url, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await res.json() as Result<T>;
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
  return result.data;
}
export const tasks = {
  list: () => request<Task[]>("GET"),
  add: (task: Task) => request<Task>("POST", undefined, task),
  update: (id: string, change: Change) => request<Task>("PATCH", id, change),
  remove: (id: string) => request<null>("DELETE", id),
};
