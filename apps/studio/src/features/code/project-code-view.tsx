import { useMemo, useState } from "react";
import { Copy, Download, FileCode2 } from "lucide-react";
import hljs from "highlight.js";
import type { ProjectSnapshot } from "../../store/project-snapshot";
import { copyText } from "../../lib/download";
import { formatBytes } from "../../lib/format";
import { useUiStore } from "../../store/uiStore";
import { downloadProjectZip } from "./project-source";

function FileTree({ paths, active, select, prefix = "" }: {
  paths: string[]; active: string; select: (path: string) => void; prefix?: string;
}) {
  const groups = new Map<string, string[]>();
  const files: string[] = [];
  for (const path of paths) {
    const slash = path.indexOf("/", prefix.length);
    if (slash < 0) { files.push(path); continue; }
    const dir = path.slice(0, slash + 1);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(path);
  }
  return <>
    {[...groups].map(([dir, items]) => <details key={dir} open>
      <summary className="cursor-pointer truncate rounded-button px-2 py-1 text-ink-2 hover:bg-line-soft">{dir.slice(prefix.length, -1)}</summary>
      <div className="ml-2 border-l border-line pl-1"><FileTree paths={items} prefix={dir} active={active} select={select} /></div>
    </details>)}
    {files.map(path => <button key={path} type="button" title={path} aria-label={path} aria-pressed={active === path}
      className="flex w-full items-center gap-1 rounded-button px-2 py-1 text-ink-2 hover:bg-line-soft aria-pressed:bg-brand-soft aria-pressed:text-brand"
      onClick={() => select(path)}>
      <FileCode2 size={13} className="shrink-0" /><span className="truncate">{path.slice(prefix.length)}</span>
    </button>)}
  </>;
}

export function ProjectCodeView({ snapshot, name }: { snapshot: ProjectSnapshot; name: string }) {
  const [selected, select] = useState("packages/web/src/App.tsx");
  const paths = useMemo(() => Object.keys(snapshot.files).sort(), [snapshot.files]);
  const path = paths.includes(selected) ? selected : paths[0] ?? "";
  const text = snapshot.files[path] ?? "";
  const highlighted = useMemo(() => {
    const ext = path.split(".").at(-1) ?? "";
    const language = ext === "tsx" ? "typescript" : ext === "jsonc" ? "json" : ext;
    if (text.length > 60_000 || !hljs.getLanguage(language)) return null;
    try { return hljs.highlight(text, { language }).value; } catch { return null; }
  }, [text, path]);
  return <div className="flex h-full min-h-0 bg-panel text-[12px]">
    <aside aria-label="工程文件" className="flex w-[230px] max-w-[42%] shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="border-b border-line px-3 py-2 text-ink-3">{paths.length} 个文件 · {formatBytes(snapshot.bytes)}</div>
      <div className="atoms-scroll min-h-0 flex-1 overflow-auto p-2"><FileTree paths={paths} active={path} select={select} /></div>
      <button type="button" onClick={() => downloadProjectZip(name, snapshot)} className="m-2 flex items-center justify-center gap-1 rounded-button border border-line bg-panel py-2 text-ink-2 hover:bg-line-soft">
        <Download size={14} /> 导出工程 ZIP
      </button>
    </aside>
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 text-ink-2">
        <span dir="rtl" title={path} className="truncate text-left">{path}</span>
        <button type="button" aria-label="复制代码" onClick={() => void copyText(text).then(ok => {
          useUiStore.getState().pushToast({ message: ok ? "已复制当前文件" : "复制失败" });
        })}><Copy size={14} /></button>
      </div>
      <pre key={path} className="atoms-scroll min-h-0 flex-1 overflow-auto p-3 font-mono text-[12.5px] leading-relaxed">
        {highlighted === null ? <code>{text}</code> : <code dangerouslySetInnerHTML={{ __html: highlighted }} />}
      </pre>
    </section>
  </div>;
}
