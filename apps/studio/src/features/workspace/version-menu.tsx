import { useLiveQuery } from "dexie-react-hooks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { History } from "lucide-react";
import { relativeTime } from "../../lib/format";
import { listVersions, restoreVersion } from "../../store/versionStore";
import type { Project } from "../../store/types";
import { useUiStore } from "../../store/uiStore";

export function VersionMenu({ projectId, project }: { projectId: string; project: Project }) {
  const versions = useLiveQuery(() => listVersions(projectId, 10), [projectId]) ?? [];

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="版本历史"
          title="版本历史"
          className="grid h-8 w-8 place-items-center rounded-button text-ink-2 hover:bg-line-soft"
        >
          <History size={15} strokeWidth={1.75} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className="z-50 w-[280px] rounded-card border border-line bg-panel p-1 shadow-dialog"
        >
          <DropdownMenu.Label className="px-2 py-1 text-[11px] text-ink-3">版本历史（最近 10 个）</DropdownMenu.Label>
          {versions.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-ink-3">还没有版本</div>
          ) : (
            versions.map((version) => (
              <DropdownMenu.Item
                key={version.id}
                onSelect={() => {
                  if (version.n === project.draftVersion) return;
                  void restoreVersion(projectId, version.n).then((next) => {
                    useUiStore.getState().pushToast({ message: `已恢复并记录为 v${next.n}` });
                  });
                }}
                className="flex cursor-pointer items-start gap-2 rounded-button px-2 py-1.5 outline-none data-[highlighted]:bg-line-soft"
              >
                <span className="mt-0.5 text-[11px] text-ink-3">v{version.n}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-ink">{version.label}</span>
                  <span className="block text-[11px] text-ink-3">{relativeTime(version.createdAt)}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  {version.n === project.draftVersion ? (
                    <span className="rounded bg-brand-soft px-1 text-[10px] text-brand">当前草稿</span>
                  ) : null}
                  {version.n === project.publishedVersion ? (
                    <span className="rounded bg-ok/10 px-1 text-[10px] text-ok">已发布</span>
                  ) : null}
                </span>
              </DropdownMenu.Item>
            ))
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
