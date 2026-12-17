// 部署顺序固定：remote migrate → publish → mcp-demo → studio 构建 → studio；失败即停。
// 用法：node scripts/deploy.mjs [--dry-run]
// wrangler 通过 `npx wrangler` 调用（各子包已装 wrangler 4，npx 直接命中本地二进制）。
import { spawnSync } from "node:child_process";

const dryRun = process.argv.includes("--dry-run");

const wrangler = (...args) => ({ command: "npx", args: ["wrangler", ...args] });

const steps = [
  { cwd: "workers/publish", ...wrangler("d1", "migrations", "apply", "atoms-db", "--remote") },
  { cwd: "workers/publish", ...wrangler("deploy") },
  { cwd: "workers/mcp-demo", ...wrangler("deploy") },
  { cwd: "apps/studio", command: "pnpm", args: ["build"] },
  { cwd: "apps/studio", ...wrangler("deploy") },
];

for (const step of steps) {
  const line = [step.command, ...step.args].join(" ");
  if (dryRun) {
    console.log(`[dry-run] (${step.cwd}) ${line}`);
    continue;
  }
  console.log(`▶ (${step.cwd}) ${line}`);
  const result = spawnSync(step.command, step.args, { cwd: step.cwd, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`✗ 失败：${line}（退出码 ${result.status ?? "未知"}）`);
    process.exit(result.status ?? 1);
  }
}

if (!dryRun) console.log("✓ 部署完成。首次部署后执行 pnpm seed 写入 Discover 种子。");
