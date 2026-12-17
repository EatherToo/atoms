export interface CollectionSpec {
  name: string;
  unique: string[][];
  maxRows: number;
}

export interface ScanWarning {
  code: string;
  message: string;
}

export interface VersionMeta {
  title: string;
  pages: { name: string; index: number }[];
  accent: string;
  bytes: number;
  lines: number;
  fidCount: number;
  collections: CollectionSpec[];
  warnings: ScanWarning[];
  generatedAt: string;
  path: "generate" | "patch";
  patchNotes?: string[];
  notes?: string[];
}

export interface ElementInfo {
  fid: string;
  tag: string;
  text: string;
  hasElementChildren: boolean;
  page?: string;
  start: number;
  end: number;
  depth: number;
  parentFid?: string;
  childFids: string[];
}

export type StyleProp =
  | "color"
  | "background-color"
  | "border-radius"
  | "font-size"
  | "font-weight"
  | "text-align"
  | "padding";

export type TokenName = "--primary" | "--bg" | "--surface" | "--text" | "--muted" | "--radius";

export type L1Op =
  | { kind: "text"; fid: string; text: string }
  | { kind: "style"; fid: string; prop: StyleProp; value: string }
  | { kind: "token"; name: TokenName; value: string };

export interface AtomsPatchInsert {
  after?: string;
  before?: string;
  into?: string;
  position?: "append" | "prepend";
}

export interface AtomsPatch {
  fid: string;
  html: string;
  css?: string;
  note?: string;
  dropSelf?: boolean;
  insert?: AtomsPatchInsert;
}

export type HtmlValidation = { ok: true } | { ok: false; reason: string };

export class DesignPatchError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DesignPatchError";
    this.code = code;
  }
}
