import { useMemo, useState } from "react";
import hljs from "highlight.js";
import "highlight.js/styles/github.css";
import { Check, Copy, Download, FileCode2, X } from "lucide-react";
import { composeExportHtml } from "@atoms/app-runtime";
import type { Project, Version } from "../../store/types";
import { downloadText, copyText } from "../../lib/download";
import { formatBytes } from "../../lib/format";
import { useUiStore } from "../../store/uiStore";

function exportFileName(name: string): string {
  return `${name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "app"}.html`;
}

export function CodeView({ project, version }: { project: Project; version: Version | undefined }) {
  const [tipOpen, setTipOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const html = version?.html ?? "";
  const lines = useMemo(() => {
    if (!html) return [];
    try {
      return hljs.highlight(html, { language: "xml" }).value.split("\n");
    } catch {
      return html.split("\n");
    }
  }, [html]);

  if (!version) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-canvas text-[12.5px] text-ink-3">
        <FileCode2 size={26} strokeWidth={1.5} />
        <p>还没有生成代码</p>
        <button
          type="button"
          onClick={() => useUiStore.getState().setRightTab("preview")}
          className="rounded-button border border-line bg-panel px-3 py-1.5 text-ink-2 hover:bg-line-soft"
        >
          去 Preview 创建
        </button>
      </div>
    );
  }

  const exportHtml = () => {
    const exported = composeExportHtml(version.html, `p-${project.id}`);
    downloadText(exportFileName(project.name), exported, "text/html;charset=utf-8");
    useUiStore.getState().pushToast({ message: "已导出离线 HTML；数据只保存在本机浏览器" });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      {tipOpen ? (
        <div className="flex shrink-0 items-center justify-between border-b border-line-soft bg-brand-soft px-3 py-1.5 text-[11.5px] text-brand">
          <span>要修改页面？切到 Preview，用 ✧ 编辑点选元素，或在对话里描述修改。</span>
          <button type="button" aria-label="关闭提示" onClick={() => setTipOpen(false)}>
            <X size={12} strokeWidth={1.75} />
          </button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[208px] shrink-0 flex-col border-r border-line bg-sidebar">
          <div className="p-2">
            <div className="flex items-center gap-2 rounded-button bg-brand-soft px-2 py-1.5 text-[12px] text-ink">
              <FileCode2 size={14} strokeWidth={1.75} className="text-brand" />
              <span className="flex-1">index.html</span>
              <span className="text-[10.5px] text-ink-3">{formatBytes(version.meta.bytes)}</span>
            </div>
            <div className="mt-2 px-2 text-[11px] leading-relaxed text-ink-3">
              {formatBytes(version.meta.bytes)} · {version.meta.lines} 行 · v{version.n}
            </div>
          </div>
          <div className="mt-auto border-t border-line p-2">
            <button
              type="button"
              onClick={exportHtml}
              className="flex w-full items-center justify-center gap-1.5 rounded-button border border-line bg-panel px-2 py-1.5 text-[12px] text-ink-2 hover:bg-line-soft"
            >
              <Download size={13} strokeWidth={1.75} /> 导出 HTML
            </button>
          </div>
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
            <span className="text-[12px] text-ink-2">index.html</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="复制代码"
                title="复制"
                onClick={() => {
                  void copyText(version.html).then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  });
                }}
                className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
              >
                {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
              </button>
              <button
                type="button"
                aria-label="下载 HTML"
                title="下载"
                onClick={exportHtml}
                className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
              >
                <Download size={14} strokeWidth={1.75} />
              </button>
            </div>
          </div>
          <div className="atoms-scroll min-h-0 flex-1 overflow-auto bg-panel">
            <pre className="atoms-code-view m-0 px-3 py-3 font-mono text-[12.5px] leading-[1.6]">
              <code>
                {lines.map((line, index) => (
                  <span key={index} className="code-line flex">
                    <span className="atoms-code-line-text flex-1" dangerouslySetInnerHTML={{ __html: line || " " }} />
                  </span>
                ))}
              </code>
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
