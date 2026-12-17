import {
  findAllElements,
  getAttr,
  isElement,
  parseDocument,
  parseHtmlFragment,
  utf8Bytes,
  walkElements,
} from "./dom";
import type { Element } from "./dom";
import { buildElementMap, scanFids, subtreeFids } from "./element-map";
import { injectIntoHead, validateHtml } from "./html";
import { DesignPatchError } from "./types";
import type { AtomsPatch, AtomsPatchInsert, HtmlValidation } from "./types";

const MAX_PATCHES = 8;
const MAX_PATCH_HTML_BYTES = 8 * 1024;
const MAX_PATCH_CSS_BYTES = 2 * 1024;
const MAX_NOTE_LENGTH = 100;
const PATCH_BLOCK_RE = /<atoms-patch>([\s\S]*?)<\/atoms-patch>/gi;

function tryJson(raw: string): unknown | undefined {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Convert single-quoted JSON strings while escaping embedded double quotes. */
function singleQuotesToJson(raw: string): string {
  let out = "";
  let inDouble = false;
  let inSingle = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (inDouble) {
      out += char;
      if (char === "\\") {
        out += raw[index + 1] ?? "";
        index += 1;
      } else if (char === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (char === "\\") {
        const next = raw[index + 1] ?? "";
        if (next === "'") out += "'";
        else out += `\\${next}`;
        index += 1;
      } else if (char === "'") {
        inSingle = false;
        out += '"';
      } else if (char === '"') {
        out += '\\"';
      } else {
        out += char;
      }
      continue;
    }
    if (char === '"') {
      inDouble = true;
      out += char;
    } else if (char === "'") {
      inSingle = true;
      out += '"';
    } else {
      out += char;
    }
  }
  return out;
}

function parseJsonLenient(raw: string): unknown | undefined {
  const direct = tryJson(raw);
  if (direct !== undefined) return direct;
  const noTrailing = raw.replace(/,\s*([}\]])/g, "$1");
  const trailingTry = tryJson(noTrailing);
  if (trailingTry !== undefined) return trailingTry;
  return tryJson(singleQuotesToJson(noTrailing));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeInsert(raw: unknown): AtomsPatchInsert | null | "missing" {
  if (raw === undefined) return "missing";
  if (!isPlainObject(raw)) return null;
  const insert: AtomsPatchInsert = {};
  let anchors = 0;
  for (const key of ["after", "before", "into"] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length === 0 || value.length > 100) return null;
    insert[key] = value;
    anchors += 1;
  }
  if (anchors !== 1) return null;
  if (insert.into !== undefined) {
    if (raw.position !== "append" && raw.position !== "prepend") return null;
    insert.position = raw.position;
  }
  return insert;
}

function validateOnePatch(raw: unknown): AtomsPatch | null {
  if (!isPlainObject(raw)) return null;
  const { fid, html, css, note, dropSelf, insert } = raw;
  if (typeof fid !== "string" || fid.length === 0 || fid.length > 100) return null;
  if (typeof html !== "string" || html.length === 0) return null;
  if (utf8Bytes(html) > MAX_PATCH_HTML_BYTES) return null;
  if (css !== undefined && (typeof css !== "string" || utf8Bytes(css) > MAX_PATCH_CSS_BYTES)) return null;
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE_LENGTH)) return null;
  if (dropSelf !== undefined && typeof dropSelf !== "boolean") return null;
  const normalizedInsert = normalizeInsert(insert);
  if (normalizedInsert === null) return null;
  return {
    fid,
    html,
    ...(css === undefined ? {} : { css }),
    ...(note === undefined ? {} : { note }),
    ...(dropSelf === undefined ? {} : { dropSelf }),
    ...(normalizedInsert === "missing" ? {} : { insert: normalizedInsert }),
  };
}

