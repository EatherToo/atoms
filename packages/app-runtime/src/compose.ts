import { parse } from "parse5";
import { MAX_HTML_BYTES } from "./engine/limits.js";
import { CSP_EXPORT, CSP_PREVIEW, CSP_PUBLISH } from "./protocol.js";
import {
  LOCAL_SHIM_SOURCE,
  PREVIEW_BRIDGE_SOURCE,
  REMOTE_SHIM_SOURCE,
} from "./shim-text.generated.js";

export type HtmlErrorCode = "INVALID_HTML" | "HTML_TOO_LARGE";

export class AtomsHtmlError extends Error {
  readonly code: HtmlErrorCode;

  constructor(code: HtmlErrorCode, message: string) {
    super(message);
    this.name = "AtomsHtmlError";
    this.code = code;
  }
}

interface SourceLocationLike {
  startTag?: { endOffset: number } | null;
  endTag?: { startOffset: number } | null;
}

interface ParseNodeLike {
  tagName?: string;
  childNodes?: ParseNodeLike[];
  sourceCodeLocation?: SourceLocationLike | null;
}

function findHead(node: ParseNodeLike): ParseNodeLike | null {
  if (node.tagName === "head") return node;
  if (!node.childNodes) return null;
  for (const child of node.childNodes) {
    const found = findHead(child);
    if (found) return found;
  }
  return null;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeScriptSource(source: string): string {
  return source.replace(/<\/script/gi, "<\\/script");
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function injectIntoHead(
  html: string,
  options: { prepend?: string; append?: string } = {},
): string {
  if (typeof html !== "string") {
    throw new AtomsHtmlError("INVALID_HTML", "HTML 必须是字符串");
  }
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as ParseNodeLike;
  const head = findHead(document);
  const location = head?.sourceCodeLocation;
  const start = location?.startTag?.endOffset;
  const end = location?.endTag?.startOffset;
  if (!head || typeof start !== "number" || typeof end !== "number" || end < start) {
    throw new AtomsHtmlError("INVALID_HTML", "HTML 缺少完整的 <head>");
  }
  const before = html.slice(0, start);
  const middle = html.slice(start, end);
  const after = html.slice(end);
  return `${before}${options.prepend ?? ""}${middle}${options.append ?? ""}${after}`;
}

function cspMeta(csp: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">`;
}

export function composePreviewHtml(appHtml: string): string {
  const append = `<script id="atoms-bridge">${escapeScriptSource(PREVIEW_BRIDGE_SOURCE)}</script>`;
  return injectIntoHead(appHtml, { prepend: cspMeta(CSP_PREVIEW), append });
}

export function composePublishHtml(appHtml: string, slug: string): string {
  const meta = `<meta name="atoms-slug" content="${escapeAttribute(slug)}">`;
  const script = `<script id="atoms-runtime">${escapeScriptSource(REMOTE_SHIM_SOURCE)}</script>`;
  const result = injectIntoHead(appHtml, {
    prepend: cspMeta(CSP_PUBLISH),
    append: `${meta}${script}`,
  });
  if (utf8ByteLength(result) > MAX_HTML_BYTES) {
    throw new AtomsHtmlError("HTML_TOO_LARGE", `发布 HTML 超过 ${MAX_HTML_BYTES} 字节`);
  }
  return result;
}

export function composeExportHtml(appHtml: string, namespace: string): string {
  const literal = JSON.stringify(namespace)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  const source = LOCAL_SHIM_SOURCE.replace(/["']__ATOMS_NAMESPACE__["']/g, literal);
  const script = `<script id="atoms-runtime">${escapeScriptSource(source)}</script>`;
  return injectIntoHead(appHtml, { prepend: cspMeta(CSP_EXPORT), append: script });
}
