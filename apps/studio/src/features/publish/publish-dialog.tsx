import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Copy, ExternalLink, Loader2, ShieldAlert, X } from "lucide-react";
import { validateManifest } from "@atoms/app-runtime/engine";
import { composePublishHtml } from "@atoms/app-runtime";
import { staticScan } from "@atoms/design-patch";
import type { Project } from "../../store/types";
import { getDraftVersion } from "../../store/versionStore";
import { recordPublished, recordUnpublished } from "../../store/projectStore";
import { ensureWorkspace, readPublishKey, writePublishKey } from "../../store/settingsStore";
import { exportProject } from "../../store/exportImport";
import { listRecords } from "../../store/appDataStore";
import { useUiStore } from "../../store/uiStore";
import { useConsoleStore } from "../../bridge/consoleStore";
import { copyText, downloadText } from "../../lib/download";
import { formatBytes, relativeTime } from "../../lib/format";
import { maskSecret } from "../../lib/redact";
import { publishedUrl, publishSitePrefix } from "../../lib/env";
import { isValidSlug, randomSlug, slugIssue } from "../../lib/slug";
import { projectExportFileName } from "../projects/project-io";
import {
  checkSlugAvailability,
  deleteRelease,
  fetchReleaseMetadata,
  publishRelease,
  PublishApiError,
  type ReleaseMetadata,
} from "./publish-client";

interface PrepublishCheck {
  label: string;
  ok: boolean;
  detail?: string;
}

function parsePreviewFields(data: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // A malformed local row contributes no business fields.
  }
  return {};
}

