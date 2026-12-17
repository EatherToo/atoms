// 把 seeds/discover/*.html 发布到 atoms-publish（workspaceId = seed）。
// 用法：PUBLISH_URL=http://localhost:8787 ADMIN_TOKEN=<令牌> node scripts/seed.mjs
// 也支持 `--help` 查看用法、`--dry-run` 只构建 payload 不发请求。
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, "..");
const discoverDir = join(repoRoot, "seeds", "discover");
const composeModulePath = join(repoRoot, "packages", "app-runtime", "src", "compose.ts");
const DEFAULT_BASE_URL = "http://localhost:8787";
const MAX_INITIAL_DATA_BYTES = 300 * 1024;

const HELP = `用法：node scripts/seed.mjs [--dry-run]

读取 seeds/discover/*.html 与其同名 .json（initialData），用 @atoms/app-runtime
的 composePublishHtml 生成发布 HTML，再 PUT 到 ${DEFAULT_BASE_URL}/v1/releases/:slug。

环境变量：
  PUBLISH_URL   发布服务地址，默认 ${DEFAULT_BASE_URL}
  ADMIN_TOKEN   必需，作为 X-Seed-Token 发送（仅种子通道使用）

选项：
  --dry-run     只构建并打印摘要，不发送网络请求
  --help, -h    显示这份帮助

脚本会为每个种子设置 resetData: true，重复执行会重置该应用的线上数据。`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
const unknownArgs = args.filter((arg) => arg !== "--dry-run");
if (unknownArgs.length > 0) {
  console.error(`未知参数：${unknownArgs.join(" ")}`);
  console.error("运行 node scripts/seed.mjs --help 查看用法。");
  process.exit(1);
}
const dryRun = args.includes("--dry-run");

const baseUrl = (process.env.PUBLISH_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
const adminToken = process.env.ADMIN_TOKEN;
if (!adminToken) {
  console.error("缺少 ADMIN_TOKEN（本地为 .dev.vars 里的值，线上为 wrangler secret）");
  process.exit(1);
}

function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function extractTitle(html, fallback) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return fallback;
  const title = decodeEntities(match[1].replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
  return title || fallback;
}

function extractDescription(html) {
  const tags = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => match[0]);
  for (const tag of tags) {
    const nameMatch = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? "").toLowerCase();
    if (name !== "description") continue;
    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!contentMatch) continue;
    return decodeEntities(contentMatch[1] ?? contentMatch[2] ?? contentMatch[3] ?? "").trim();
  }
  return "";
}

function readManifest(html, slug) {
  const match = /<script\b[^>]*\bid=["']atoms-backend["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) return {};
  let parsed;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    throw new Error(`${slug}: atoms-backend manifest 不是合法 JSON`);
  }
  const raw = parsed && typeof parsed === "object" ? parsed.collections : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const collections = {};
  for (const [name, value] of Object.entries(raw)) {
    const spec = value && typeof value === "object" ? value : {};
    collections[name] = {
      unique: Array.isArray(spec.unique) ? spec.unique : [],
      maxRows: Number.isInteger(spec.maxRows) ? spec.maxRows : 500,
    };
  }
  return collections;
}

function readInitialData(file, slug, collections) {
  if (!existsSync(file)) return {};
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${slug}: initialData JSON 无法解析`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${slug}: initialData 必须是 {集合名: [记录]} 对象`);
  }
  for (const [collection, rows] of Object.entries(data)) {
    if (!(collection in collections)) {
      throw new Error(`${slug}: initialData 含未声明集合 ${collection}`);
    }
    if (!Array.isArray(rows)) throw new Error(`${slug}: initialData.${collection} 必须是数组`);
    const spec = collections[collection];
    if (rows.length > spec.maxRows) {
      throw new Error(`${slug}: initialData.${collection} 超过 maxRows（${spec.maxRows}）`);
    }
  }
  if (Buffer.byteLength(JSON.stringify(data), "utf8") > MAX_INITIAL_DATA_BYTES) {
    throw new Error(`${slug}: initialData 超过 300KB 上限`);
  }
  return data;
}

async function loadComposePublishHtml() {
  const tempDir = mkdtempSync(join(tmpdir(), "atoms-seed-"));
  const outfile = join(tempDir, "compose.mjs");
  try {
    await build({
      stdin: {
        contents: `export { composePublishHtml } from ${JSON.stringify(composeModulePath)};`,
        resolveDir: repoRoot,
        sourcefile: "seed-entry.ts",
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile,
      logLevel: "silent",
    });
    const module = await import(pathToFileURL(outfile).href);
    if (typeof module.composePublishHtml !== "function") {
      throw new Error("app-runtime 未导出 composePublishHtml");
    }
    return {
      composePublishHtml: module.composePublishHtml,
      cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

let runtime;
try {
  runtime = await loadComposePublishHtml();
} catch (error) {
  console.error(`无法加载 composePublishHtml：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const files = readdirSync(discoverDir)
  .filter((name) => name.endsWith(".html"))
  .sort();
if (files.length === 0) {
  console.error(`${discoverDir} 下没有 .html 种子文件`);
  runtime.cleanup();
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const slug = file.replace(/\.html$/i, "");
  try {
    const html = readFileSync(join(discoverDir, file), "utf8");
    const title = extractTitle(html, slug);
    const description = extractDescription(html);
    const collections = readManifest(html, slug);
    const initialData = readInitialData(join(discoverDir, `${slug}.json`), slug, collections);
    const composed = runtime.composePublishHtml(html, slug);
    const payload = {
      workspaceId: "seed",
      projectId: `seed-${slug}`,
      title,
      description,
      html: composed,
      version: 1,
      manifest: { collections },
      initialData,
      resetData: true,
    };
    const bytes = Buffer.byteLength(composed, "utf8");
    const rowCount = Object.values(initialData).reduce((total, rows) => total + rows.length, 0);
    const summary = `${Object.keys(collections).join(", ") || "无集合"} · initialData ${rowCount} 行`;

    if (dryRun) {
      console.log(`· ${slug} · ${title} · ${bytes} bytes · ${summary}`);
      continue;
    }

    let response;
    try {
      response = await fetch(`${baseUrl}/v1/releases/${encodeURIComponent(slug)}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "X-Seed-Token": adminToken,
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      failed = true;
      console.error(`✗ ${slug} · 请求失败：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const body = await response.json().catch(() => null);
    if (response.ok) {
      console.log(`✓ ${slug} · ${title} · ${bytes} bytes · ${summary}`);
    } else {
      failed = true;
      const detail = body && typeof body === "object" && body.error
        ? `${body.error.code ?? "ERROR"}: ${body.error.message ?? ""}`
        : `HTTP ${response.status}`;
      console.error(`✗ ${slug} · ${detail}`);
    }
  } catch (error) {
    failed = true;
    console.error(`✗ ${slug} · ${error instanceof Error ? error.message : String(error)}`);
  }
}

runtime.cleanup();
process.exit(failed ? 1 : 0);
