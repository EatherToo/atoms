import * as csstree from "css-tree";
import type { CssNode } from "css-tree";
import {
  findAllElements,
  getAttr,
  isElement,
  parseDocument,
  textOf,
} from "./dom";
import type { Document, Element } from "./dom";
import { buildElementMap, subtreeFids } from "./element-map";
import { styleTexts } from "./html";

export interface ElementContext {
  fid: string;
  tag: string;
  outerHtml: string;
  parentOuterHtml: string;
  cssRules: string;
  childFids: string[];
  page?: string;
}

function outerHtmlOf(html: string, element: Element): string {
  const loc = element.sourceCodeLocation;
  if (!loc) return "";
  return html.slice(loc.startOffset, loc.endOffset);
}

function findFid(document: Document, fid: string): Element | undefined {
  return findAllElements(document, (element) => getAttr(element, "data-fid") === fid)[0];
}

interface AttrInfo {
  tag: string;
  id: string;
  classes: Set<string>;
  attrs: Map<string, string>;
}

function attrInfo(element: Element): AttrInfo {
  const attrs = new Map<string, string>();
  for (const attr of element.attrs) attrs.set(attr.name.toLowerCase(), attr.value);
  return {
    tag: element.tagName.toLowerCase(),
    id: attrs.get("id") ?? "",
    classes: new Set((attrs.get("class") ?? "").split(/\s+/).filter(Boolean)),
    attrs,
  };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function matchesAttribute(expr: string, info: AttrInfo): boolean {
  const match = /^\s*([A-Za-z0-9_:.-]+)\s*(?:([~|^$*]?=)\s*([\s\S]+?))?\s*$/.exec(expr);
  if (!match) return false;
  const name = match[1]!.toLowerCase();
  const actual = info.attrs.get(name);
  if (!actual) return false;
  if (!match[2]) return true;
  const expected = unquote(match[3]!);
  switch (match[2]) {
    case "=":
      return actual === expected;
    case "~=":
      return actual.split(/\s+/).includes(expected);
    case "|=":
      return actual === expected || actual.startsWith(`${expected}-`);
    case "^=":
      return expected !== "" && actual.startsWith(expected);
    case "$=":
      return expected !== "" && actual.endsWith(expected);
    case "*=":
      return expected !== "" && actual.includes(expected);
    default:
      return false;
  }
}

/** A deliberately small matcher: enough to select CSS that clearly targets the element. */
function matchesSelector(rawSelector: string, info: AttrInfo): boolean {
  let selector = rawSelector.trim();
  if (!selector || selector.includes(":root")) return false;
  if (/^@/.test(selector)) return false;

  let attrsOk = true;
  selector = selector.replace(/\[([^\]]+)\]/g, (_full, expr: string) => {
    if (!matchesAttribute(expr, info)) attrsOk = false;
    return "";
  });
  if (!attrsOk) return false;

  selector = selector.replace(/::?[A-Za-z-]+(?:\([^)]*\))?/g, "");
  selector = selector.replace(/::?[A-Za-z-]+(?:\([^)]*\))?/g, "");
  if (selector.trim() === "") return true;
  const compounds = selector.split(/[\s>+~]+/).filter(Boolean);
  const last = compounds.at(-1);
  if (!last) return false;
  let rest = last;
  if (rest === "*") return true;
  const tagMatch = /^[A-Za-z][A-Za-z0-9-]*/.exec(rest);
  if (tagMatch) {
    if (tagMatch[0].toLowerCase() !== info.tag) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const id of [...rest.matchAll(/#([A-Za-z0-9_-]+)/g)]) {
    if (info.id !== id[1]) return false;
  }
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, "");
  for (const cls of [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)]) {
    if (!info.classes.has(cls[1]!)) return false;
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "");
  return rest.trim() === "";
}

interface CssRuleNode extends CssNode {
  prelude?: CssNode;
}

export function matchingCssRules(html: string, fid: string): string {
  const { document } = parseDocument(html);
  const target = findFid(document, fid);
  if (!target) return "";
  const info = attrInfo(target);
  const rules: string[] = [];
  for (const css of styleTexts(document)) {
    let ast: CssNode;
    try {
      ast = csstree.parse(css, { parseCustomProperty: true });
    } catch {
      continue;
    }
    csstree.walk(ast, (node) => {
      if (node.type !== "Rule") return;
      const rule = node as CssRuleNode;
      let selector = "";
      try {
        selector = rule.prelude ? csstree.generate(rule.prelude) : "";
      } catch {
        return;
      }
      const selectors = selector.split(",");
      if (!selectors.some((part) => matchesSelector(part, info))) return;
      try {
        rules.push(csstree.generate(rule));
      } catch {
        // ignore unparsable generated rule
      }
    });
  }
  return rules.join("\n");
}

export function getElementContext(html: string, fid: string): ElementContext | null {
  const { document } = parseDocument(html);
  const element = findFid(document, fid);
  if (!element) return null;
  const parent = isElement(element.parentNode as never) ? (element.parentNode as unknown as Element) : undefined;
  const map = buildElementMap(html);
  const info = map.get(fid);
  const childFids = info ? [...subtreeFids(map, fid)].filter((item) => item !== fid) : [];
  const pageElement = (() => {
    let node: Element | undefined = element;
    while (node) {
      const page = getAttr(node, "data-page");
      if (page !== undefined) return page;
      node = isElement(node.parentNode as never) ? (node.parentNode as unknown as Element) : undefined;
    }
    return undefined;
  })();
  const context: ElementContext = {
    fid,
    tag: element.tagName.toLowerCase(),
    outerHtml: outerHtmlOf(html, element),
    parentOuterHtml: parent ? outerHtmlOf(html, parent) : "",
    cssRules: matchingCssRules(html, fid),
    childFids,
  };
  if (pageElement !== undefined) context.page = pageElement;
  return context;
}

export function elementText(html: string, fid: string): string {
  const { document } = parseDocument(html);
  const element = findFid(document, fid);
  return element ? textOf(element) : "";
}
