import { getElementContext } from "@atoms/design-patch";
import type { AtomsRect, DesignSelectStyles } from "@atoms/app-runtime/protocol";

export type Rect = AtomsRect;
export type ComputedStyles = DesignSelectStyles;

export interface DesignHover {
  fid: string;
  tag: string;
  label: string;
  rect: Rect;
}

export interface DesignSelection {
  fid: string;
  tag: string;
  label: string;
  rect: Rect;
  text: string;
  styles: ComputedStyles;
  hasChildElements: boolean;
  page?: string;
}

export interface L2Context {
  targetFid: string;
  instruction: string;
}

export interface L2State {
  status: "idle" | "loading" | "error";
  error?: string;
  instruction: string;
}

export interface DesignSession {
  on: boolean;
  hovered?: DesignHover;
  selected?: DesignSelection;
  panelTab: "text" | "style" | "ai";
  l2: L2State;
}

function clampBytes(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  const marker = "\n…（已截断）";
  let end = value.length;
  while (end > 0 && encoder.encode(value.slice(0, end) + marker).length > maxBytes) {
    end = Math.max(0, Math.floor(end * 0.85) - 1);
  }
  return value.slice(0, end) + marker;
}

const L2_PROMPT = `你正在修改一个已生成的单文件网页应用中的一部分。

目标元素 fid：{fid}
目标元素当前 HTML：
{outerHTML}

父元素 HTML（仅供理解上下文，不要修改）：
{parentOuterHTML}

相关 CSS 规则：
{cssRules}

目标元素子树内的 fid（必须保留，除非你有意删除）：
{childFids}

用户要求：{instruction}

请只输出一个 <atoms-patch> 块（协议见下），只修改 fid="{fid}" 及其子树；
保留其它所有元素的 data-fid 不变；不要重做整体风格。
若无法用 patch 表达（例如需要新增大区块），才输出完整的 \`\`\`html 代码块。

<atoms-patch> 协议：
[
  { "fid": "<目标 fid>", "html": "<新的 outerHTML>", "css": "<可选，追加的 CSS 规则>", "note": "<一句话说明>" },
  { "fid": "<新元素 fid>", "insert": { "after": "<锚点 fid>" }, "html": "<新元素 outerHTML>", "note": "..." }
]`;

export interface L2Request {
  prompt: string;
  targetFids: string[];
}

/**
 * L2 context assembly (07 §5.1): never includes the whole app, only the target
 * element, its parent, matching CSS and subtree fids (each capped).
 */
export function buildL2Request(html: string, ctx: L2Context): L2Request {
  const context = getElementContext(html, ctx.targetFid);
  const outerHTML = context ? clampBytes(context.outerHtml, 1536) : "";
  const parentOuterHTML = context && context.parentOuterHtml ? clampBytes(context.parentOuterHtml, 1024) : "（无父元素）";
  const cssRules = context && context.cssRules ? clampBytes(context.cssRules, 1024) : "（无）";
  const childFids = context && context.childFids.length > 0 ? clampBytes(context.childFids.join(", "), 512) : "（无）";
  const prompt = L2_PROMPT.replaceAll("{fid}", ctx.targetFid)
    .replaceAll("{outerHTML}", outerHTML || "（元素不存在）")
    .replaceAll("{parentOuterHTML}", parentOuterHTML)
    .replaceAll("{cssRules}", cssRules)
    .replaceAll("{childFids}", childFids)
    .replaceAll("{instruction}", ctx.instruction);
  return { prompt, targetFids: [ctx.targetFid] };
}

/** Convert iframe-local rect to host-canvas coordinates (06 §5.1). */
export function mapRect(
  iframeRect: { left: number; top: number },
  rect: Rect,
  scale = 1,
): Rect {
  const safeScale = scale > 0 ? scale : 1;
  return {
    x: iframeRect.left + rect.x / safeScale,
    y: iframeRect.top + rect.y / safeScale,
    w: rect.w / safeScale,
    h: rect.h / safeScale,
  };
}

export interface PanelPlacement {
  left: number;
  top: number;
}

/** Place the 288px panel right of the element, flipping left / clamping into the canvas. */
export function placePanel(
  anchor: Rect,
  canvas: { left: number; top: number; width: number; height: number },
  panel: { width: number; height: number } = { width: 288, height: 360 },
  gap = 12,
): PanelPlacement {
  const right = anchor.x + anchor.w + gap;
  const left = anchor.x - gap - panel.width;
  let x: number;
  if (right + panel.width <= canvas.left + canvas.width) x = right;
  else if (left >= canvas.left) x = left;
  else x = canvas.left + canvas.width - panel.width;
  const y = Math.min(
    Math.max(anchor.y, canvas.top + gap),
    canvas.top + canvas.height - panel.height - gap,
  );
  return { left: Math.max(canvas.left + gap, x), top: Math.max(canvas.top + gap, y) };
}
