import {
  collapseWhitespace,
  findAllElements,
  getAttr,
  isElement,
  parseDocument,
  textOf,
  utf8Bytes,
  walkElements,
} from "./dom";
import type { Document, Element } from "./dom";
import { scanFids } from "./element-map";
import { ensureHead, hasViewportMeta, injectIntoHead, styleTexts, validateHtml } from "./html";
import { ROOT_TOKEN_DEFAULTS, collectRootVars, normalizeAccent } from "./css-utils";
import { parsePatches } from "./patches";
import type { CollectionSpec, ScanWarning, VersionMeta } from "./types";
import { DesignPatchError } from "./types";

export const VIEWPORT_META = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const COLLECTION_RE = /^[a-z][a-z0-9_]{0,31}$/;
const RESERVED_FIELDS = new Set(["id", "createdAt", "updatedAt"]);
const MAX_COLLECTIONS = 8;

const FID_TAGS = new Set([
  "button",
  "input",
  "select",
  "textarea",
  "h1",
  "h2",
  "h3",
  "p",
  "li",
  "img",
  "label",
  "section",
  "article",
  "form",
  "table",
]);

function findScriptById(document: Document, id: string): Element[] {
  return findAllElements(document, (element) => {
    return element.tagName.toLowerCase() === "script" && getAttr(element, "id") === id;
  });
}

