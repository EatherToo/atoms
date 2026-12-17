import { useEffect, useMemo, useState, type RefObject } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Minus, Plus, X } from "lucide-react";
import { buildL2Request, placePanel } from "../../bridge/designBridge";
import { useUiStore } from "../../store/uiStore";
import { getDraftVersion } from "../../store/versionStore";
import { startProjectRun } from "../workspace/run-controller";
import { getL1Committer } from "./l1-committer";
import { useDesignStore } from "./use-design-session";
import type { L1Op, StyleProp } from "@atoms/design-patch";

const RADII = [0, 8, 12, 24, 999];
const AI_CHIPS = ["改成下拉选择", "更醒目一点", "加一行说明"];

function toHex(css: string, fallback = "#000000"): string {
  const value = css.trim();
  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1]!;
    return digits.length === 3
      ? `#${digits
          .split("")
          .map((part) => part + part)
          .join("")}`
      : value;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(value);
  if (rgb) {
    return `#${[rgb[1], rgb[2], rgb[3]]
      .map((part) => Math.max(0, Math.min(255, Math.round(Number(part)))).toString(16).padStart(2, "0"))
      .join("")}`;
  }
  return fallback;
}

function px(value: string | number | undefined): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

export function DesignPanel({
  projectId,
  accent,
  versionHtml,
  iframeRef,
  wrapperRef,
}: {
  projectId: string;
  accent: string;
  versionHtml: string;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  wrapperRef: RefObject<HTMLDivElement | null>;
}) {
  const selected = useDesignStore((state) => state.selected);
  const panelTab = useDesignStore((state) => state.panelTab);
  const l2 = useDesignStore((state) => state.l2);
  const buildState = useUiStore((state) => state.buildState);
  const [, setTick] = useState(0);
  const [text, setText] = useState("");
  const [fontSize, setFontSize] = useState(16);
  const [weight, setWeight] = useState(400);
  const [align, setAlign] = useState("left");
  const [spacing, setSpacing] = useState(12);
  const [color, setColor] = useState("#000000");
  const [bg, setBg] = useState("#ffffff");
  const [radius, setRadius] = useState(0);
  const [instruction, setInstruction] = useState("");

  useEffect(() => {
    if (!selected) return;
    setText(selected.text);
    setColor(toHex(selected.styles.color));
    setBg(toHex(selected.styles.bg, "#ffffff"));
    setFontSize(px(selected.styles.fontSize) || 16);
    setWeight(Number(selected.styles.fontWeight) >= 600 ? 700 : 400);
    setAlign(selected.styles.textAlign || "left");
    setSpacing(px(selected.styles.paddingX));
    setRadius(px(selected.styles.radius));
    setInstruction(useDesignStore.getState().l2.instruction);
  }, [selected?.fid, selected]);

  useEffect(() => {
    const update = () => setTick((value) => value + 1);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const placement = useMemo(() => {
    if (!selected) return null;
    const iframe = iframeRef.current;
    const wrapper = wrapperRef.current;
    if (!iframe || !wrapper) return null;
    const ir = iframe.getBoundingClientRect();
    const wr = wrapper.getBoundingClientRect();
    const anchor = { x: ir.left - wr.left + selected.rect.x, y: ir.top - wr.top + selected.rect.y, w: selected.rect.w, h: selected.rect.h };
    return placePanel(anchor, { left: 0, top: 0, width: wr.width, height: wr.height }, { width: 288, height: 480 }, 12);
  }, [selected, iframeRef, wrapperRef]);

  if (!selected || !placement) return null;

  const apply = (op: L1Op) => {
    void getL1Committer(projectId).apply(op);
  };
  const applyStyle = (prop: StyleProp, value: string) => apply({ kind: "style", fid: selected.fid, prop, value });

  const submitL2 = async () => {
    const trimmed = instruction.trim();
    if (!trimmed || buildState === "running") return;
    await getL1Committer(projectId).flush();
    const latest = await getDraftVersion(projectId);
    const html = useDesignStore.getState().overrideHtml ?? latest?.html ?? versionHtml;
    const { prompt, targetFids } = buildL2Request(html, { targetFid: selected.fid, instruction: trimmed });
    useDesignStore.getState().setL2({ status: "loading", error: undefined, instruction: trimmed });
    const result = await startProjectRun({
      projectId,
      text: prompt,
      mode: "l2",
      targetFids,
      label: `AI 编辑 · ${selected.tag}`,
    });
    if (result.ok) {
      useDesignStore.getState().setL2({ status: "idle", error: undefined });
      useUiStore.getState().pushToast({ message: `已更新 · v${result.versionN ?? ""}` });
    } else if (!result.aborted) {
      useDesignStore.getState().setL2({ status: "error", error: result.error?.message ?? "修改失败" });
    } else {
      useDesignStore.getState().setL2({ status: "idle" });
    }
  };

  return (
    <div
      data-testid="design-panel"
      role="dialog"
      aria-label="元素编辑面板"
      className="absolute z-20 w-[288px] overflow-y-auto rounded-card border border-line bg-panel shadow-dialog"
      style={{ left: placement.left, top: placement.top, maxHeight: "calc(100% - 24px)" }}
    >
      <div className="flex items-center gap-2 border-b border-line-soft px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
          {selected.tag} · {selected.label.slice(0, 22)}
        </span>
        <span className="rounded bg-line-soft px-1.5 py-0.5 font-mono text-[10px] text-ink-3">fid:{selected.fid}</span>
        <button
          type="button"
          aria-label="关闭面板"
          onClick={() => useDesignStore.getState().clearSelection()}
          className="grid h-5 w-5 place-items-center rounded text-ink-3 hover:bg-line-soft"
        >
          <X size={12} strokeWidth={1.75} />
        </button>
      </div>
      <div className="flex gap-1 border-b border-line-soft px-2 py-1.5" role="tablist">
        {(
          [
            ["text", "文案"],
            ["style", "样式"],
            ["ai", "✧ AI 修改"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={panelTab === key}
            onClick={() => useDesignStore.getState().setPanelTab(key)}
            className={`rounded-button px-2 py-1 text-[11.5px] ${
              panelTab === key ? "bg-brand-soft text-brand" : "text-ink-2 hover:bg-line-soft"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {panelTab === "text" ? (
        <div className="p-3">
          <label className="mb-1 block text-[11.5px] text-ink-3" htmlFor="design-text-input">
            文案
          </label>
          <textarea
            id="design-text-input"
            value={text}
            disabled={selected.hasChildElements}
            onChange={(event) => {
              const value = event.target.value;
              setText(value);
              apply({ kind: "text", fid: selected.fid, text: value });
            }}
            rows={3}
            className="w-full resize-none rounded-input border border-line px-2 py-1.5 text-[12.5px] outline-none focus:border-brand/60 disabled:bg-line-soft disabled:text-ink-3"
          />
          {selected.hasChildElements ? (
            <p className="mt-1 text-[11px] text-ink-3">该元素包含子元素，请用 AI 修改</p>
          ) : null}
        </div>
      ) : null}

      {panelTab === "style" ? (
        <div className="space-y-3 p-3 text-[11.5px]">
          <label className="flex items-center gap-2">
            <span className="w-16 text-ink-2">主题主色</span>
            <input
              type="color"
              aria-label="主题主色"
              value={toHex(accent, "#6C5CE7")}
              onChange={(event) => apply({ kind: "token", name: "--primary", value: event.target.value })}
              className="h-7 w-12 rounded border border-line"
            />
            <span className="text-ink-3">应用到全站</span>
          </label>
          <label className="flex items-center gap-2">
            <span className="w-16 text-ink-2">文字色</span>
            <input
              type="color"
              aria-label="文字色"
              value={color}
              onChange={(event) => {
                setColor(event.target.value);
                applyStyle("color", event.target.value);
              }}
              className="h-7 w-12 rounded border border-line"
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="w-16 text-ink-2">背景色</span>
            <input
              type="color"
              aria-label="背景色"
              value={bg}
              onChange={(event) => {
                setBg(event.target.value);
                applyStyle("background-color", event.target.value);
              }}
              className="h-7 w-12 rounded border border-line"
            />
          </label>
          <div className="flex items-center gap-1.5">
            <span className="w-16 text-ink-2">圆角</span>
            {RADII.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setRadius(value);
                  applyStyle("border-radius", `${value}px`);
                }}
                className={`rounded border px-1.5 py-0.5 ${
                  radius === value ? "border-brand bg-brand-soft text-brand" : "border-line text-ink-2"
                }`}
              >
                {value === 999 ? "●" : value}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-16 text-ink-2">字号</span>
            <button
              type="button"
              aria-label="减小字号"
              onClick={() => {
                const next = Math.max(8, fontSize - 2);
                setFontSize(next);
                applyStyle("font-size", `${next}px`);
              }}
              className="grid h-6 w-6 place-items-center rounded border border-line"
            >
              <Minus size={12} strokeWidth={1.75} />
            </button>
            <span className="w-8 text-center">{fontSize}</span>
            <button
              type="button"
              aria-label="增大字号"
              onClick={() => {
                const next = Math.min(96, fontSize + 2);
                setFontSize(next);
                applyStyle("font-size", `${next}px`);
              }}
              className="grid h-6 w-6 place-items-center rounded border border-line"
            >
              <Plus size={12} strokeWidth={1.75} />
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-16 text-ink-2">粗细</span>
            <button
              type="button"
              aria-label="切换粗细"
              onClick={() => {
                const next = weight >= 600 ? 400 : 600;
                setWeight(next);
                applyStyle("font-weight", String(next));
              }}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 ${
                weight >= 600 ? "border-brand bg-brand-soft text-brand" : "border-line text-ink-2"
              }`}
            >
              <Bold size={12} strokeWidth={2} /> {weight}
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-16 text-ink-2">对齐</span>
            {(
              [
                ["left", AlignLeft],
                ["center", AlignCenter],
                ["right", AlignRight],
              ] as const
            ).map(([value, Icon]) => (
              <button
                key={value}
                type="button"
                aria-label={`对齐 ${value}`}
                onClick={() => {
                  setAlign(value);
                  applyStyle("text-align", value);
                }}
                className={`grid h-6 w-6 place-items-center rounded border ${
                  align === value ? "border-brand bg-brand-soft text-brand" : "border-line text-ink-2"
                }`}
              >
                <Icon size={12} strokeWidth={1.75} />
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-16 text-ink-2">间距</span>
            <button
              type="button"
              aria-label="减小间距"
              onClick={() => {
                const next = Math.max(0, spacing - 4);
                setSpacing(next);
                applyStyle("padding", `${next}px`);
              }}
              className="grid h-6 w-6 place-items-center rounded border border-line"
            >
              <Minus size={12} strokeWidth={1.75} />
            </button>
            <span className="w-8 text-center">{spacing}</span>
            <button
              type="button"
              aria-label="增大间距"
              onClick={() => {
                const next = Math.min(128, spacing + 4);
                setSpacing(next);
                applyStyle("padding", `${next}px`);
              }}
              className="grid h-6 w-6 place-items-center rounded border border-line"
            >
              <Plus size={12} strokeWidth={1.75} />
            </button>
          </div>
        </div>
      ) : null}

      {panelTab === "ai" ? (
        <div className="p-3">
          <textarea
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="想让它怎么变？例如：改成下拉选择"
            aria-label="AI 修改要求"
            rows={3}
            className="w-full resize-none rounded-input border border-line px-2 py-1.5 text-[12.5px] outline-none focus:border-brand/60"
          />
          <div className="mt-1.5 flex flex-wrap gap-1">
            {AI_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => setInstruction(chip)}
                className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-2 hover:border-brand/40 hover:text-brand"
              >
                {chip}
              </button>
            ))}
          </div>
          {l2.status === "error" ? (
            <div className="mt-2 rounded-button border border-danger/40 bg-danger/5 px-2 py-1.5 text-[11.5px] text-danger">
              {l2.error ?? "修改失败"}
              <button type="button" className="ml-2 underline" onClick={() => void submitL2()}>
                重试
              </button>
            </div>
          ) : null}
          <button
            type="button"
            disabled={l2.status === "loading" || buildState === "running" || !instruction.trim()}
            onClick={() => void submitL2()}
            className="mt-2 w-full rounded-button bg-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
          >
            {l2.status === "loading" ? "修改中…" : "让 Agent 修改"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
