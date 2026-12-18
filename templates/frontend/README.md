# 应用构建 · 欢迎页模板

使用 Node 22.12+ 和 pnpm 10.26.0。在独立目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm dev
```

这是一个纯前端的起始页面。告诉左侧的构建 Agent 你想做什么，它会在这个模板之上生成并替换页面内容。关闭开发服务器后执行 `pnpm build`，把 `packages/web/dist` 发布到静态托管服务。无需后端。
