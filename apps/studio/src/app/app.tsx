import { useEffect, useRef } from "react";
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate } from "react-router";
import { AppShell } from "./app-shell";
import { GlobalModals } from "./global-modals";
import { ToastHost } from "./toast-host";
import { HomePage } from "../pages/home-page";
import { ProjectsPage } from "../pages/projects-page";
import { TemplatesPage } from "../pages/templates-page";
import { DiscoverPage } from "../pages/discover-page";
import { WorkspacePage } from "../pages/workspace-page";
import { FullPreviewPage } from "../pages/full-preview-page";
import { readPublishKeyFromUrl, stripPublishKeyFromUrl } from "../lib/publish-key-link";
import { writePublishKey } from "../store/settingsStore";
import { useUiStore } from "../store/uiStore";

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

/** Save publishKey carried by a shared Studio link, then remove it from the address bar. */
function PublishKeyLinkLoader() {
  const location = useLocation();
  const navigate = useNavigate();
  const handled = useRef<string | null>(null);

  useEffect(() => {
    const href = window.location.href;
    const key = readPublishKeyFromUrl(href);
    if (!key || handled.current === href) return;
    handled.current = href;
    void writePublishKey(key)
      .then(() => {
        const cleaned = new URL(stripPublishKeyFromUrl(href));
        navigate({ pathname: cleaned.pathname, search: cleaned.search, hash: cleaned.hash }, { replace: true });
        useUiStore.getState().pushToast({ message: "已从链接保存发布许可码" });
      })
      .catch((error: unknown) => {
        handled.current = null;
        useUiStore.getState().pushToast({
          message: error instanceof Error ? `发布许可码保存失败：${error.message}` : "发布许可码保存失败",
        });
      });
  }, [location.pathname, location.search, location.hash, navigate]);

  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PublishKeyLinkLoader />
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
