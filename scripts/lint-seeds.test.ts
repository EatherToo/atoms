import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  TOKEN_NAMES,
  collectRootVars,
  extractMeta,
  postProcess,
  readManifestCollections,
  staticScan,
  validateHtml,
} from "../packages/design-patch/src/index";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const templatesDir = join(root, "seeds/templates");
const discoverDir = join(root, "seeds/discover");
const MAX_BYTES = 48 * 1024;
const MAX_INITIAL_DATA_BYTES = 300 * 1024;
const LITERAL_COLLECTION_RE = /atoms\.db\.collection\(\s*['"]([a-z][a-z0-9_]{0,31})['"]\s*\)/g;
const RESERVED_FIELDS = ["id", "createdAt", "updatedAt"];

function htmlFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".html"))
    .sort();
}

function literalCollections(html: string): string[] {
  return [...new Set([...html.matchAll(LITERAL_COLLECTION_RE)].map((match) => match[1]!))].sort();
}

function manifestCollections(html: string): string[] {
  return readManifestCollections(html)
    .map((collection) => collection.name)
    .sort();
}

const templateFiles = htmlFiles(templatesDir).map((name) => join(templatesDir, name));
const discoverFiles = htmlFiles(discoverDir).map((name) => join(discoverDir, name));
const allFiles = [...templateFiles, ...discoverFiles];

describe("seeds contract", () => {
  it("covers the four templates and the three discover seeds", () => {
    expect(templateFiles.map((file) => file.slice(templatesDir.length + 1))).toEqual([
      "copy-landing.html",
      "ledger.html",
      "market-booth.html",
      "reading-club.html",
    ]);
    expect(discoverFiles.map((file) => file.slice(discoverDir.length + 1))).toEqual([
      "ledger-demo.html",
      "market-demo.html",
      "reading-club.html",
    ]);
  });
});

describe.each(allFiles)("%s", (file) => {
  const html = readFileSync(file, "utf8");
  const name = file.slice(root.length + 1);

  it("is valid HTML", () => {
    const result = validateHtml(html);
    expect(result.ok, result.ok ? "" : `${name}: ${result.reason}`).toBe(true);
  });

  it("is unchanged by postProcess", () => {
    const after = postProcess(html);
    expect(after.html, `${name}: postProcess 改动了内容（契约不完整）`).toBe(html);
  });

  it("stays under 48KB", () => {
    expect(Buffer.byteLength(html, "utf8"), `${name}: 超过 48KB`).toBeLessThanOrEqual(MAX_BYTES);
  });

  it("has zero static compliance warnings", () => {
    expect(staticScan(html).warnings, `${name}: 静态合规命中`).toEqual([]);
  });

  it("declares at most 8 collections", () => {
    expect(extractMeta(html).collections.length).toBeLessThanOrEqual(8);
  });

  it("has a viewport meta tag", () => {
    expect(html).toMatch(/<meta\b[^>]*\bname=["']viewport["']/i);
  });

  it("defines all six contract tokens in :root", () => {
    const vars = collectRootVars(html);
    for (const token of TOKEN_NAMES) {
      expect(vars.get(token), `${name}: 缺少 ${token}`).toBeTruthy();
    }
  });

  it("uses variables instead of raw colors outside :root", () => {
    const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1] ?? "").join("\n");
    const outsideRoot = styles.replace(/:root\s*\{[^}]*\}/g, "");
    expect(outsideRoot).not.toMatch(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/);
    expect(outsideRoot).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/);
  });

  it("uses hand-written semantic fids rather than generated el-* fids", () => {
    expect(html).not.toMatch(/data-fid="el-/);
    expect(extractMeta(html).fidCount).toBeGreaterThan(0);
  });

  it("has at least one named page block", () => {
    expect(extractMeta(html).pages.length).toBeGreaterThan(0);
  });

  it("uses unique fids", () => {
    const fids = [...html.matchAll(/\bdata-fid="([^"]+)"/g)].map((match) => match[1]!);
    expect(new Set(fids).size).toBe(fids.length);
  });

  it("places the atoms-backend manifest at the end of head", () => {
    if (manifestCollections(html).length === 0) return;
    expect(html).toMatch(/<script type="application\/json" id="atoms-backend">[\s\S]*?<\/script>\s*<\/head>/);
  });

  it("calls preventDefault on every form submit", () => {
    if (!html.includes("<form")) return;
    expect(html).toContain("preventDefault()");
  });

  it("matches the manifest to the literal collection names in code", () => {
    expect(manifestCollections(html), `${name}: manifest 与代码字面量集合不一致`).toEqual(literalCollections(html));
  });
});

describe.each(templateFiles.map((file) => file.slice(templatesDir.length + 1)))("template %s", (name) => {
  it("is one of the expected templates", () => {
    expect(["market-booth.html", "reading-club.html", "copy-landing.html", "ledger.html"]).toContain(name);
  });
});

describe("template-specific contracts", () => {
  it("market-booth declares the bookings unique constraint on slot and phone", () => {
    const html = readFileSync(join(templatesDir, "market-booth.html"), "utf8");
    const bookings = readManifestCollections(html).find((collection) => collection.name === "bookings");
    expect(bookings?.unique).toContainEqual(["slot", "phone"]);
    expect(manifestCollections(html)).toContain("slots");
  });

  it("reading-club declares the signups unique constraint on email", () => {
    const html = readFileSync(join(templatesDir, "reading-club.html"), "utf8");
    const signups = readManifestCollections(html).find((collection) => collection.name === "signups");
    expect(signups?.unique).toContainEqual(["email"]);
  });

  it("copy-landing is display-only and has no atoms-backend manifest", () => {
    const html = readFileSync(join(templatesDir, "copy-landing.html"), "utf8");
    expect(html).not.toContain('id="atoms-backend"');
    expect(manifestCollections(html)).toEqual([]);
    expect(literalCollections(html)).toEqual([]);
  });

  it("ledger declares the entries collection", () => {
    const html = readFileSync(join(templatesDir, "ledger.html"), "utf8");
    expect(manifestCollections(html)).toEqual(["entries"]);
  });
});

describe.each(discoverFiles.map((file) => file.slice(discoverDir.length + 1)))("discover %s", (name) => {
  const htmlFile = join(discoverDir, name);
  const dataFile = join(discoverDir, name.replace(/\.html$/, ".json"));
  const html = readFileSync(htmlFile, "utf8");

  it("has an initialData JSON sidecar", () => {
    expect(readFileSync(dataFile, "utf8")).toBeTruthy();
  });

  it("keeps initialData within declared collections, row limits and 300KB", () => {
    const raw = readFileSync(dataFile, "utf8");
    const data = JSON.parse(raw) as Record<string, Record<string, unknown>[]>;
    const manifest = readManifestCollections(html);
    const specs = new Map(manifest.map((collection) => [collection.name, collection]));
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(MAX_INITIAL_DATA_BYTES);
    for (const [collection, rows] of Object.entries(data)) {
      const spec = specs.get(collection);
      expect(spec, `${name}: initialData 含未声明集合 ${collection}`).toBeDefined();
      expect(Array.isArray(rows)).toBe(true);
      expect(rows.length, `${name}: ${collection} 超过 maxRows`).toBeLessThanOrEqual(spec?.maxRows ?? 0);
      for (const row of rows) {
        for (const field of RESERVED_FIELDS) {
          expect(Object.prototype.hasOwnProperty.call(row, field), `${name}: ${collection} 含保留字段 ${field}`).toBe(false);
        }
      }
    }
  });
});