export function parsePatches(text: string): AtomsPatch[] | null {
  if (typeof text !== "string") return null;
  const blocks = [...text.matchAll(PATCH_BLOCK_RE)].map((match) => match[1] ?? "");
  if (blocks.length === 0) return null;
  const patches: AtomsPatch[] = [];
  for (const block of blocks) {
    let raw = block.trim();
    const fence = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i.exec(raw);
    if (fence) raw = fence[1]!.trim();
    const parsed = parseJsonLenient(raw);
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      const patch = validateOnePatch(item);
      if (!patch) return null;
      patches.push(patch);
    }
  }
  if (patches.length === 0 || patches.length > MAX_PATCHES) return null;
  return patches;
}

function findElement(document: ReturnType<typeof parseDocument>["document"], fid: string): Element | undefined {
  return findAllElements(document, (element) => getAttr(element, "data-fid") === fid)[0];
}

function assertSafeFragment(fragmentHtml: string): Element {
  const fragment = parseHtmlFragment(fragmentHtml);
  const elements = fragment.childNodes.filter((node) => isElement(node)) as Element[];
  if (elements.length !== 1) {
    throw new DesignPatchError("PATCH_INVALID_HTML", "patch 的 html 必须是单个元素");
  }
  const root = elements[0]!;
  const forbidden = new Set(["iframe", "object", "embed", "link"]);
  walkElements(
    { childNodes: [root] } as never,
    (element) => {
      if (forbidden.has(element.tagName.toLowerCase())) {
        throw new DesignPatchError("PATCH_UNSAFE", `patch 不允许包含 <${element.tagName.toLowerCase()}>`);
      }
      for (const attr of element.attrs) {
        const name = attr.name.toLowerCase();
        const external = /^(?:https?:)?\/\//i.test(attr.value.trim()) || /^javascript:/i.test(attr.value.trim());
        if (!external) continue;
        if (name === "src" || (name === "href" && element.tagName.toLowerCase() === "link")) {
          throw new DesignPatchError("PATCH_UNSAFE", "patch 不允许引用外部资源");
        }
      }
    },
  );
  return root;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

function elementRange(element: Element): { start: number; end: number } {
  const loc = element.sourceCodeLocation;
  if (!loc?.startTag) throw new DesignPatchError("PATCH_INVALID_TARGET", `无法定位元素 <${element.tagName}>`);
  return {
    start: loc.startTag.startOffset,
    end: loc.endTag?.endOffset ?? loc.startTag.endOffset,
  };
}

function appendDesignCss(html: string, css: string): string {
  const { document } = parseDocument(html);
  const style = findAllElements(document, (element) => {
    return element.tagName.toLowerCase() === "style" && getAttr(element, "id") === "atoms-design";
  })[0];
  if (style?.sourceCodeLocation?.endTag && style.sourceCodeLocation.startTag) {
    const at = style.sourceCodeLocation.endTag.startOffset;
    return `${html.slice(0, at)}\n${css}${html.slice(at)}`;
  }
  return injectIntoHead(html, { append: `<style id="atoms-design">${css}</style>` });
}

/**
 * Apply patch-protocol edits by slicing the source at parse5 offsets.
 * Throws DesignPatchError for invalid targets / unsafe fragments / overlap.
 */
export function applyPatches(baseHtml: string, patches: AtomsPatch[]): { html: string; applied: number } {
  if (patches.length > MAX_PATCHES) {
    throw new DesignPatchError("PATCH_LIMIT", `单次最多 ${MAX_PATCHES} 个 patch`);
  }
  const { document } = parseDocument(baseHtml);
  const map = buildElementMap(baseHtml);
  const edits: Edit[] = [];
  const cssList: string[] = [];

  for (const patch of patches) {
    if (utf8Bytes(patch.html) > MAX_PATCH_HTML_BYTES) {
      throw new DesignPatchError("PATCH_LIMIT", "单个 patch 的 html 超过 8KB");
    }
    const root = assertSafeFragment(patch.html);
    if (patch.insert) {
      const anchorFid = patch.insert.after ?? patch.insert.before ?? patch.insert.into;
      if (!anchorFid) throw new DesignPatchError("PATCH_INVALID_INSERT", "insert 缺少锚点");
      if (getAttr(root, "data-fid") !== patch.fid) {
        throw new DesignPatchError("PATCH_INVALID_HTML", "新增元素必须带有声明的新 data-fid");
      }
      const anchor = findElement(document, anchorFid);
      if (!anchor) throw new DesignPatchError("PATCH_INVALID_TARGET", `锚点元素不存在：${anchorFid}`);
      const range = elementRange(anchor);
      if (patch.insert.after) edits.push({ start: range.end, end: range.end, text: patch.html });
      else if (patch.insert.before) edits.push({ start: range.start, end: range.start, text: patch.html });
      else {
        const loc = anchor.sourceCodeLocation;
        if (!loc?.startTag || !loc.endTag) {
          throw new DesignPatchError("PATCH_INVALID_TARGET", `锚点元素 <${anchor.tagName}> 不支持内部插入`);
        }
        const at = patch.insert.position === "prepend" ? loc.startTag.endOffset : loc.endTag.startOffset;
        edits.push({ start: at, end: at, text: patch.html });
      }
    } else {
      if (!map.has(patch.fid)) {
        throw new DesignPatchError("PATCH_INVALID_TARGET", `目标元素不存在：${patch.fid}`);
      }
      const target = findElement(document, patch.fid);
      if (!target) throw new DesignPatchError("PATCH_INVALID_TARGET", `目标元素不存在：${patch.fid}`);
      if (!patch.dropSelf && getAttr(root, "data-fid") !== patch.fid) {
        throw new DesignPatchError("PATCH_INVALID_HTML", "patch 的 html 必须保留相同的 data-fid");
      }
      const range = elementRange(target);
      edits.push({ start: range.start, end: range.end, text: patch.html });
    }
    if (patch.css && patch.css.trim() !== "") cssList.push(patch.css.trim());
  }

  const sorted = [...edits].sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    const previousIsInsert = previous.start === previous.end;
    const currentIsInsert = current.start === current.end;
    if (previousIsInsert && currentIsInsert) continue;
    if (current.start < previous.end || (previous.start === current.start && previous.end === current.end)) {
      throw new DesignPatchError("PATCH_OVERLAP", "多个 patch 的修改范围重叠");
    }
  }

  let html = baseHtml;
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    html = html.slice(0, edit.start) + edit.text + html.slice(edit.end);
  }
  for (const css of cssList) html = appendDesignCss(html, css);
  return { html, applied: patches.length };
}

