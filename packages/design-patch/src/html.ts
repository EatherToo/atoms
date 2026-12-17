import { findAllElements, getAttr, isElement, parseDocument, significantParseErrors, textOf, utf8Bytes } from "./dom";
import type { Document, Element } from "./dom";
import type { HtmlValidation } from "./types";
import { DesignPatchError } from "./types";

export const MAX_HTML_BYTES = 48 * 1024;
export const MAX_HTML_LINES = 8000;

/** parse5 "no errors" with the doctype omission tolerated (browsers accept it). */
export function validateHtml(html: string): HtmlValidation {
  if (typeof html !== "string" || html.trim() === "") return { ok: false, reason: "HTML 为空" };
  if (!/<html[\s>]/i.test(html)) return { ok: false, reason: "缺少 <html> 根元素" };
  if (!/<\/html>\s*$/i.test(html)) return { ok: false, reason: "缺少 </html> 结束标签" };
  const { document, errors } = parseDocument(html);
  const fatal = significantParseErrors(errors);
  if (fatal.length > 0) {
    const first = fatal[0]!;
    return {
      ok: false,
      reason: `HTML 解析错误：${first.code}（第 ${first.startLine} 行第 ${first.startCol} 列）`,
    };
  }
  void document;
  if (utf8Bytes(html) > MAX_HTML_BYTES) return { ok: false, reason: "HTML 超过 48KB 上限" };
  if (html.split("\n").length > MAX_HTML_LINES) return { ok: false, reason: "HTML 超过 8000 行上限" };
  return { ok: true };
}

export function findHead(document: Document): Element | undefined {
  return findAllElements(document, (element) => element.tagName.toLowerCase() === "head")[0];
}

export function hasCompleteHead(document: Document): boolean {
  const head = findHead(document);
  return Boolean(head?.sourceCodeLocation?.startTag && head.sourceCodeLocation.endTag);
}

/**
 * Make sure the document has an explicit, well-formed <head> so source-location
 * injections are possible. Reports through DesignPatchError when there is no <html>.
 */
export function ensureHead(html: string): string {
  let current = html;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { document } = parseDocument(current);
    const head = findHead(document);
    const loc = head?.sourceCodeLocation;
    if (head && loc?.startTag && loc.endTag) return current;
    const htmlElement = findAllElements(document, (element) => element.tagName.toLowerCase() === "html")[0];
    if (!htmlElement?.sourceCodeLocation?.startTag) {
      throw new DesignPatchError("NO_HTML", "HTML 缺少 <html> 根元素");
    }
    if (head && loc?.startTag && !loc.endTag) {
      const body = findAllElements(document, (element) => element.tagName.toLowerCase() === "body")[0];
      const insertAt = body?.sourceCodeLocation?.startTag?.startOffset ?? loc.startTag.endOffset;
      current = `${current.slice(0, insertAt)}</head>${current.slice(insertAt)}`;
      continue;
    }
    const at = htmlElement.sourceCodeLocation.startTag.endOffset;
    current = `${current.slice(0, at)}<head></head>${current.slice(at)}`;
  }
  return current;
}

export interface HeadInjection {
  prepend?: string;
  append?: string;
}

/** Insert at the beginning/end of <head> using parse5 offsets; fail loudly without a head. */
export function injectIntoHead(html: string, injection: HeadInjection): string {
  const { document } = parseDocument(html);
  const head = findHead(document);
  const loc = head?.sourceCodeLocation;
  if (!head || !loc?.startTag || !loc.endTag) {
    throw new DesignPatchError("NO_HEAD", "HTML 缺少 <head>，无法注入");
  }
  let next = html;
  if (injection.append) {
    next = next.slice(0, loc.endTag.startOffset) + injection.append + next.slice(loc.endTag.startOffset);
  }
  if (injection.prepend) {
    next = next.slice(0, loc.startTag.endOffset) + injection.prepend + next.slice(loc.startTag.endOffset);
  }
  return next;
}

export function hasViewportMeta(document: Document): boolean {
  return findAllElements(document, (element) => {
    if (element.tagName.toLowerCase() !== "meta") return false;
    return (getAttr(element, "name") ?? "").toLowerCase() === "viewport";
  }).length > 0;
}

export function styleTexts(document: Document): string[] {
  return findAllElements(document, (element) => element.tagName.toLowerCase() === "style")
    .map((element) => textOf(element))
    .filter((value) => value.trim() !== "");
}

export function isReservedElementName(element: Element): boolean {
  return isElement(element) && (element.tagName.toLowerCase() === "script" || element.tagName.toLowerCase() === "style");
}