export function PublishDialog({
  open,
  onOpenChange,
  project,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: Project | undefined;
}) {
  const projectId = project?.id ?? "";
  const version = useLiveQuery(() => (projectId ? getDraftVersion(projectId) : Promise.resolve(undefined)), [projectId]);
  const savedKey = useLiveQuery(() => readPublishKey(), []);
  const consoleState = useConsoleStore((store) => store.projects[projectId]);
  const [slug, setSlug] = useState("");
  const [slugStatus, setSlugStatus] = useState<"idle" | "checking" | "available" | "taken" | "invalid" | "error">("idle");
  const [slugMessage, setSlugMessage] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [copyPreview, setCopyPreview] = useState(true);
  const [resetData, setResetData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [online, setOnline] = useState<ReleaseMetadata | null>(null);

  const preview = useLiveQuery(
    async () => {
      if (!projectId || !version) return { initialData: {}, count: 0, bytes: 0 };
      const initialData: Record<string, Record<string, unknown>[]> = {};
      let count = 0;
      for (const collection of version.meta.collections) {
        const records = await listRecords(projectId, collection.name);
        initialData[collection.name] = records.map((record) => parsePreviewFields(record.data));
        count += records.length;
      }
      return {
        initialData,
        count,
        bytes: new TextEncoder().encode(JSON.stringify(initialData)).length,
      };
    },
    [projectId, version?.id],
  ) ?? { initialData: {}, count: 0, bytes: 0 };

  useEffect(() => {
    if (!open || !project) return;
    setSlug(project.publishedSlug ?? randomSlug());
    setSlugStatus("idle");
    setSlugMessage("");
    setError("");
    setResetData(false);
    setEditingKey(false);
    setCopyPreview(true);
  }, [open, project?.id, project?.publishedSlug]);

  useEffect(() => {
    if (!open) return;
    setCopyPreview(preview.bytes <= 300 * 1024);
  }, [open, preview.bytes]);

  useEffect(() => {
    if (!editingKey && savedKey !== undefined) setKeyInput(savedKey);
  }, [savedKey, editingKey]);

  useEffect(() => {
    if (!open || !project?.publishedSlug) {
      setOnline(null);
      return;
    }
    let cancelled = false;
    void fetchReleaseMetadata(project.publishedSlug)
      .then((data) => {
        if (!cancelled) setOnline(data);
      })
      .catch(() => {
        if (!cancelled) setOnline(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, project?.publishedSlug]);

  useEffect(() => {
    if (!open || !project || project.publishedSlug) return;
    if (!slug) return;
    const issue = slugIssue(slug);
    if (issue || !isValidSlug(slug)) {
      setSlugStatus("invalid");
      setSlugMessage(issue ?? "地址格式不正确");
      return;
    }
    setSlugStatus("checking");
    setSlugMessage("");
    let cancelled = false;
    const timer = setTimeout(() => {
      void checkSlugAvailability(slug)
        .then((data) => {
          if (cancelled) return;
          if (data.available) {
            setSlugStatus("available");
            setSlugMessage("可以使用");
          } else {
            setSlugStatus("taken");
            setSlugMessage(data.reason === "INVALID_SLUG" ? "地址格式不正确" : "该地址已被占用");
          }
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          setSlugStatus("error");
          setSlugMessage(cause instanceof Error ? cause.message : "无法检查地址");
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, slug, project?.publishedSlug, project?.id]);

  const checks = useMemo<PrepublishCheck[]>(() => {
    if (!version) {
      return [{ label: "存在可运行版本", ok: false, detail: "先在聊天里生成或使用模板" }];
    }
    const html = version.html;
    const bytes = new TextEncoder().encode(html).length;
    const viewport = /<meta[^>]+name=["']viewport["']/i.test(html);
    let manifestOk = true;
    let manifestDetail = "";
    try {
      validateManifest(version.meta.collections);
    } catch (cause) {
      manifestOk = false;
      manifestDetail = cause instanceof Error ? cause.message : "manifest 非法";
    }
    const warnings = staticScan(html).warnings;
    const errors = (consoleState?.entries ?? []).filter((entry) => entry.level === "error");
    return [
      { label: "存在可运行版本", ok: true },
      {
        label: "体积 ≤ 48KB 且含 viewport",
        ok: bytes <= 48 * 1024 && viewport,
        ...(bytes > 48 * 1024 || !viewport ? { detail: !viewport ? "缺少 viewport meta" : "HTML 超过 48KB" } : {}),
      },
      { label: "manifest 合法（≤8 集合、名称/unique 合法）", ok: manifestOk, ...(manifestDetail ? { detail: manifestDetail } : {}) },
      {
        label: "当前版本 Console 错误数 = 0",
        ok: errors.length === 0,
        ...(errors.length > 0 ? { detail: errors.slice(0, 3).map((entry) => entry.message).join("；") } : {}),
      },
      {
        label: "静态合规（外链资源 / 网络调用 / storage / dialog）",
        ok: warnings.length === 0,
        ...(warnings.length > 0 ? { detail: warnings.map((item) => `${item.code}：${item.message}`).join("；") } : {}),
      },
    ];
  }, [version, consoleState]);

  if (!project) return null;
  const published = Boolean(project.publishedSlug);
  const upToDate = published && project.draftVersion === project.publishedVersion;
  const blocked = checks.some((check) => !check.ok);
  const effectiveKey = savedKey && !editingKey ? savedKey : keyInput.trim();
  const slugOk = published || slugStatus === "available" || slugStatus === "error";
  const canPublish = Boolean(version) && !blocked && slugOk && effectiveKey !== "" && !busy;
  const manifestCollections = version?.meta.collections ?? [];
  const onlineRecords = online?.backend.records ?? 0;
  const warningCount = version ? staticScan(version.html).warnings.length : 0;

  const saveKey = async () => {
    const value = keyInput.trim();
    if (value) {
      await writePublishKey(value);
      setEditingKey(false);
    }
  };

  const doPublish = async () => {
    if (!version) return;
    if (!effectiveKey) {
      setError("请填写发布许可码");
      return;
    }
    if (!published && slugStatus !== "available" && slugStatus !== "error") return;
    if (resetData && !window.confirm("用预览数据重置线上数据？这将清空并替换线上现有记录，不可恢复。")) return;
    setBusy(true);
    setError("");
    try {
      if (effectiveKey !== savedKey) await saveKey();
      const workspace = await ensureWorkspace();
      const html = composePublishHtml(version.html, slug);
      const includeData = !published ? copyPreview : resetData;
      const initialData = includeData ? preview.initialData : undefined;
      const manifest = {
        collections: Object.fromEntries(
          manifestCollections.map((collection) => [
            collection.name,
            { unique: collection.unique, maxRows: collection.maxRows },
          ]),
        ),
      };
      const data = await publishRelease(
        slug,
        {
          workspaceId: workspace.id,
          projectId: project.id,
          title: version.meta.title,
          description: "",
          html,
          version: version.n,
          manifest,
          ...(initialData === undefined ? {} : { initialData }),
          ...(!published && resetData ? { resetData: true } : {}),
          ...(published && resetData ? { resetData: true } : {}),
        },
        { publishKey: effectiveKey, ...(project.ownerToken ? { ownerToken: project.ownerToken } : {}) },
      );
      await recordPublished(project.id, {
        slug,
        version: data.version,
        ...(data.ownerToken ? { ownerToken: data.ownerToken } : {}),
      });
      setOnline({
        slug,
        title: version.meta.title,
        version: data.version,
        size: html.length,
        updatedAt: data.updatedAt,
        backend: data.backend,
      });
      setResetData(false);
      useUiStore.getState().pushToast({ message: published ? `已更新线上 · v${data.version}` : "发布成功" });
    } catch (cause) {
      if (cause instanceof PublishApiError) {
        setError(
          cause.code === "FORBIDDEN"
            ? "发布被拒绝：请检查发布许可码和所有权凭据（403 FORBIDDEN）"
            : cause.code === "RATE_LIMITED"
              ? "发布过于频繁，请稍后再试（429 RATE_LIMITED）"
              : cause.message,
        );
      } else {
        setError(cause instanceof Error ? cause.message : "发布失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    if (!project.publishedSlug) return;
    if (!window.confirm(`将下线页面并删除 ${onlineRecords} 条线上数据，不可恢复。确定取消发布？`)) return;
    if (!effectiveKey) {
      setError("需要发布许可码才能取消发布");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await deleteRelease(project.publishedSlug, {
        publishKey: effectiveKey,
        ...(project.ownerToken ? { ownerToken: project.ownerToken } : {}),
      });
      await recordUnpublished(project.id);
      setOnline(null);
      useUiStore.getState().pushToast({ message: "已取消发布，线上数据已删除" });
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "取消发布失败");
    } finally {
      setBusy(false);
    }
  };

  const saveOwner = async () => {
    const data = await exportProject(project.id);
    downloadText(projectExportFileName(project.name), JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    useUiStore.getState().pushToast({ message: "已导出项目 JSON（含所有权凭据，请妥善保存）" });
  };

  const showSuccess = published && upToDate;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="atoms-scroll fixed right-0 top-0 z-50 flex h-full w-[420px] max-w-[96vw] flex-col overflow-auto border-l border-line bg-panel p-5 shadow-dialog">
          <div className="mb-3 flex items-start justify-between">
            <div>
              <Dialog.Title className="text-[17px] font-semibold">Publish</Dialog.Title>
              <Dialog.Description className="mt-1 text-[12px] leading-relaxed text-ink-2">
                Publish 会把当前版本发布到公开链接；之后的修改只保存在编辑器里，直到你点击 Update。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭 Publish"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-button text-ink-3 hover:bg-line-soft"
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </Dialog.Close>
          </div>

          <section className="mb-3">
            {savedKey && !editingKey ? (
              <div className="flex items-center justify-between gap-2 rounded-input border border-line bg-sidebar px-2.5 py-1.5 text-[11.5px] text-ink-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span>已保存发布许可码</span>
                  <span className="truncate font-mono text-ink-3">{maskSecret(savedKey)}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingKey(true);
                    setKeyInput("");
                  }}
                  className="shrink-0 text-brand underline-offset-2 hover:underline"
                >
                  更换
                </button>
              </div>
            ) : (
              <>
                <label className="mb-1 block text-[12px] font-medium" htmlFor="publish-key-input">
                  发布许可码
                </label>
                <input
                  id="publish-key-input"
                  type="password"
                  value={keyInput}
                  onChange={(event) => setKeyInput(event.target.value)}
                  onBlur={() => void saveKey()}
                  placeholder="由部署者提供，用于防止未授权发布"
                  className="h-8 w-full rounded-input border border-line bg-panel px-2.5 text-[12px] outline-none focus:border-brand/60"
                />
                <p className="mt-1 text-[11px] text-ink-3">由部署者提供，用于防止未授权发布。</p>
              </>
            )}
          </section>

          {showSuccess ? (
            <div className="flex-1 space-y-3">
              <div className="rounded-card border border-ok/30 bg-ok/5 px-3 py-2 text-[12px] text-ok">✓ 已发布</div>
              <div className="rounded-card border border-line bg-panel p-3">
                <div className="mb-1 text-[11.5px] text-ink-3">线上链接</div>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-sidebar px-2 py-1 text-[11.5px]">
                    {publishedUrl(project.publishedSlug!)}
                  </code>
                  <button
                    type="button"
                    aria-label="复制线上链接"
                    onClick={() => void copyText(publishedUrl(project.publishedSlug!)).then(() => useUiStore.getState().pushToast({ message: "已复制线上链接" }))}
                    className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
                  >
                    <Copy size={13} strokeWidth={1.75} />
                  </button>
                  <a
                    href={publishedUrl(project.publishedSlug!)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="打开线上应用"
                    className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
                  >
                    <ExternalLink size={13} strokeWidth={1.75} />
                  </a>
                </div>
                <p className="mt-2 text-[12px] text-ink-2">
                  线上版本 v{project.publishedVersion} · 更新于 {relativeTime(project.publishedAt)} · 线上数据 {onlineRecords || online?.backend.records || 0} 条
                </p>
                <p className="mt-1 text-[11.5px] text-ink-3">更新最多 1 分钟后生效；可先强刷页面查看。</p>
              </div>
              <div className="rounded-card border border-line bg-sidebar p-3 text-[12px] leading-relaxed text-ink-2">
                <div className="mb-1 font-medium text-ink">保存所有权凭据</div>
                清除本地数据后将失去 Update / 取消发布的能力，请导出项目 JSON 妥善保管。
                <button
                  type="button"
                  onClick={() => void saveOwner()}
                  className="mt-2 block rounded-button border border-line bg-panel px-3 py-1.5 text-[12px] hover:bg-line-soft"
                >
                  保存所有权凭据
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void doDelete()}
                className="w-full rounded-button border border-danger/30 px-3 py-1.5 text-[12px] text-danger hover:bg-danger/5 disabled:opacity-50"
              >
                {busy ? "处理中…" : "取消发布"}
              </button>
              {error ? <p className="text-[12px] text-danger">{error}</p> : null}
            </div>
          ) : (
            <div className="flex-1 space-y-3">
              <section>
                <label className="mb-1 block text-[12px] font-medium" htmlFor="publish-slug-input">
                  网站地址
                </label>
                {published ? (
                  <div className="rounded-input border border-line bg-sidebar px-2.5 py-1.5 text-[12px] text-ink-2">
                    {publishedUrl(project.publishedSlug!)}
                    <p className="mt-1 text-[11px] text-ink-3">已发布后 slug 只读；Update 不会改变地址。</p>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center rounded-input border border-line focus-within:border-brand/60">
                      <span className="min-w-0 max-w-[160px] truncate border-r border-line bg-sidebar px-2 py-1.5 text-[11px] text-ink-3">
                        {publishSitePrefix()}
                      </span>
                      <input
                        id="publish-slug-input"
                        value={slug}
                        onChange={(event) => setSlug(event.target.value.toLowerCase())}
                        className="h-8 min-w-0 flex-1 bg-transparent px-2 text-[12px] outline-none"
                      />
                    </div>
                    <p
                      className={`mt-1 text-[11px] ${
                        slugStatus === "taken" || slugStatus === "invalid"
                          ? "text-danger"
                          : slugStatus === "available"
                            ? "text-ok"
                            : "text-ink-3"
                      }`}
                    >
                      {slugStatus === "checking" ? "检查地址…" : slugMessage || "3–30 位小写字母/数字/连字符，首尾非连字符"}
                    </p>
                  </>
                )}
              </section>

              <section>
                <div className="mb-1 text-[12px] font-medium">发布前检查</div>
                <ul className="space-y-1">
                  {checks.map((check) => (
                    <li key={check.label} className="flex gap-2 text-[11.5px]">
                      <span className={check.ok ? "text-ok" : "text-danger"}>{check.ok ? "✓" : "✕"}</span>
                      <span className="min-w-0 flex-1">
                        <span className={check.ok ? "text-ink-2" : "text-danger"}>{check.label}</span>
                        {!check.ok && check.detail ? (
                          <span className="mt-0.5 block break-words text-[11px] text-ink-3">{check.detail}</span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="rounded-card border border-line bg-sidebar p-3">
                <div className="text-[12px] font-medium">云端数据</div>
                {manifestCollections.length === 0 ? (
                  <p className="mt-1 text-[11.5px] text-ink-2">此应用不保存数据（纯展示页）</p>
                ) : (
                  <>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-ink-2">
                      将创建/使用云端数据集合：{manifestCollections.map((item) => item.name).join("、")}
                    </p>
                    {published ? (
                      <>
                        <p className="mt-1 text-[11.5px] text-ink-3">线上已有 {onlineRecords} 条数据 · 更新不会改动数据</p>
                        <label className="mt-2 flex items-center gap-2 text-[11.5px] text-ink-2">
                          <input
                            type="checkbox"
                            checked={resetData}
                            onChange={(event) => setResetData(event.target.checked)}
                          />
                          用预览数据重置线上数据（{preview.count} 条，会清空线上现有数据）
                        </label>
                      </>
                    ) : (
                      <label className="mt-2 flex items-start gap-2 text-[11.5px] text-ink-2">
                        <input
                          type="checkbox"
                          checked={copyPreview}
                          onChange={(event) => setCopyPreview(event.target.checked)}
                        />
                        <span>
                          把预览里的 {preview.count} 条数据复制为线上初始数据
                          {preview.bytes > 300 * 1024 ? (
                            <span className="mt-0.5 block text-warn">预览数据超过 300KB，默认不复制。</span>
                          ) : null}
                        </span>
                      </label>
                    )}
                  </>
                )}
              </section>

              {error ? (
                <div className="rounded-button border border-danger/40 bg-danger/5 px-2.5 py-2 text-[12px] text-danger">
                  {error}
                </div>
              ) : null}

              <button
                type="button"
                disabled={!canPublish}
                onClick={() => void doPublish()}
                className="flex w-full items-center justify-center gap-1.5 rounded-button bg-brand px-3 py-2 text-[13px] font-medium text-white hover:bg-brand-hover disabled:bg-ink-3"
              >
                {busy ? <Loader2 size={14} className="atoms-spin" /> : null}
                {busy
                  ? published
                    ? "更新中…"
                    : "发布中…"
                  : published
                    ? `Update · 将 v${project.draftVersion} 更新到线上`
                    : "Publish"}
              </button>
              {blocked ? (
                <p className="flex items-start gap-1.5 text-[11.5px] text-danger">
                  <ShieldAlert size={13} strokeWidth={1.75} className="mt-0.5 shrink-0" />
                  发布前检查未通过，修复后再发布。
                </p>
              ) : null}
              {published && project.draftVersion === project.publishedVersion ? (
                <p className="text-center text-[11.5px] text-ink-3">已是最新</p>
              ) : null}
              {version ? (
                <p className="text-center text-[11px] text-ink-3">
                  当前草稿 v{version.n} · {formatBytes(version.meta.bytes)}
                  {warningCount > 0 ? ` · ${warningCount} 项静态提示` : ""}
                </p>
              ) : null}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
