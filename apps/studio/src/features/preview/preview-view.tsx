import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import * as Select from "@radix-ui/react-select";
import {
  Check,
  ChevronDown,
  Code2,
  Maximize2,
  Monitor,
  PlayCircle,
  RotateCw,
  Smartphone,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import type { Project, Version } from "../../store/types";
import { useUiStore } from "../../store/uiStore";
import { clearConsole, useConsoleStore } from "../../bridge/consoleStore";
import { createPreviewHost, type PreviewHost } from "../../bridge/previewHost";
import { clockTime } from "../../lib/format";
import { useDesignStore } from "../design/use-design-session";
import { DesignOverlay } from "../design/design-overlay";
import { DesignPanel } from "../design/design-panel";
import { queueProjectMessage, startProjectRun } from "../workspace/run-controller";
import { routeFor } from "../workspace/navigation";

function Skeleton() {
  return (
    <div className="mx-auto flex h-full w-full max-w-[960px] flex-col gap-4 p-6">
      <div className="atoms-skeleton h-6 w-1/2 rounded" />
      <div className="atoms-skeleton h-10 w-2/3 rounded" />
      <div className="grid flex-1 grid-cols-3 gap-3">
        {[0, 1, 2].map((item) => (
          <div key={item} className="atoms-skeleton rounded-card" />
        ))}
      </div>
    </div>
  );
}

export function ConsoleDrawer({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const state = useConsoleStore((store) => store.projects[projectId]);
  const entries = state?.entries ?? [];
  const errorCount = state?.errorCount ?? 0;
  const [height, setHeight] = useState(160);
  const running = useUiStore((store) => store.buildState === "running");

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    const move = (moveEvent: PointerEvent) => {
      setHeight(Math.max(100, Math.min(420, startHeight + (startY - moveEvent.clientY))));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const fix = async () => {
    const errors = entries.filter((entry) => entry.level === "error").slice(0, 3).map((entry) => entry.message);
    if (errors.length === 0) return;
    const text = `请修复预览中的这些错误：\n${errors.map((message) => `- ${message}`).join("\n")}`;
    if (running) await queueProjectMessage(projectId, text);
    else void startProjectRun({ projectId, text, mode: "build" });
    onClose();
  };

  return (
    <div className="shrink-0 border-t border-line bg-panel" style={{ height }}>
      <div
        onPointerDown={startDrag}
        className="flex h-4 cursor-row-resize items-center justify-center"
        title="拖动调整高度"
      >
        <span className="h-1 w-8 rounded-full bg-line" />
      </div>
      <div className="flex items-center justify-between border-b border-line-soft px-3 pb-1.5">
        <span className="text-[11.5px] font-medium text-ink-2">
          Console {errorCount > 0 ? <span className="text-danger">●{errorCount}</span> : null}
        </span>
        <div className="flex items-center gap-2 text-[11.5px]">
          <button
            type="button"
            disabled={errorCount === 0}
            onClick={() => void fix()}
            className="text-ink-2 underline-offset-2 hover:underline disabled:text-ink-3 disabled:no-underline"
          >
            让 Agent 修复
          </button>
          <button
            type="button"
            onClick={() => clearConsole(projectId)}
            className="text-ink-2 hover:text-ink"
          >
            清空
          </button>
          <button type="button" aria-label="关闭 Console" onClick={onClose} className="text-ink-3 hover:text-ink">
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      <div className="atoms-scroll h-[calc(100%-44px)] overflow-auto px-3 py-1.5 font-mono text-[11.5px]">
        {entries.length === 0 ? (
          <p className="px-1 py-3 text-ink-3">暂无错误</p>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="flex gap-2 py-0.5">
              <span className="shrink-0 text-ink-3">{clockTime(entry.ts)}</span>
              <span className={`shrink-0 uppercase ${entry.level === "error" ? "text-danger" : "text-warn"}`}>
                {entry.level}
              </span>
              <span className="min-w-0 break-all text-ink-2">{entry.message}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function PreviewView({
  projectId,
  project,
  version,
}: {
  projectId: string;
  project: Project;
  version: Version | undefined;
}) {
  const device = useUiStore((store) => store.deviceMode);
  const setDevice = useUiStore((store) => store.setDeviceMode);
  const buildState = useUiStore((store) => store.buildState);
  const designOn = useDesignStore((store) => store.on);
  const overrideHtml = useDesignStore((store) => store.overrideHtml);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<PreviewHost | null>(null);
  const lastRendered = useRef<string | null>(null);
  const lastVersion = useRef<number | undefined>(undefined);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [page, setPage] = useState("__top__");
  const consoleState = useConsoleStore((store) => store.projects[projectId]);
  const errorCount = consoleState?.errorCount ?? 0;
  const running = buildState === "running";

  const displayHtml = overrideHtml ?? version?.html ?? null;
  const hasVersion = version !== undefined;

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const host = createPreviewHost({
      onDesignHover: (hover) => useDesignStore.getState().setHovered(hover),
      onDesignSelect: (selection) => useDesignStore.getState().select(selection),
      onDesignClear: () => {
        const state = useDesignStore.getState();
        state.setHovered(undefined);
        if (state.selected) state.clearSelection();
      },
      onDesignExitRequest: () => {
        const state = useDesignStore.getState();
        if (state.selected) state.clearSelection();
        else state.setOn(false);
      },
    });
    hostRef.current = host;
    host.mount(iframe, projectId, version?.n ?? 0);
    if (version) {
      host.render(version.html, version.n);
      lastRendered.current = `${version.n}:${version.html}`;
    } else {
      lastRendered.current = null;
    }
    return () => {
      host.dispose();
      hostRef.current = null;
      lastRendered.current = null;
    };
    // version is read only for the initial render; later changes go through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, hasVersion]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || displayHtml === null) return;
    const key = `${version?.n ?? 0}:${displayHtml}`;
    if (lastRendered.current === key) return;
    lastRendered.current = key;
    host.render(displayHtml, version?.n ?? 0);
  }, [displayHtml, version?.n]);

  useEffect(() => {
    if (lastVersion.current === undefined) {
      lastVersion.current = version?.n;
      return;
    }
    if (lastVersion.current === version?.n) return;
    lastVersion.current = version?.n;
    const state = useDesignStore.getState();
    state.setOverrideHtml(state.overrideHtml === version?.html ? null : state.overrideHtml);
    state.clearSelection();
  }, [version?.n, version?.html]);

  useEffect(() => {
    hostRef.current?.setDesignMode(designOn);
  }, [designOn]);

  useEffect(() => {
    const hadSelection = () => {
      const state = useDesignStore.getState();
      return Boolean(state.selected || state.hovered);
    };
    const onResize = () => {
      const had = hadSelection();
      const state = useDesignStore.getState();
      state.setHovered(undefined);
      state.clearSelection();
      if (had) useUiStore.getState().pushToast({ message: "窗口变化，请重新点选元素" });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!useDesignStore.getState().selected) return;
    useDesignStore.getState().clearSelection();
    useUiStore.getState().pushToast({ message: "已切换设备，请重新点选元素" });
  }, [device]);

  const reload = () => {
    if (!version) return;
    useDesignStore.getState().clearSelection();
    hostRef.current?.render(displayHtml ?? version.html, version.n);
    lastRendered.current = `${version.n}:${displayHtml ?? version.html}`;
  };

  const pages = version?.meta.pages ?? [];
  const selectValue = pages.some((item) => item.name === page) ? page : "__top__";

  const navigatePage = (value: string) => {
    setPage(value);
    hostRef.current?.navigate(value === "__top__" ? "__top__" : value);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <button
          type="button"
          aria-pressed={designOn}
          disabled={!version}
          onClick={() => useDesignStore.getState().setOn(!designOn)}
          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] ${
            designOn ? "border-brand bg-brand text-white" : "border-line bg-panel text-ink-2 hover:bg-line-soft"
          } disabled:opacity-50`}
        >
          <Sparkles size={13} strokeWidth={1.75} />
          编辑
        </button>
        <div className="flex items-center rounded-full border border-line bg-panel p-0.5">
          <button
            type="button"
            aria-label="桌面预览"
            aria-pressed={device === "desktop"}
            onClick={() => setDevice("desktop")}
            className={`grid h-6 w-7 place-items-center rounded-full ${
              device === "desktop" ? "bg-line-soft text-ink" : "text-ink-3"
            }`}
          >
            <Monitor size={13} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="手机预览"
            aria-pressed={device === "mobile"}
            onClick={() => setDevice("mobile")}
            className={`grid h-6 w-7 place-items-center rounded-full ${
              device === "mobile" ? "bg-line-soft text-ink" : "text-ink-3"
            }`}
          >
            <Smartphone size={13} strokeWidth={1.75} />
          </button>
        </div>
        <Select.Root value={selectValue} onValueChange={navigatePage} disabled={!version}>
          <Select.Trigger
            aria-label="选择页面"
            className="inline-flex h-7 items-center gap-1 rounded-button border border-line px-2 text-[12px] text-ink-2 disabled:opacity-50"
          >
            <Select.Value placeholder="页面" />
            <Select.Icon>
              <ChevronDown size={12} strokeWidth={1.75} />
            </Select.Icon>
          </Select.Trigger>
          <Select.Portal>
            <Select.Content
              position="popper"
              sideOffset={4}
              className="z-50 rounded-card border border-line bg-panel p-1 shadow-dialog"
            >
              <Select.Viewport>
                <Select.Item value="__top__" className="cursor-pointer rounded-button px-2 py-1 text-[12px] outline-none data-[highlighted]:bg-line-soft">
                  <Select.ItemText>顶部</Select.ItemText>
                </Select.Item>
                {pages.map((item) => (
                  <Select.Item
                    key={`${item.index}-${item.name}`}
                    value={item.name}
                    className="cursor-pointer rounded-button px-2 py-1 text-[12px] outline-none data-[highlighted]:bg-line-soft"
                  >
                    <Select.ItemText>{item.name}</Select.ItemText>
                  </Select.Item>
                ))}
              </Select.Viewport>
            </Select.Content>
          </Select.Portal>
        </Select.Root>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            aria-label="刷新预览"
            title="刷新预览"
            disabled={!version}
            onClick={reload}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft disabled:opacity-50"
          >
            <RotateCw size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="在新窗口打开预览"
            title="在新窗口打开"
            disabled={!version}
            onClick={() => window.open(routeFor.preview(projectId), "_blank", "noopener")}
            className="grid h-7 w-7 place-items-center rounded-button text-ink-2 hover:bg-line-soft disabled:opacity-50"
          >
            <Maximize2 size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="打开 Console"
            onClick={() => setConsoleOpen((open) => !open)}
            className={`inline-flex h-7 items-center gap-1 rounded-button px-2 text-[12px] ${
              errorCount > 0 ? "text-danger" : "text-ink-2"
            } hover:bg-line-soft`}
          >
            <Terminal size={13} strokeWidth={1.75} />
            Console {errorCount > 0 ? `●${errorCount}` : ""}
          </button>
        </div>
      </div>

      {designOn ? (
        <div className="shrink-0 border-b border-brand/20 bg-brand-soft px-3 py-1.5 text-[11.5px] text-brand">
          点选预览中的任意元素直接修改 · Esc 退出
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 overflow-auto bg-[#F6F6F4] p-3">
        {!version ? (
          running ? (
            <Skeleton />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[12.5px] text-ink-3">
              <PlayCircle size={26} strokeWidth={1.5} />
              <p>还没有可预览的页面</p>
              <p>在左侧描述你的想法，生成后会出现在这里。</p>
            </div>
          )
        ) : (
          <div className="relative mx-auto h-full" style={{ width: device === "mobile" ? 390 : "100%" }}>
            <div
              ref={wrapperRef}
              className="relative h-full w-full overflow-hidden rounded-card border border-line bg-white shadow-card"
              style={device === "mobile" ? { height: 800 } : undefined}
            >
              <iframe
                ref={iframeRef}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
                title="应用预览"
                className="h-full w-full border-0"
              />
              <DesignOverlay iframeRef={iframeRef} wrapperRef={wrapperRef} />
              <DesignPanel
                projectId={projectId}
                accent={version.meta.accent}
                versionHtml={version.html}
                iframeRef={iframeRef}
                wrapperRef={wrapperRef}
              />
            </div>
            {running ? (
              <>
                <div className="absolute left-0 top-0 h-0.5 w-full overflow-hidden rounded">
                  <div className="atoms-breathe h-full w-1/2 bg-brand" />
                </div>
                <span className="absolute right-3 top-3 rounded-full border border-line bg-panel px-2 py-0.5 text-[11px] text-ink-2 shadow-card">
                  更新中…
                </span>
              </>
            ) : null}
          </div>
        )}
      </div>

      {consoleOpen ? <ConsoleDrawer projectId={projectId} onClose={() => setConsoleOpen(false)} /> : null}
      <div className="sr-only" aria-live="polite">
        {project.name} {version ? `v${version.n}` : ""} {errorCount > 0 ? `${errorCount} 个错误` : ""}
      </div>
    </div>
  );
}
