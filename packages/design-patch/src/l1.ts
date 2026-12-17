import {
  escapeText,
  findAllElements,
  getAttr,
  isTextNode,
  parseDocument,
  significantParseErrors,
  textOf,
  utf8Bytes,
} from "./dom";
import type { Document, Element, Node, TextNode } from "./dom";
import { buildElementMap, scanFids } from "./element-map";
import { injectIntoHead } from "./html";
import {
  STYLE_PROPS,
  TOKEN_NAMES,
  upsertDesignStyle,
  upsertDesignToken,
  validateStyleValue,
  validateTokenValue,
} from "./css-utils";
import type { HtmlValidation, L1Op, StyleProp, TokenName } from "./types";

const MAX_L1_GROWTH = 4 * 1024;

export function findElementByFid(document: Document, fid: string): Element | undefined {
  return findAllElements(document, (element) => getAttr(element, "data-fid") === fid)[0];
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(html: string, edits: Edit[]): string {
  const sorted = [...edits].sort((left, right) => right.start - left.start || right.end - left.end);
  let out = html;
  for (const edit of sorted) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

function isTextOp(op: L1Op): op is Extract<L1Op, { kind: "text" }> {
  return op.kind === "text";
}

function validateResult(before: string, after: string, beforeFids: Set<string>): HtmlValidation {
  const beforeErrors = significantParseErrors(parseDocument(before).errors).length;
  const afterErrors = significantParseErrors(parseDocument(after).errors).length;
  if (afterErrors > beforeErrors) return { ok: false, reason: "HTML 解析出现新错误" };
  const afterFids = scanFids(after);
  if (afterFids.size !== beforeFids.size || [...beforeFids].some((fid) => !afterFids.has(fid))) {
    return { ok: false, reason: "L1 修改不允许增删 data-fid" };
  }
  if (utf8Bytes(after) - utf8Bytes(before) > MAX_L1_GROWTH) {
    return { ok: false, reason: "L1 修改体积增长超过 4KB" };
  }
  return { ok: true };
}

function applyText(html: string, fid: string, text: string): { ok: true; html: string } | { ok: false; reason: string } {
  const { document } = parseDocument(html);
  const map = buildElementMap(html);
  const info = map.get(fid);
  if (!info) return { ok: false, reason: `找不到元素：${fid}` };
  if (info.hasElementChildren) return { ok: false, reason: "该元素包含子元素" };
  const element = findElementByFid(document, fid);
  if (!element?.sourceCodeLocation?.startTag) return { ok: false, reason: `找不到元素：${fid}` };

  const textNodes = element.childNodes.filter(isTextNode);
  const escaped = escapeText(text);
  const edits: Edit[] = [];

  if (textNodes.length === 0) {
    edits.push({ start: element.sourceCodeLocation.startTag.endOffset, end: element.sourceCodeLocation.startTag.endOffset, text: escaped });
  } else {
    const primary = textNodes.find((node) => node.value.trim() !== "") ?? textNodes[0]!;
    const loc = primary.sourceCodeLocation;
    if (loc) {
      const leading = /^\s*/.exec(primary.value)?.[0] ?? "";
      const trailing = /\s*$/.exec(primary.value)?.[0] ?? "";
      const value = primary.value.trim() === "" ? escaped : leading + escaped + (primary.value.trim() === "" ? "" : trailing);
      edits.push({ start: loc.startOffset, end: loc.endOffset, text: value });
    }
    for (const node of textNodes) {
      if (node === primary) continue;
      if (node.value.trim() === "") continue;
      const nodeLoc = node.sourceCodeLocation;
      if (nodeLoc) edits.push({ start: nodeLoc.startOffset, end: nodeLoc.endOffset, text: "" });
    }
  }

  const next = applyEdits(html, edits);
  const validated = validateResult(html, next, scanFids(html));
  return validated.ok ? { ok: true, html: next } : validated;
}

function findDesignStyle(document: Document): Element | undefined {
  return findAllElements(document, (element) => {
    return element.tagName.toLowerCase() === "style" && getAttr(element, "id") === "atoms-design";
  })[0];
}

function writeDesignCss(html: string, css: string): { ok: true; html: string } | { ok: false; reason: string } {
  const { document } = parseDocument(html);
  const style = findDesignStyle(document);
  const loc = style?.sourceCodeLocation;
  if (style && loc?.startTag && loc.endTag) {
    return {
      ok: true,
      html: html.slice(0, loc.startTag.endOffset) + css + html.slice(loc.endTag.startOffset),
    };
  }
  try {
    return {
      ok: true,
      html: injectIntoHead(html, { append: `<style id="atoms-design">${css}</style>` }),
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "HTML 缺少 <head>" };
  }
}

function currentDesignCss(html: string): string {
  const { document } = parseDocument(html);
  const style = findDesignStyle(document);
  return style ? textOf(style) : "";
}

function applyStyle(
  html: string,
  fid: string,
  prop: StyleProp,
  value: string,
): { ok: true; html: string } | { ok: false; reason: string } {
  if (!STYLE_PROPS.includes(prop)) return { ok: false, reason: `不支持的样式属性：${String(prop)}` };
  if (!validateStyleValue(prop, value)) return { ok: false, reason: "样式值格式不合法" };
  const map = buildElementMap(html);
  if (!map.has(fid)) return { ok: false, reason: `找不到元素：${fid}` };
  const css = upsertDesignStyle(currentDesignCss(html), fid, prop, value);
  return writeDesignCss(html, css);
}

function applyToken(html: string, name: TokenName, value: string): { ok: true; html: string } | { ok: false; reason: string } {
  if (!TOKEN_NAMES.includes(name)) return { ok: false, reason: "不允许的 token 名称" };
  if (!validateTokenValue(name, value)) return { ok: false, reason: "token 值格式不合法" };
  const css = upsertDesignToken(currentDesignCss(html), name, value);
  return writeDesignCss(html, css);
}

/**
 * L1 deterministic patch (no model, no tokens). Returns `{ok:false, reason}` for
 * any rejected change — callers must not commit the result.
 */
export function applyL1Patch(
  html: string,
  op: L1Op,
): { ok: true; html: string } | { ok: false; reason: string } {
  const beforeFids = scanFids(html);
  let result: { ok: true; html: string } | { ok: false; reason: string };
  if (isTextOp(op)) result = applyText(html, op.fid, op.text);
  else if (op.kind === "style") result = applyStyle(html, op.fid, op.prop, op.value);
  else if (op.kind === "token") result = applyToken(html, op.name, op.value);
  else return { ok: false, reason: "未知的 L1 操作" };
  if (!result.ok) return result;
  const validated = validateResult(html, result.html, beforeFids);
  return validated.ok ? result : validated;
}

export function l1OpLabel(op: L1Op): string {
  if (op.kind === "text") return "文案";
  if (op.kind === "style") return op.prop;
  return op.name;
}

export type { TextNode };
