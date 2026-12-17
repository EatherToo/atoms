import { useNavigate, Link } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal, Upload } from "lucide-react";
import { listProjects, duplicateProject, deleteProject } from "../store/projectStore";
import { exportProject } from "../store/exportImport";
import { useUiStore } from "../store/uiStore";
import { copyText, downloadText, pickFile } from "../lib/download";
import { relativeTime } from "../lib/format";
import { publishedUrl } from "../lib/env";
import { importProjectFromFile, projectExportFileName } from "../features/projects/project-io";
import type { Project } from "../store/types";

function itemClass() {
  return "cursor-pointer rounded-button px-3 py-1.5 text-[12.5px] text-ink-2 outline-none data-[highlighted]:bg-line-soft";
}

function exportJson(project: Project) {
  void exportProject(project.id).then((data) => {
    downloadText(projectExportFileName(project.name), JSON.stringify(data, null, 2), "application/json;charset=utf-8");
  });
}

function ProjectCard({ project }: { project: Project }) {
  const navigate = useNavigate();
  const published = Boolean(project.publishedSlug);
  return (
    <div className="group relative overflow-hidden rounded-card border border-line bg-panel shadow-card transition hover:-translate-y-0.5 hover:shadow-dialog">
      <button
        type="button"
        onClick={() => navigate(`/p/${project.id}`)}
        className="block w-full text-left"
        aria-label={`打开项目 ${project.name}`}
      >
        <div
          className="flex h-[124px] items-end p-4"
          style={{ background: `linear-gradient(135deg, ${project.accent}1f, ${project.accent}55)` }}
        >
          <span className="line-clamp-2 text-[18px] font-semibold tracking-tight">{project.name}</span>
        </div>
        <div className="flex items-center gap-2 px-4 py-3">
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] ${
              published ? "bg-ok/10 text-ok" : "bg-line-soft text-ink-3"
            }`}
          >
            {published ? "已上线" : "草稿"}
          </span>
          <span className="text-[11.5px] text-ink-3">更新于 {relativeTime(project.updatedAt)}</span>
        </div>
      </button>
      <div className="absolute right-2 top-2">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={`项目 ${project.name} 的更多操作`}
              className="grid h-7 w-7 place-items-center rounded-button bg-panel/90 text-ink-2 opacity-100 shadow-card hover:bg-panel"
            >
              <MoreHorizontal size={15} strokeWidth={1.75} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              className="z-50 min-w-[170px] rounded-card border border-line bg-panel p-1 shadow-dialog"
            >
              <DropdownMenu.Item className={itemClass()} onSelect={() => navigate(`/p/${project.id}`)}>
                打开
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={itemClass()}
                onSelect={() => {
                  void duplicateProject(project.id).then((copy) => {
                    if (!copy) return;
                    useUiStore.getState().pushToast({ message: "已复制项目" });
                    navigate(`/p/${copy.id}`);
                  });
                }}
              >
                复制项目
              </DropdownMenu.Item>
              {project.publishedSlug ? (
                <DropdownMenu.Item
                  className={itemClass()}
                  onSelect={() => {
                    void copyText(publishedUrl(project.publishedSlug!)).then(() =>
                      useUiStore.getState().pushToast({ message: "已复制线上链接" }),
                    );
                  }}
                >
                  复制线上链接
                </DropdownMenu.Item>
              ) : null}
              <DropdownMenu.Item className={itemClass()} onSelect={() => exportJson(project)}>
                导出项目 JSON
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-line-soft" />
              <DropdownMenu.Item
                className={`${itemClass()} text-danger`}
                onSelect={() => {
                  if (!window.confirm(`删除项目「${project.name}」及其全部版本与消息？`)) return;
                  void deleteProject(project.id).then(() => useUiStore.getState().pushToast({ message: "已删除项目" }));
                }}
              >
                删除
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </div>
  );
}

export function ProjectsPage() {
  const navigate = useNavigate();
  const projects = useLiveQuery(() => listProjects(), []) ?? [];

  const onImport = async () => {
    const file = await pickFile(".json,application/json");
    if (!file) return;
    try {
      const project = await importProjectFromFile(file);
      if (project) navigate(`/p/${project.id}`);
    } catch (error) {
      useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "导入失败" });
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1100px] px-6 py-8">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight">Projects</h1>
          <p className="mt-0.5 text-[12.5px] text-ink-3">{projects.length} 个项目</p>
        </div>
        <button
          type="button"
          onClick={() => void onImport()}
          className="inline-flex h-8 items-center gap-1.5 rounded-button border border-line bg-panel px-3 text-[12px] text-ink-2 hover:bg-line-soft"
        >
          <Upload size={13} strokeWidth={1.75} /> 导入项目
        </button>
      </div>
      {projects.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-panel px-6 py-16 text-center">
          <p className="text-[14px] font-medium">还没有项目</p>
          <p className="text-[12.5px] text-ink-3">从 Home 描述一个想法，或从 Templates 选一个模板开始。</p>
          <Link to="/" className="rounded-button bg-ink px-3 py-1.5 text-[12px] text-white">
            去 Home 开始
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </div>
      )}
    </div>
  );
}
