export type Task = { id: string; title: string; done: boolean };
export type Change = Partial<Omit<Task, "id">>;
export type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export function parseChange(value: unknown): Change | null {
  if (!value || typeof value !== "object") return null;
  const patch: Change = {};
  if ("title" in value) {
    if (typeof value.title !== "string" || !value.title.trim() || value.title.length > 120) return null;
    patch.title = value.title.trim();
  }
  if ("done" in value) {
    if (typeof value.done !== "boolean") return null;
    patch.done = value.done;
  }
  return Object.keys(patch).length ? patch : null;
}
