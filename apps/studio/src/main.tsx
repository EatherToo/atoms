import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

// 骨架入口：路由与页面按 docs/技术方案/11-工作台界面与交互规格.md 实现。
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="p-8 text-sm text-zinc-600">Atoms Studio · 骨架入口</main>
  </StrictMode>,
);
