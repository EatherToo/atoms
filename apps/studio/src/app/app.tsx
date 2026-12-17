import { BrowserRouter, Link, Route, Routes } from "react-router";
import { AppShell } from "./app-shell";
import { GlobalModals } from "./global-modals";
import { ToastHost } from "./toast-host";
import { HomePage } from "../pages/home-page";
import { ProjectsPage } from "../pages/projects-page";
import { TemplatesPage } from "../pages/templates-page";
import { DiscoverPage } from "../pages/discover-page";
import { WorkspacePage } from "../pages/workspace-page";
import { FullPreviewPage } from "../pages/full-preview-page";

function NotFoundPage() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-20 text-[13px] text-ink-2">
      <p className="text-[16px] font-semibold text-ink">这页不存在</p>
      <p className="text-ink-3">链接可能已失效或输入有误。</p>
      <Link to="/" className="rounded-button border border-line bg-panel px-3 py-1.5 text-[12px]">
        回到 Home
      </Link>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/discover" element={<DiscoverPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route path="/p/:projectId" element={<WorkspacePage />} />
        <Route path="/p/:projectId/preview" element={<FullPreviewPage />} />
      </Routes>
      <GlobalModals />
      <ToastHost />
    </BrowserRouter>
  );
}
