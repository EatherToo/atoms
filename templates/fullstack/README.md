# 共享任务清单

使用 Node 22.12+ 和 pnpm 10.26.0。在独立目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm dev
```

开发服务器在进程内运行 Hono 路由。预览记录保存在内存，重启服务器后会重置。验证本地 D1 时请先停止预览，执行 `pnpm migrate:local`，再用两个终端分别运行 `pnpm dev:worker` 和 `pnpm dev:web`。后者将 `/api` 转发到本机 8787 端口。

`pnpm build` 输出 `packages/web/dist` 和 `packages/api/dist/worker.js`，不会部署。独立部署时请创建自己的 D1，在 `packages/api/wrangler.jsonc` 中替换占位数据库 ID 和库名，绑定为 `DB`，应用 migrations 并部署 Worker。将同域 `/api/*` 转发到 Worker，其他路径交给静态前端。`GET /api/health` 检查数据库是否就绪。示例允许所有访问者增删改查任务，切勿存放敏感数据。
