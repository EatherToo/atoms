declare module "css-tree" {
  export interface CssNode {
    type: string;
    [key: string]: unknown;
  }

  export interface ParseOptions {
    positions?: boolean;
    parseValue?: boolean;
    parseAtrulePrelude?: boolean;
    parseRulePrelude?: boolean;
    parseCustomProperty?: boolean;
  }

  export function parse(css: string, options?: ParseOptions): CssNode;
  export function walk(ast: CssNode, visitor: (node: CssNode) => void): void;
  export function generate(ast: CssNode): string;
}
