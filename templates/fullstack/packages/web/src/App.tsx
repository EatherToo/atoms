import { useEffect, useState } from "react";
import { Dialog } from "@app/ui";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useView } from "./stores/view-store";
import { tasks, type Task } from "./data/http-tasks";

function Editor({ task, busy, save }: {
  task?: Task;
  busy: boolean;
  save: (title: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  return <Dialog.Root open={open} onOpenChange={value => { setError(false); setOpen(value); }}>
    <Dialog.Trigger asChild>
      {task ? <button disabled={busy} aria-label={`编辑${task.title}`}><Pencil size={16} /></button>
        : <button disabled={busy} className="primary flex items-center gap-1"><Plus size={18} />新建任务</button>}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 bg-black/25" />
      <Dialog.Content className="fixed left-1/2 top-1/2 w-[90%] max-w-sm -translate-1/2 rounded-3xl bg-white p-6 shadow-xl">
        <Dialog.Title className="text-xl font-bold">{task ? "编辑任务" : "新建任务"}</Dialog.Title>
        <Dialog.Description className="my-2 text-sm">请输入 1 至 120 个字符。</Dialog.Description>
        <form onSubmit={async e => {
          e.preventDefault();
          const title = String(new FormData(e.currentTarget).get("title")).trim();
          if (title && await save(title)) setOpen(false);
          else setError(true);
        }}>
          <input className="my-3 w-full rounded-lg border p-3" name="title" aria-label="任务名称" required maxLength={120} defaultValue={task?.title} />
          {error && <p role="alert">请检查内容与存储状态后重试。</p>}
          <div className="mt-4 flex justify-end gap-2">
            <Dialog.Close type="button">取消</Dialog.Close>
            <button disabled={busy} className="primary">保存</button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function App() {
  const [rows, setRows] = useState<Task[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const { filter, select } = useView();
  async function refresh(change?: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await change?.();
      setRows(await tasks.list());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法加载任务，请重试");
      return false;
    } finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const visible = rows.filter(t => filter === "全部" || t.done === (filter === "已完成"));
  return <main className="mx-auto max-w-2xl px-5 py-16">
    <p className="mb-3 text-xs tracking-widest">{import.meta.env.MODE === "development" ? "预览数据 · 重启后重置" : "共享清单 · 请勿存放敏感数据"}</p>
    <header className="flex items-center justify-between gap-2">
      <h1 className="text-3xl font-bold">任务清单</h1>
      <Editor busy={busy} save={title => refresh(() => tasks.add({ id: crypto.randomUUID(), title, done: false }))} />
    </header>
    <nav aria-label="任务筛选" className="my-6 flex items-center gap-1 text-sm">
      {(["全部", "待完成", "已完成"] as const).map(f =>
        <button key={f} aria-pressed={filter === f} onClick={() => select(f)}>{f}</button>)}
      <button className="ml-auto" aria-label="刷新" disabled={busy} onClick={() => refresh()}><RefreshCw size={16} /></button>
    </nav>
    {error && <p role="alert" className="mb-3 text-red-700">{error}</p>}
    <ul aria-busy={busy} className="divide-y divide-black/10 rounded-2xl bg-white px-4 shadow-sm">
      {visible.map(t => <li key={t.id} className="flex items-center py-3">
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <input type="checkbox" disabled={busy} checked={t.done} onChange={() => refresh(() => tasks.update(t.id, { done: !t.done }))} />
          <span className={`break-all ${t.done ? "line-through opacity-60" : ""}`}>{t.title}</span>
        </label>
        <Editor task={t} busy={busy} save={title => refresh(() => tasks.update(t.id, { title }))} />
        <button aria-label={`删除${t.title}`} disabled={busy} onClick={() => refresh(() => tasks.remove(t.id))}><Trash2 size={16} /></button>
      </li>)}
      {!visible.length && !error && <li className="py-16 text-center text-sm">{busy ? "加载中…" : "这里还没有任务"}</li>}
    </ul>
  </main>;
}
