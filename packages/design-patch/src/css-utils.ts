/// <reference path="./css-tree.d.ts" />

import * as csstree from "css-tree";
import type { CssNode } from "css-tree";
import { parseDocument, textOf } from "./dom";
import { styleTexts } from "./html";
import type { StyleProp, TokenName } from "./types";

export const ROOT_TOKEN_DEFAULTS: ReadonlyArray<readonly [TokenName, string]> = [
  ["--primary", "#6C5CE7"],
  ["--bg", "#FFFFFF"],
  ["--surface", "#F7F7F8"],
  ["--text", "#18181B"],
  ["--muted", "#71717A"],
  ["--radius", "12px"],
];

export const DEFAULT_ACCENT = "#6C5CE7";

export const STYLE_PROPS: readonly StyleProp[] = [
  "color",
  "background-color",
  "border-radius",
  "font-size",
  "font-weight",
  "text-align",
  "padding",
];

export const TOKEN_NAMES: readonly TokenName[] = ROOT_TOKEN_DEFAULTS.map(([name]) => name);

interface CssList {
  toArray(): CssNode[];
}

interface CssRuleNode extends CssNode {
  prelude?: CssNode;
  block?: { children?: CssList };
}

interface CssDeclarationNode extends CssNode {
  property?: string;
  value?: CssNode;
  important?: boolean;
}

function parseCss(css: string): CssNode | null {
  try {
    return csstree.parse(css, { parseCustomProperty: true });
  } catch {
    return null;
  }
}

export function declarationsOfRule(rule: CssRuleNode): { property: string; value: string; important: boolean }[] {
  const children = rule.block?.children?.toArray() ?? [];
  const result: { property: string; value: string; important: boolean }[] = [];
  for (const child of children) {
    const decl = child as CssDeclarationNode;
    if (decl.type !== "Declaration" || typeof decl.property !== "string" || !decl.value) continue;
    result.push({
      property: decl.property,
      value: csstree.generate(decl.value).trim(),
      important: Boolean(decl.important),
    });
  }
  return result;
}

export function walkRules(css: string, visit: (selector: string, rule: CssRuleNode) => void): void {
  const ast = parseCss(css);
  if (!ast) return;
  csstree.walk(ast, (node) => {
    if (node.type !== "Rule") return;
    const rule = node as CssRuleNode;
    let selector = "";
    try {
      selector = rule.prelude ? csstree.generate(rule.prelude) : "";
    } catch {
      selector = "";
    }
    visit(selector, rule);
  });
}

export function collectRootVars(html: string): Map<string, string> {
  const result = new Map<string, string>();
  const { document } = parseDocument(html);
  for (const css of styleTexts(document)) {
    walkRules(css, (selector, rule) => {
      if (!selector.includes(":root")) return;
      for (const decl of declarationsOfRule(rule)) {
        if (decl.property.startsWith("--") && !result.has(decl.property)) {
          result.set(decl.property, decl.value);
        }
      }
    });
  }
  return result;
}

export function rootCssVarsFromDocument(html: string): Map<string, string> {
  return collectRootVars(html);
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const COLOR_FUNCTION_RE = /^(?:rgb|rgba|hsl|hsla)\(\s*[^(){};<>]+\s*\)$/;
const COLOR_VAR_RE = /^var\(--[A-Za-z0-9_-]+\)$/;
const PX_RE = /^\d+(?:\.\d+)?px$/;

export function isValidColor(value: string): boolean {
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) || COLOR_FUNCTION_RE.test(trimmed) || COLOR_VAR_RE.test(trimmed);
}

