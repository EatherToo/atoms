import { useEffect, useState } from "react";
import { NavLink, useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ChevronDown,
  CircleHelp,
  Compass,
  FolderKanban,
  Home,
  LayoutTemplate,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Settings,
} from "lucide-react";
import { relativeTime } from "../lib/format";
import {
  ensureWorkspace,
  readModelConfig,
  readSetting,
  readUiSettings,
  updateUiSettings,
  updateWorkspaceName,
} from "../store/settingsStore";
import { listProjects } from "../store/projectStore";
import { useUiStore } from "../store/uiStore";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/projects", label: "Projects", icon: FolderKanban },
  { to: "/templates", label: "Templates", icon: LayoutTemplate },
  { to: "/discover", label: "Discover", icon: Compass },
] as const;

export function Sidebar() {
  const navigate = useNavigate();
  const ui = useLiveQuery(() => readUiSettings(), []);
  const workspace = useLiveQuery(() => readSetting("workspace"), []);
  const model = useLiveQuery(() => readModelConfig(), []);
  const projects = useLiveQuery(() => listProjects(), []) ?? [];
  const collapsed = ui?.sidebarCollapsed ?? false;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    void ensureWorkspace();
  }, []);

  const toggle = () => {
    void updateUiSettings({ sidebarCollapsed: !collapsed });
  };

  const commitName = async () => {
    const trimmed = name.trim();
    if (trimmed) await updateWorkspaceName(trimmed);
    setEditing(false);
  };

  if (collapsed) {
    return (
      <aside className="flex w-14 shrink-0 flex-col items-center border-r border-line bg-sidebar py-3">
        <button
          type="button"
          aria-label="展开侧栏"
          title="展开侧栏"
          onClick={toggle}
          className="mb-4 grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
        >
          <PanelLeftOpen size={16} strokeWidth={1.75} />
        </button>
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={"end" in item ? item.end : false}
            title={item.label}
            aria-label={item.label}
            className={({ isActive }) =>
              `mb-1 grid h-9 w-9 place-items-center rounded-button ${
                isActive ? "border border-line bg-panel shadow-card text-brand" : "text-ink-2 hover:bg-line-soft"
              }`
            }
          >
            <item.icon size={16} strokeWidth={1.75} />
          </NavLink>
        ))}
        <NavLink
          to="/?modal=connectors"
          title="Connectors"
          aria-label="Connectors"
          className="mb-1 grid h-9 w-9 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
        >
          <Plug size={16} strokeWidth={1.75} />
        </NavLink>
        <div className="mt-auto flex flex-col items-center gap-2">
          <button
            type="button"
            aria-label="打开模型设置"
            title="设置"
            onClick={() => useUiStore.getState().openModal("model")}
            className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <Settings size={16} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="帮助"
            title="使用说明见 README.md"
            className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <CircleHelp size={16} strokeWidth={1.75} />
          </button>
        </div>
      </aside>
    );
  }

  const recent = projects.slice(0, 5);

  return (
    <aside className="flex w-[220px] shrink-0 flex-col border-r border-line bg-sidebar px-3 py-3">
      <div className="mb-3 flex items-center gap-2 rounded-card border border-line bg-panel px-2.5 py-2 shadow-card">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-button bg-brand text-sm font-semibold text-white">
          {(workspace?.name ?? "我").slice(0, 1)}
        </div>
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void commitName()}
              onKeyDown={(event) => {
                if (event.key === "Enter") void commitName();
                if (event.key === "Escape") setEditing(false);
              }}
              aria-label="工作区名称"
              className="w-full rounded border border-line px-1 text-[13px] font-medium"
            />
          ) : (
            <button
              type="button"
              title="点击重命名工作区"
              onClick={() => {
                setName(workspace?.name ?? "我的工作区");
                setEditing(true);
              }}
              className="flex w-full items-center justify-between gap-1 text-left text-[13px] font-medium"
            >
              <span className="truncate">{workspace?.name ?? "我的工作区"}</span>
              <ChevronDown size={12} strokeWidth={1.75} />
            </button>
          )}
          <div className="text-[11px] text-ink-3">本地工作区</div>
        </div>
      </div>

      <nav aria-label="主导航" className="space-y-0.5">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={"end" in item ? item.end : false}
            className={({ isActive }) =>
              `flex items-center gap-2 rounded-button px-2.5 py-1.5 text-[13px] ${
                isActive
                  ? "border border-line bg-panel font-medium text-ink shadow-card"
                  : "text-ink-2 hover:bg-line-soft"
              }`
            }
          >
            <item.icon size={16} strokeWidth={1.75} />
            {item.label}
          </NavLink>
        ))}
        <button
          type="button"
          onClick={() => useUiStore.getState().openModal("connectors")}
          className="flex w-full items-center gap-2 rounded-button px-2.5 py-1.5 text-left text-[13px] text-ink-2 hover:bg-line-soft"
        >
          <Plug size={16} strokeWidth={1.75} />
          Connectors
        </button>
      </nav>

      <div className="mt-5 min-h-0 flex-1 overflow-auto">
        <div className="mb-1 px-2 text-[11px] uppercase tracking-wide text-ink-3">最近</div>
        {recent.length === 0 ? (
          <p className="px-2 text-[12px] leading-relaxed text-ink-3">还没有项目，从 Home 开始吧</p>
        ) : (
          <ul className="space-y-0.5">
            {recent.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/p/${project.id}`)}
                  className="flex w-full items-center gap-1.5 rounded-button px-2 py-1.5 text-left hover:bg-line-soft"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: project.accent }}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{project.name}</span>
                  <span className="shrink-0 text-[11px] text-ink-3">{relativeTime(project.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mb-2 rounded-card border border-line bg-panel p-2.5 shadow-card">
        {model ? (
          <p className="text-[12px] leading-relaxed text-ink-2">小提示：在 Preview 里点选任意元素即可直接修改</p>
        ) : (
          <button
            type="button"
            onClick={() => useUiStore.getState().openModal("model")}
            className="w-full text-left text-[12px] font-medium text-brand"
          >
            连接模型开始生成 →
          </button>
        )}
      </div>

      <div className="flex items-center justify-between px-1">
        <button
          type="button"
          aria-label="收起侧栏"
          title="收起侧栏"
          onClick={toggle}
          className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
        >
          <PanelLeftClose size={16} strokeWidth={1.75} />
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="打开模型设置"
            title="设置"
            onClick={() => useUiStore.getState().openModal("model")}
            className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <Settings size={16} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            aria-label="帮助"
            title="使用说明见 README.md"
            className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
          >
            <CircleHelp size={16} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </aside>
  );
}
