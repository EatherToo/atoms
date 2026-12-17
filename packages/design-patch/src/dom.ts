import { parse, parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes, ParserError } from "parse5";
import { DesignPatchError } from "./types";

export type Document = DefaultTreeAdapterTypes.Document;
export type DocumentFragment = DefaultTreeAdapterTypes.DocumentFragment;
export type Element = DefaultTreeAdapterTypes.Element;
export type Node = DefaultTreeAdapterTypes.Node;
export type TextNode = DefaultTreeAdapterTypes.TextNode;

export interface ParsedDocument {
  document: Document;
  errors: ParserError[];
}

export function parseDocument(html: string): ParsedDocument {
  const errors: ParserError[] = [];
  const document = parse(html, {
    sourceCodeLocationInfo: true,
    onParseError: (error) => errors.push(error),
  });
  return { document, errors };
}

export function parseHtmlFragment(html: string): DocumentFragment {
  return parseFragment(html, { sourceCodeLocationInfo: true });
}

/** `<html>` omitted doctype is common in model output and handled by the browser. */
export function isIgnorableParseError(error: ParserError): boolean {
  return error.code === "missing-doctype";
}

export function significantParseErrors(errors: ParserError[]): ParserError[] {
  return errors.filter((error) => !isIgnorableParseError(error));
}

export function isElement(node: Node): node is Element {
  return typeof (node as Element).tagName === "string";
}

export function isTextNode(node: Node): node is TextNode {
  return node.nodeName === "#text";
}

export function childNodesOf(node: Node): Node[] {
  const children = (node as { childNodes?: Node[] }).childNodes;
  return children ?? [];
}

/** Preorder walk; `depth` starts at 0 for <html>. Template content is included. */
export function walkElements(root: Node, visit: (element: Element, depth: number) => void): void {
  const visitChildren = (parent: Node, depth: number) => {
    for (const child of childNodesOf(parent)) {
      if (!isElement(child)) continue;
      visit(child, depth);
      visitChildren(child, depth + 1);
      const content = (child as { content?: DocumentFragment }).content;
      if (content) visitChildren(content, depth + 1);
    }
  };
  const rootElement = findFirstElement(root, "html");
  if (rootElement) {
    visit(rootElement, 0);
    visitChildren(rootElement, 1);
  } else {
    visitChildren(root, 0);
  }
}

export function findFirstElement(root: Node, tag: string): Element | undefined {
  const target = tag.toLowerCase();
  const search = (node: Node): Element | undefined => {
    for (const child of childNodesOf(node)) {
      if (isElement(child)) {
        if (child.tagName.toLowerCase() === target) return child;
        const nested = search(child);
        if (nested) return nested;
        const content = (child as { content?: DocumentFragment }).content;
        if (content) {
          const inContent = search(content);
          if (inContent) return inContent;
        }
      }
    }
    return undefined;
  };
  return search(root);
}

export function findAllElements(root: Node, predicate: (element: Element) => boolean): Element[] {
  const result: Element[] = [];
  walkElements(root, (element) => {
    if (predicate(element)) result.push(element);
  });
  return result;
}

export function getAttr(element: Element, name: string): string | undefined {
  const lower = name.toLowerCase();
  return element.attrs.find((attr) => attr.name.toLowerCase() === lower)?.value;
}

export function directText(element: Element): string {
  let text = "";
  for (const child of element.childNodes) {
    if (isTextNode(child)) text += child.value;
  }
  return text;
}

export function textOf(node: Node): string {
  if (isTextNode(node)) return node.value;
  if (node.nodeName === "#comment" || node.nodeName === "#documentType") return "";
  if (!isElement(node) && node.nodeName !== "#document" && node.nodeName !== "#document-fragment") return "";
  let text = "";
  for (const child of childNodesOf(node)) text += textOf(child);
  const content = (node as { content?: DocumentFragment }).content;
  if (content) {
    for (const child of childNodesOf(content)) text += textOf(child);
  }
  return text;
}

export function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function elementLocation(element: Element): { start: number; end: number } {
  const loc = element.sourceCodeLocation;
  if (!loc?.startTag) {
    throw new DesignPatchError("NO_SOURCE_LOCATION", `无法定位元素 <${element.tagName}>`);
  }
  return {
    start: loc.startTag.startOffset,
    end: loc.endTag?.endOffset ?? loc.startTag.endOffset,
  };
}

/** Insert `text` just before the closing `>` of a start tag (handles `/>`). */
export function insertIntoStartTag(
  html: string,
  startTagEnd: number,
  insertion: string,
): string {
  let at = startTagEnd - 1;
  if (html.slice(at - 1, at + 1) === "/>") at -= 1;
  return html.slice(0, at) + insertion + html.slice(at);
}
