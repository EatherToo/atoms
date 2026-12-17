import { useEffect, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { publishUrl } from "../lib/env";

interface DiscoverItem {
  slug: string;
  title: string;
  description: string;
}

export function DiscoverPage() {
  const [items, setItems] = useState<DiscoverItem[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void fetch(`${publishUrl()}/v1/discover`)
      .then(async (response) => {
        const body = (await response.json()) as { ok?: boolean; data?: unknown; error?: { message?: string } };
        if (!response.ok || body.ok !== true || !Array.isArray(body.data)) {
          throw new Error(body.error?.message ?? `HTTP ${response.status}`);
        }
        return body.data as DiscoverItem[];
      })
      .then((data) => {
        if (!cancelled) setItems(data);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mx-auto w-full max-w-[960px] px-6 py-8">
      <div className="mb-5">
        <h1 className="text-[20px] font-semibold tracking-tight">Discover</h1>
        <p className="mt-0.5 text-[12.5px] text-ink-3">看看别人用 Atoms 做出了什么。</p>
      </div>
      {items === null && !error ? (
        <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
          <Loader2 size={14} className="atoms-spin" /> 正在加载示例应用…
        </div>
      ) : null}
      {error ? (
        <div className="rounded-card border border-line bg-panel p-4 text-[12.5px] text-ink-2">
          <p className="font-medium">无法加载 Discover 列表</p>
          <p className="mt-1 text-ink-3">{error}</p>
          <p className="mt-1 text-ink-3">请确认发布服务已启动（{publishUrl()}），并已执行 pnpm seed。</p>
        </div>
      ) : null}
      {items && items.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">还没有已发布的示例。部署后执行 pnpm seed 写入种子。</p>
      ) : null}
      {items && items.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {items.map((item) => (
            <a
              key={item.slug}
              href={`${publishUrl()}/s/${item.slug}`}
              target="_blank"
              rel="noreferrer"
              className="group rounded-card border border-line bg-panel p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-dialog"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold">{item.title}</h2>
                <ExternalLink size={13} strokeWidth={1.75} className="text-ink-3" />
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-2">{item.description}</p>
              <p className="mt-2 text-[11px] text-ink-3">/s/{item.slug}</p>
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