export function validateStyleValue(prop: StyleProp, rawValue: string): boolean {
  if (typeof rawValue !== "string") return false;
  const value = rawValue.trim();
  if (value.length === 0 || value.length > 64) return false;
  if (/[;{}<>"'\\]/.test(value)) return false;
  switch (prop) {
    case "color":
    case "background-color":
      return isValidColor(value);
    case "border-radius":
      return PX_RE.test(value);
    case "font-size":
      return PX_RE.test(value);
    case "font-weight":
      return /^(400|500|600|700)$/.test(value);
    case "text-align":
      return /^(left|center|right)$/.test(value);
    case "padding":
      return /^\d+(?:\.\d+)?px(?:\s+\d+(?:\.\d+)?px)?$/.test(value);
  }
}

export function validateTokenValue(name: TokenName, rawValue: string): boolean {
  if (!TOKEN_NAMES.includes(name)) return false;
  const value = rawValue.trim();
  if (name === "--radius") return PX_RE.test(value);
  return isValidColor(value);
}

export function normalizeAccent(raw: string | undefined): string {
  if (!raw) return DEFAULT_ACCENT;
  const value = raw.trim();
  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1]!;
    if (digits.length === 3) {
      return `#${digits
        .split("")
        .map((part) => part + part)
        .join("")
        .toLowerCase()}`;
    }
    return value.toLowerCase();
  }
  const rgb = /^rgba?\(\s*([^)]+)\)$/i.exec(value);
  if (rgb) {
    const parts = rgb[1]!.split(",").map((part) => part.trim());
    if (parts.length >= 3) {
      const channels: number[] = [];
      for (const part of parts.slice(0, 3)) {
        const percent = part.endsWith("%");
        const numeric = Number(percent ? part.slice(0, -1) : part);
        if (!Number.isFinite(numeric)) return DEFAULT_ACCENT;
        const scaled = percent ? (numeric / 100) * 255 : numeric;
        if (scaled < 0 || scaled > 255) return DEFAULT_ACCENT;
        channels.push(Math.round(scaled));
      }
      return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return DEFAULT_ACCENT;
}

/** CSS rules of `<style>` blocks (for L2 context building). */
export function styleBlocks(html: string): string[] {
  const { document } = parseDocument(html);
  return styleTexts(document);
}

export function elementOuterHtml(html: string, element: { sourceCodeLocation?: unknown }): string | undefined {
  const loc = element.sourceCodeLocation as
    | { startOffset: number; endOffset: number; startTag?: { startOffset: number }; endTag?: { endOffset: number } }
    | null
    | undefined;
  if (!loc) return undefined;
  return html.slice(loc.startOffset, loc.endOffset);
}

export function styleTagText(html: string): string {
  const { document } = parseDocument(html);
  return styleTexts(document).join("\n");
}

export function textOfStyle(element: { childNodes?: unknown }): string {
  return textOf(element as never);
}

export interface DesignCssModel {
  tokens: Map<string, string>;
  rules: Map<string, Map<string, string>>;
  extras: string[];
}

const FID_SELECTOR_RE = /^\[data-fid="((?:\\.|[^"\\])*)"\]$/;

export function parseDesignCss(css: string): DesignCssModel {
  const model: DesignCssModel = { tokens: new Map(), rules: new Map(), extras: [] };
  const ast = parseCss(css);
  if (!ast) return model;
  csstree.walk(ast, (node) => {
    if (node.type !== "Rule") return;
    const rule = node as CssRuleNode;
    let selector = "";
    try {
      selector = rule.prelude ? csstree.generate(rule.prelude).trim() : "";
    } catch {
      return;
    }
    const declarations = declarationsOfRule(rule);
    if (selector === ":root") {
      for (const decl of declarations) {
        if (decl.property.startsWith("--")) model.tokens.set(decl.property, decl.value);
      }
      return;
    }
    const fidMatch = FID_SELECTOR_RE.exec(selector);
    if (fidMatch) {
      const fid = fidMatch[1]!.replace(/\\"/g, '"');
      const props = model.rules.get(fid) ?? new Map<string, string>();
      for (const decl of declarations) props.set(decl.property, decl.value);
      model.rules.set(fid, props);
      return;
    }
    try {
      model.extras.push(csstree.generate(rule));
    } catch {
      // ignore unparsable generated rule
    }
  });
  return model;
}

export function serializeDesignCss(model: DesignCssModel): string {
  const lines: string[] = [];
  if (model.tokens.size > 0) {
    const body = [...model.tokens.entries()].map(([name, value]) => `${name}:${value}`).join(";");
    lines.push(`:root{${body}}`);
  }
  for (const [fid, props] of model.rules) {
    if (props.size === 0) continue;
    const body = [...props.entries()].map(([prop, value]) => `${prop}: ${value} !important;`).join(" ");
    lines.push(`[data-fid="${fid.replaceAll('"', '\\"')}"]{ ${body} }`);
  }
  for (const extra of model.extras) lines.push(extra);
  return lines.join("\n");
}

export function upsertDesignStyle(css: string, fid: string, prop: StyleProp, value: string): string {
  const model = parseDesignCss(css);
  const props = model.rules.get(fid) ?? new Map<string, string>();
  props.set(prop, value.trim());
  model.rules.set(fid, props);
  return serializeDesignCss(model);
}

export function upsertDesignToken(css: string, name: string, value: string): string {
  const model = parseDesignCss(css);
  model.tokens.set(name, value.trim());
  return serializeDesignCss(model);
}

export function appendDesignCss(css: string, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return css;
  return css.trim() === "" ? trimmed : `${css}\n${trimmed}`;
}
