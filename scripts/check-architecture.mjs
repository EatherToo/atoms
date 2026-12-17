import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// 纯函数包：不依赖 UI、数据库、Agent 运行时与任何宿主应用
const PURE_PACKAGES = [
  "packages/app-runtime/",
  "packages/design-patch/",
  "packages/connector-spec/",
];
const PRESENTATION = /^(?:react(?:-dom)?(?:\/|$)|zustand$|dexie$)/;
const OWNER_RE = /^((?:apps|workers|packages)\/[^/]+)\//;

function ownerOf(file) {
  return OWNER_RE.exec(file)?.[1];
}

function escapesOwner(file, specifier) {
  if (!specifier.startsWith(".")) return false;
  const owner = ownerOf(file);
  if (!owner) return false;
  const target = normalize(join(dirname(file), specifier)).replaceAll("\\", "/");
  return target !== owner && !target.startsWith(`${owner}/`);
}

// Seeds are repository data assets, not a package entry: the studio imports the
// templates with Vite's `?raw` so they stay bundled as literal single-file HTML.
function isSeedRawAssetImport(file, specifier) {
  if (!file.startsWith("apps/studio/") || !specifier.startsWith(".")) return false;
  const [pathname, query = ""] = specifier.split("?");
  if (!pathname?.endsWith(".html")) return false;
  if (!query.split("&").includes("raw")) return false;
  const target = normalize(join(dirname(file), pathname)).replaceAll("\\", "/");
  return target.startsWith("seeds/");
}

export function dependencyViolation(file, specifier) {
  if (isSeedRawAssetImport(file, specifier)) return undefined;
  if (escapesOwner(file, specifier))
    return "Import the package public entry instead of reaching into another package by relative path";

  if (file.startsWith("packages/agent-loop/")) {
    if (/^@atoms\/(?:app-runtime|design-patch|connector-spec)/.test(specifier))
      return "The vendored SDK must not depend on product packages";
    if (/(?:^|\/)(?:apps|workers)\//.test(specifier) || /^@atoms\/(?:studio|publish|mcp-demo)/.test(specifier))
      return "The vendored SDK must not depend on hosts";
  }

  if (PURE_PACKAGES.some((prefix) => file.startsWith(prefix))) {
    if (PRESENTATION.test(specifier))
      return "Engine packages must remain free of UI and database dependencies";
    if (/^@atoms\/agent-loop/.test(specifier))
      return "Engine packages must not depend on the Agent runtime";
    if (/(?:^|\/)(?:apps|workers)\//.test(specifier) || /^@atoms\/(?:studio|publish|mcp-demo)/.test(specifier))
      return "Engine packages must not depend on hosts";
  }

  if (file.startsWith("workers/")) {
    if (PRESENTATION.test(specifier)) return "Workers must not depend on UI or browser databases";
    if (/^@atoms\/(?:studio|agent-loop)/.test(specifier) || /(?:^|\/)apps\//.test(specifier))
      return "Workers must not depend on the Studio app or the Agent runtime";
    if (specifier === "@atoms/app-runtime" || /^@atoms\/app-runtime\/src\//.test(specifier))
      return "Workers may only import the DOM-free subpaths (@atoms/app-runtime/engine, /protocol)";
  }

  if (file.startsWith("apps/studio/")) {
    if (/^@atoms\/(?:publish|mcp-demo)/.test(specifier) || /(?:^|\/)workers\//.test(specifier))
      return "The Studio app must reach the services over HTTP, not by importing Worker sources";
  }
}

const ENGINE_GLOBALS = /\b(?:document|window|localStorage|sessionStorage|postMessage|indexedDB)\b/;

function sourceFiles(directory) {
  if (!existsSync(directory)) return [];
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (["node_modules", "dist", ".wrangler", "test-results", ".git"].includes(entry.name)) continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...sourceFiles(file));
    else if (/\.(?:tsx?|m?js)$/.test(file) && !/\.(?:test|spec)\./.test(file)) result.push(file);
  }
  return result;
}

export function checkArchitecture(root = process.cwd()) {
  const violations = [];
  const graph = new Map();

  const engineDir = join(root, "packages/app-runtime/src/engine");
  for (const absolute of sourceFiles(engineDir)) {
    const file = relative(root, absolute).replaceAll("\\", "/");
    const source = readFileSync(absolute, "utf8");
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    const hit = ENGINE_GLOBALS.exec(stripped);
    if (hit)
      violations.push(
        `${file}: the engine subpath must stay DOM-free (found "${hit[0]}"); keep browser shims in the package root`,
      );
  }

  const files = ["packages", "apps", "workers"].flatMap((directory) => sourceFiles(join(root, directory)));
  for (const absolute of files) {
    const file = relative(root, absolute).replaceAll("\\", "/");
    const source = ts.createSourceFile(absolute, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true);
    const dependencies = [];
    const inspect = (node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const specifier = node.arguments[0].text;
        const violation = dependencyViolation(file, specifier);
        if (violation) violations.push(`${file}: ${violation} (${specifier})`);
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const specifier = node.moduleSpecifier.text;
        const violation = dependencyViolation(file, specifier);
        if (violation) violations.push(`${file}: ${violation} (${specifier})`);
        const typeOnly =
          node.isTypeOnly ||
          (ts.isImportDeclaration(node) &&
            (node.importClause?.isTypeOnly ||
              (node.importClause?.namedBindings &&
                ts.isNamedImports(node.importClause.namedBindings) &&
                !node.importClause.name &&
                node.importClause.namedBindings.elements.every((item) => item.isTypeOnly))));
        if (!typeOnly && specifier.startsWith(".")) {
          const base = normalize(join(dirname(absolute), specifier.replace(/\.js$/, "")));
          const target = [base + ".ts", base + ".tsx", base + ".js", join(base, "index.ts")].find(existsSync);
          if (target) dependencies.push(target);
        }
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    graph.set(absolute, dependencies);
  }

  const visited = new Set();
  const active = new Set();
  function visit(file, trail) {
    if (active.has(file)) {
      violations.push(
        `Runtime import cycle: ${[...trail.slice(trail.indexOf(file)), file]
          .map((item) => relative(root, item))
          .join(" -> ")}`,
      );
      return;
    }
    if (visited.has(file)) return;
    active.add(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency, [...trail, file]);
    active.delete(file);
    visited.add(file);
  }
  for (const file of graph.keys()) visit(file, []);

  return { files: files.length, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = checkArchitecture();
  for (const violation of result.violations) console.error(violation);
  console.log(`Architecture: ${result.files} files, ${result.violations.length} violations`);
  if (result.violations.length) process.exitCode = 1;
}