export interface TargetedPatchOptions {
  /** fids that the model explicitly asked to remove (dropSelf) or replace via insert. */
  droppedFids?: string[];
}

export function validateTargetedPatch(
  oldHtml: string,
  newHtml: string,
  targetFids: string[],
  options: TargetedPatchOptions = {},
): HtmlValidation {
  const valid = validateHtml(newHtml);
  if (!valid.ok) return valid;
  if (utf8Bytes(newHtml) > 48 * 1024) return { ok: false, reason: "修改后 HTML 超过 48KB" };
  if (utf8Bytes(newHtml) - utf8Bytes(oldHtml) > 16 * 1024) {
    return { ok: false, reason: "修改引入的内容超过 16KB" };
  }
  const oldMap = buildElementMap(oldHtml);
  const oldFids = scanFids(oldHtml);
  const newFids = scanFids(newHtml);
  const allowed = new Set<string>();
  for (const fid of targetFids) {
    for (const item of subtreeFids(oldMap, fid)) allowed.add(item);
  }
  for (const fid of oldFids) {
    if (newFids.has(fid)) continue;
    if (!allowed.has(fid)) {
      return { ok: false, reason: `修改删除了目标子树之外的元素：${fid}` };
    }
  }
  const droppable = new Set(options.droppedFids ?? []);
  for (const target of targetFids) {
    if (!oldFids.has(target)) continue;
    if (newFids.has(target)) continue;
    if (!droppable.has(target)) return { ok: false, reason: `目标元素丢失：${target}` };
  }
  return { ok: true };
}

export function droppedFidsOf(patches: AtomsPatch[]): string[] {
  return patches.filter((patch) => patch.dropSelf === true).map((patch) => patch.fid);
}