export function extractHtml(text: string): string | null {
  if (typeof text !== "string") return null;
  const blocks = [...text.matchAll(/```(?:html|HTML)?\s*\r?\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
  const candidates = blocks.filter((block) => /<html[\s>]|<!doctype html/i.test(block));
  if (candidates.length === 0) return null;
  let longest = candidates[0]!;
  for (const candidate of candidates) if (candidate.length > longest.length) longest = candidate;
  return longest.trim();
}

export function classify(text: string): "patch" | "html" | "none" {
  if (parsePatches(text) !== null) return "patch";
  if (extractHtml(text) !== null) return "html";
  return "none";
}

export interface StaticScanResult {
  warnings: ScanWarning[];
}

export function staticScan(html: string): StaticScanResult {
  const warnings: ScanWarning[] = [];
  if (/<script\b[^>]*\bsrc\s*=/i.test(html) || /<link\b[^>]*\bhref\s*=/i.test(html)) {
    warnings.push({ code: "EXTERNAL_RESOURCE", message: "检测到外部资源引用（script src / link href）" });
  } else if (/<img\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) || /@import\b/i.test(html) || /url\(\s*["']?\s*(?:https?:)?\/\//i.test(html)) {
    warnings.push({ code: "EXTERNAL_RESOURCE", message: "检测到外链资源（img src / @import / url()）" });
  }
  const network = [
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bEventSource\b/,
    /\bnavigator\.sendBeacon\b/,
  ].find((pattern) => pattern.test(html));
  if (network) warnings.push({ code: "NETWORK_CALL", message: "检测到网络调用（fetch / XHR / WebSocket / EventSource）" });
  const storage = [/\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /\bdocument\.cookie\b/].find((pattern) =>
    pattern.test(html),
  );
  if (storage) warnings.push({ code: "STORAGE_API", message: "检测到浏览器存储 / cookie API（localStorage / sessionStorage / indexedDB / document.cookie）" });
  const dialog = [/\balert\s*\(/, /\bconfirm\s*\(/, /\bprompt\s*\(/].find((pattern) => pattern.test(html));
  if (dialog) warnings.push({ code: "DIALOG_API", message: "检测到阻塞式弹窗（alert / confirm / prompt）" });
  return { warnings };
}

function normalize_Collections(
  rawCollections: unknown,
  notes: string[],
): Map<string, CollectionSpec> {
  const result = new Map<string, CollectionSpec>();
  if (rawCollections === undefined || rawCollections === null) return result;
  const entries: [string, unknown][] = [];
  if (Array.isArray(rawCollections)) {
    for (const item of rawCollections) {
      if (typeof item === "object" && item !== null && typeof (item as { name?: unknown }).name === "string") {
        entries.push([(item as { name: string }).name, item]);
      }
    }
  } else if (typeof rawCollections === "object") {
    for (const [name, value] of Object.entries(rawCollections as Record<string, unknown>)) entries.push([name, value]);
  }
  for (const [name, rawSpec] of entries) {
    if (!COLLECTION_RE.test(name)) {
      notes.push(`集合名非法，已忽略：${name}`);
      continue;
    }
    const spec = (typeof rawSpec === "object" && rawSpec !== null ? rawSpec : {}) as Record<string, unknown>;
    const unique: string[][] = [];
    const seen = new Set<string>();
    if (Array.isArray(spec.unique)) {
      for (const combo of spec.unique) {
        if (!Array.isArray(combo) || combo.length === 0 || combo.length > 4) {
          notes.push(`集合 ${name} 的 unique 组合非法，已剔除`);
          continue;
        }
        if (!combo.every((field) => typeof field === "string" && FIELD_NAME_RE.test(field) && !RESERVED_FIELDS.has(field))) {
          notes.push(`集合 ${name} 的 unique 含非法字段名，已剔除`);
          continue;
        }
        if (unique.length >= 4) {
          notes.push(`集合 ${name} 的 unique 组合超过 4 个，已截断`);
          continue;
        }
        const key = combo.join("\u001f");
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(combo);
      }
    } else if (spec.unique !== undefined) {
      notes.push(`集合 ${name} 的 unique 非数组，已忽略`);
    }
    let maxRows = 500;
    if (typeof spec.maxRows === "number" && Number.isInteger(spec.maxRows) && spec.maxRows >= 1 && spec.maxRows <= 500) {
      maxRows = spec.maxRows;
    } else if (spec.maxRows !== undefined) {
      notes.push(`集合 ${name} 的 maxRows 非法，已使用默认 500`);
    }
    if (result.has(name)) continue;
    result.set(name, { name, unique, maxRows });
  }
  return result;
}

export function readManifestCollections(html: string): CollectionSpec[] {
  const { document } = parseDocument(html);
  const script = findScriptById(document, "atoms-backend")[0];
  if (!script) return [];
  try {
    const parsed = JSON.parse(textOf(script)) as { collections?: unknown };
    const notes: string[] = [];
    return [...normalize_Collections(parsed?.collections, notes).values()];
  } catch {
    return [];
  }
}

export interface NormalizeManifestResult {
  html: string;
  collections: CollectionSpec[];
  notes: string[];
}

export function normalizeManifest(html: string): NormalizeManifestResult {
  const notes: string[] = [];
  const source = ensureHead(html);
  const { document } = parseDocument(source);
  const scripts = findScriptById(document, "atoms-backend");
  let declared: unknown;
  if (scripts.length > 0) {
    try {
      const parsed = JSON.parse(textOf(scripts[0]!)) as { collections?: unknown };
      declared = parsed?.collections;
    } catch {
      notes.push("atoms-backend manifest 非法，已重建");
      declared = undefined;
    }
  }
  const merged = normalize_Collections(declared, notes);
  for (const match of html.matchAll(/atoms\.db\.collection\(\s*['"]([a-z][a-z0-9_]{0,31})['"]\s*\)/g)) {
    const name = match[1]!;
    if (!merged.has(name)) merged.set(name, { name, unique: [], maxRows: 500 });
  }
  let collections = [...merged.values()];
  if (collections.length > MAX_COLLECTIONS) {
    notes.push(`集合数超过 8 个，已截断`);
    collections = collections.slice(0, MAX_COLLECTIONS);
  }

  if (collections.length === 0) {
    if (scripts.length === 0) return { html: source, collections, notes };
    let next = source;
    const ranges = scripts
      .map((script) => script.sourceCodeLocation)
      .filter((loc): loc is NonNullable<typeof loc> => Boolean(loc))
      .sort((left, right) => right.startOffset - left.startOffset);
    for (const range of ranges) next = next.slice(0, range.startOffset) + next.slice(range.endOffset);
    return { html: next, collections, notes };
  }

  const manifest = {
    collections: Object.fromEntries(
      collections.map((collection) => [
        collection.name,
        { unique: collection.unique, maxRows: collection.maxRows },
      ]),
    ),
  };
  const json = JSON.stringify(manifest);
  if (scripts.length === 1 && textOf(scripts[0]!).trim() === json) {
    return { html: source, collections, notes };
  }
  let next = source;
  const ranges = scripts
    .map((script) => script.sourceCodeLocation)
    .filter((loc): loc is NonNullable<typeof loc> => Boolean(loc))
    .sort((left, right) => right.startOffset - left.startOffset);
  for (const range of ranges) next = next.slice(0, range.startOffset) + next.slice(range.endOffset);
  const script = `<script type="application/json" id="atoms-backend">${json}</script>`;
  return { html: injectIntoHead(next, { append: script }), collections, notes };
}

function addViewport(html: string): string {
  const { document } = parseDocument(html);
  if (hasViewportMeta(document)) return html;
  return injectIntoHead(html, { append: VIEWPORT_META });
}

function addMissingTokens(html: string): string {
  const defined = collectRootVars(html);
  const missing = ROOT_TOKEN_DEFAULTS.filter(([name]) => !defined.has(name));
  if (missing.length === 0) return html;
  const css = `:root{${missing.map(([name, value]) => `${name}:${value}`).join(";")}}`;
  const { document } = parseDocument(html);
  const style = findAllElements(document, (element) => {
    return element.tagName.toLowerCase() === "style" && getAttr(element, "id") === "atoms-tokens";
  })[0];
  const loc = style?.sourceCodeLocation;
  if (style && loc?.startTag && loc.endTag) {
    const existing = textOf(style);
    const content = existing.trim() === "" ? css : `${existing}\n${css}`;
    return html.slice(0, loc.startTag.endOffset) + content + html.slice(loc.endTag.startOffset);
  }
  return injectIntoHead(html, { prepend: `<style id="atoms-tokens">${css}</style>` });
}

function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function needsFid(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (FID_TAGS.has(tag)) return true;
  if (tag === "a") return getAttr(element, "href") !== undefined;
  if ((getAttr(element, "role") ?? "").toLowerCase() === "button") return true;
  if (getAttr(element, "onclick") !== undefined) return true;
  return false;
}

function fillFids(html: string): string {
  const { document } = parseDocument(html);
  const elementPaths = new WeakMap<Element, string>();
  const assignPaths = (element: Element, path: string): void => {
    elementPaths.set(element, path);
    let index = 0;
    for (const child of element.childNodes) {
      if (!isElement(child)) continue;
      assignPaths(child, path === "" ? String(index) : `${path}.${index}`);
      index += 1;
    }
  };
  const htmlElement = findAllElements(document, (element) => element.tagName.toLowerCase() === "html")[0];
  if (htmlElement) assignPaths(htmlElement, "");

  const used = scanFids(html);
  const edits: { at: number; text: string }[] = [];
  walkElements(document, (element) => {
    if (getAttr(element, "data-fid") !== undefined) return;
    if (!needsFid(element)) return;
    const startTagEnd = element.sourceCodeLocation?.startTag?.endOffset;
    if (startTagEnd === undefined) return;
    const tag = element.tagName.toLowerCase();
    const path = elementPaths.get(element) ?? "";
    const text = collapseWhitespace(textOf(element)).slice(0, 16);
    const hash = fnv1a(`${tag}${path}${text}`).toString(16).padStart(8, "0").slice(0, 4);
    let fid = `el-${hash}`;
    let suffix = 2;
    while (used.has(fid)) {
      fid = `el-${hash}-${suffix}`;
      suffix += 1;
    }
    used.add(fid);
    let at = startTagEnd - 1;
    if (html.slice(at - 1, at + 1) === "/>") at -= 1;
    edits.push({ at, text: ` data-fid="${fid}"` });
  });
  let next = html;
  for (const edit of edits.sort((left, right) => right.at - left.at)) {
    next = next.slice(0, edit.at) + edit.text + next.slice(edit.at);
  }
  return next;
}

export function postProcess(html: string): { html: string; notes: string[] } {
  let next = ensureHead(html);
  next = addViewport(next);
  next = addMissingTokens(next);
  next = fillFids(next);
  const manifest = normalizeManifest(next);
  next = manifest.html;
  return { html: next, notes: manifest.notes };
}

export interface ExtractMetaOptions {
  path?: "generate" | "patch";
  patchNotes?: string[];
  notes?: string[];
  generatedAt?: string;
}

export function extractMeta(
  html: string,
  pathOrOptions: "generate" | "patch" | ExtractMetaOptions = "generate",
): VersionMeta {
  const options: ExtractMetaOptions = typeof pathOrOptions === "string" ? { path: pathOrOptions } : pathOrOptions;
  const { document } = parseDocument(html);
  let title = "";
  const titleElement = findAllElements(document, (element) => element.tagName.toLowerCase() === "title")[0];
  if (titleElement) title = collapseWhitespace(textOf(titleElement));
  if (!title) {
    const heading = findAllElements(document, (element) => element.tagName.toLowerCase() === "h1")[0];
    if (heading) title = collapseWhitespace(textOf(heading));
  }
  if (!title) title = "未命名应用";
  const pages = findAllElements(document, (element) => getAttr(element, "data-page") !== undefined).map(
    (element, index) => {
      const attr = getAttr(element, "data-page") ?? "";
      const name = attr.trim() !== "" ? attr.trim() : collapseWhitespace(textOf(element));
      return { name, index };
    },
  );
  const accent = normalizeAccent(collectRootVars(html).get("--primary"));
  const meta: VersionMeta = {
    title,
    pages,
    accent,
    bytes: utf8Bytes(html),
    lines: html.split("\n").length,
    fidCount: scanFids(html).size,
    collections: readManifestCollections(html),
    warnings: staticScan(html).warnings,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    path: options.path ?? "generate",
  };
  if (options.patchNotes !== undefined) meta.patchNotes = options.patchNotes;
  if (options.notes !== undefined && options.notes.length > 0) meta.notes = options.notes;
  return meta;
}

export function assertValidHtml(html: string): void {
  const result = validateHtml(html);
  if (!result.ok) throw new DesignPatchError("INVALID_HTML", result.reason);
}

export function styleCount(html: string): number {
  const { document } = parseDocument(html);
  return styleTexts(document).length;
}
