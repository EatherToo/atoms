import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useLiveQuery } from "dexie-react-hooks";
import { X } from "lucide-react";
import { formatBytes } from "../../lib/format";
import { isValidSlug, randomSlug, slugIssue } from "../../lib/slug";
import { getProjectSnapshot } from "../../store/project-snapshot";
import { getProject } from "../../store/projectStore";
import { readPublishKey, writePublishKey } from "../../store/settingsStore";
import type { Project } from "../../store/types";
import { publishSnapshot } from "./project-jobs";

const labels: Record<string, string> = {
  booting: "启动浏览器构建环境", installing: "正在浏览器内安装依赖", building: "正在浏览器内构建前端和 Worker",
  collecting: "正在收集构建产物", uploading: "正在上传产物并部署到 Cloudflare", published: "已发布",
};

const field = "mt-1 block h-9 w-full rounded-input border border-line bg-panel px-2 text-[13px] focus:border-brand";

export function ProjectPublishDialog({project, open, onOpenChange}: {
  project: Project; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const id = project.id;
  const current = useLiveQuery(() => getProject(id), [id]) ?? project;
  const revision = current.sourceRevision!;
  const snapshot = useLiveQuery(() => open ? getProjectSnapshot(id, revision) : undefined, [open, id, revision]);
  const savedKey = useLiveQuery(() => readPublishKey(), []);
  const [draftKey, setDraftKey] = useState("");
  const [address, setAddress] = useState(() => randomSlug());
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const job = current.publication;
  const slug = job?.slug ?? current.publishedSlug ?? address;
  const permit = draftKey.trim() || savedKey;
  const live = current.hostedRelease;

  async function run(action: () => Promise<unknown>) {
    if (!permit || busy) return;
    setBusy(true);
    setError("");
    try {
      if (draftKey.trim()) {
        await writePublishKey(permit);
        setDraftKey("");
      }
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发布服务暂时不可用");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
      <Dialog.Content className="atoms-scroll fixed right-0 top-0 z-50 flex h-full w-[420px] max-w-[96vw] flex-col gap-4 overflow-auto border-l border-line bg-panel p-5 text-[13px] shadow-dialog">
        <div className="flex items-center justify-between">
          <Dialog.Title className="text-[17px] font-semibold">发布工程</Dialog.Title>
          <Dialog.Close aria-label="关闭 Publish"><X size={16} /></Dialog.Close>
        </div>
        <Dialog.Description className="text-ink-2">Publish 会在当前浏览器内构建前端与 Worker，再上传预构建产物到 Cloudflare。构建时请保持此页面打开，预览数据不会上传。</Dialog.Description>
        <section className="rounded-card border border-line bg-sidebar p-3">
          <strong>当前草稿 v{revision}</strong> · {current.sourceTemplate === "fullstack" ? "全栈" : "纯前端"}
          {snapshot && <p className="mt-1 text-ink-2">{Object.keys(snapshot.files).length} 个文件 · {formatBytes(snapshot.sourceSize)}</p>}
          {current.sourceTemplate === "fullstack" && <p className="mt-2">首次发布将创建独立 D1 数据库。应用接口默认公开读写，请勿存放敏感信息。</p>}
        </section>
        {live && <a href={live.url} target="_blank" rel="noreferrer" className="break-all text-brand underline">线上版本 v{current.publishedVersion} · {live.url}</a>}
        <label>应用地址标识<input className={field} value={slug} disabled={busy || !!job || !!current.publishedSlug}
          onChange={e => setAddress(e.target.value)} /></label>
        {!isValidSlug(slug) && <p role="alert">{slugIssue(slug) ?? "应用地址格式错误"}</p>}
        <label>发布许可码<input className={field} type="password" value={draftKey} autoComplete="off"
          placeholder={savedKey ? "已保存在本机，输入新许可码可更换" : "由平台部署者提供"}
          onChange={e => setDraftKey(e.target.value)} /></label>
        {job && <div role="status" className="rounded-card border border-line p-3">v{job.sourceRevision} · {labels[stage || job.status] ?? job.status}
          {job.error && <p>{job.error.message}</p>}
        </div>}
        {error && <p role="alert" className="text-ink-2">{error}</p>}
        <div className="mt-auto flex justify-end gap-3">
          <button className="rounded-button bg-brand px-4 py-2 text-white disabled:opacity-50"
            disabled={busy || !snapshot || snapshot.revision !== revision || !permit || !isValidSlug(slug) || current.publishedVersion === revision}
            onClick={() => void run(async () => {
              setStage("booting");
              await publishSnapshot(id, revision, slug, { onStage: setStage });
              setStage("published");
            })}>
            {busy ? (labels[stage] ?? "正在发布…") : current.publishedVersion === revision ? "已是最新版本" : live ? "Update" : "Publish"}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
