import type { TaskRepository } from "../ports/task-repository";
type Row = { id: string; title: string; done: number };
const decode = (row: Row) => ({ ...row, done: Boolean(row.done) });
export function d1Tasks(db: D1Database): TaskRepository {
  return {
    async health() { await db.prepare("SELECT id FROM tasks LIMIT 1").first(); },
    async list() {
      const rows = await db.prepare("SELECT id, title, done FROM tasks ORDER BY rowid DESC").all<Row>();
      return rows.results.map(decode);
    },
    async add(task) {
      const row = await db.prepare(`INSERT INTO tasks (id, title, done) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET id = excluded.id RETURNING id, title, done`)
        .bind(task.id, task.title, Number(task.done)).first<Row>();
      if (!row) throw Object.assign(new Error("Insert failed"), { code: "DB_ERROR" });
      return decode(row);
    },
    async update(id, change) {
      const row = await db.prepare(`UPDATE tasks SET title = COALESCE(?, title), done = COALESCE(?, done)
        WHERE id = ? RETURNING id, title, done`)
        .bind(change.title ?? null, change.done === undefined ? null : Number(change.done), id).first<Row>();
      return row ? decode(row) : null;
    },
    async remove(id) {
      return Boolean(await db.prepare("DELETE FROM tasks WHERE id = ? RETURNING id").bind(id).first());
    },
  };
}
