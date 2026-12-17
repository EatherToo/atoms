import {
  childNodesOf,
  collapseWhitespace,
  directText,
  getAttr,
  isElement,
  isTextNode,
  parseDocument,
  walkElements,
} from "./dom";
import type { Element, Node } from "./dom";
import type { ElementInfo } from "./types";

const TEXT_LIMIT = 120;

export function scanFids(html: string): Set<string> {
  const fids = new Set<string>();
  const { document } = parseDocument(html);
  walkElements(document, (element) => {
    const fid = getAttr(element, "data-fid");
    if (fid) fids.add(fid);
  });
  return fids;
}

export function buildElementMap(html: string): Map<string, ElementInfo> {
  const map = new Map<string, ElementInfo>();
  const { document } = parseDocument(html);

  const visitChildren = (
    parent: Node,
    depth: number,
    parentFid: string | undefined,
    page: string | undefined,
  ): void => {
    for (const node of childNodesOf(parent)) {
      if (!isElement(node)) continue;
      visitElement(node, depth, parentFid, page);
    }
  };

  const visitElement = (
    node: Element,
    depth: number,
    parentFid: string | undefined,
    page: string | undefined,
  ): void => {
    const ownPage = getAttr(node, "data-page");
    const currentPage = ownPage !== undefined ? ownPage : page;
    const fid = getAttr(node, "data-fid");
    let currentFid = parentFid;
    if (fid !== undefined && fid !== "") {
      if (!map.has(fid)) {
        const loc = node.sourceCodeLocation;
        const start = loc?.startTag?.startOffset ?? loc?.startOffset ?? 0;
        const end = loc?.endTag?.endOffset ?? loc?.startTag?.endOffset ?? start;
        const info: ElementInfo = {
          fid,
          tag: node.tagName.toLowerCase(),
          text: collapseWhitespace(directText(node)).slice(0, TEXT_LIMIT),
          hasElementChildren: node.childNodes.some((child) => isElement(child)),
          ...(currentPage === undefined ? {} : { page: currentPage }),
          start,
          end,
          depth,
          ...(parentFid === undefined ? {} : { parentFid }),
          childFids: [],
        };
        map.set(fid, info);
        if (parentFid !== undefined) {
          const infoParent = map.get(parentFid);
          if (infoParent && !infoParent.childFids.includes(fid)) infoParent.childFids.push(fid);
        }
      }
      currentFid = fid;
    }
    visitChildren(node, depth + 1, currentFid, currentPage);
  };

  const rootElement = (() => {
    const stack: Node[] = [document];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (isElement(node) && node.tagName.toLowerCase() === "html") return node;
      const children = childNodesOf(node);
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
    }
    return undefined;
  })();

  if (rootElement) {
    visitElement(rootElement, 0, undefined, undefined);
  } else {
    visitChildren(document, 0, undefined, undefined);
  }
  return map;
}

export function subtreeFids(map: Map<string, ElementInfo>, fid: string): Set<string> {
  const result = new Set<string>();
  const queue = [fid];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!;
    if (result.has(current)) continue;
    result.add(current);
    const info = map.get(current);
    if (info) for (const child of info.childFids) queue.push(child);
  }
  return result;
}

export function isDirectTextNodeOnly(element: Element): boolean {
  return element.childNodes.some((child) => isTextNode(child)) && !element.childNodes.some((child) => isElement(child));
}
