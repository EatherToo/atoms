// 把 seeds/discover/*.html 发布到 atoms-publish（workspaceId = seed）。
// 用法：PUBLISH_URL=http://localhost:8787 ADMIN_TOKEN=dev-admin-token node scripts/seed.mjs
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const baseUrl = (process.env.PUBLISH_URL ?? "http://localhost:8787").replace(/\/+$/, "");
const adminToken = process.env.ADMIN_TOKEN;
if (!adminToken) {
  console.error("缺少 ADMIN_TOKEN（本地为 .dev.vars 里的值，线上为 wrangler secret）");
  process.exit(1);
}

const dir = "seeds/discover";
const files = readdirSync(dir).filter((name) => name.endsWith(".html")).sort();
if (files.length === 0) {
  console.error(`${dir} 下没有 .html 种子文件`);
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const slug = file.replace(/\.html$/, "");
  const html = readFileSync(join(dir, file), "utf8");
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || slug;
  const response = await fetch(`${baseUrl}/v1/releases/${slug}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "X-Seed-Token": adminToken,
    },
    body: JSON.stringify({
      workspaceId: "seed",
      projectId: `seed-${slug}`,
      title,
      description: "",
      html,
      version: 1,
      manifest: { collections: {} },
    }),
  });
  const payload = await response.json().catch(() => null);
  if (response.ok) console.log(`✓ ${slug} · ${title}`);
  else {
    failed = true;
    console.error(`✗ ${slug} · HTTP ${response.status} · ${JSON.stringify(payload)}`);
  }
}

process.exit(failed ? 1 : 0);
