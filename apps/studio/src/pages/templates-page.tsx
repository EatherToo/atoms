import { useState } from "react";
import { useNavigate } from "react-router";
import { BookOpen, Sparkles, Store, Wallet } from "lucide-react";
import { extractMeta } from "@atoms/design-patch";
import { TEMPLATES, type TemplateDef } from "../features/templates/seed";
import { createProject } from "../store/projectStore";
import { commitVersion } from "../store/versionStore";
import { putRecord } from "../store/appDataStore";
import { useUiStore } from "../store/uiStore";
import { newId } from "../lib/id";
import { nowIso } from "../lib/time";

const ICONS = { Store, BookOpen, Sparkles, Wallet } as const;

export function TemplatesPage() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);

  const useTemplate = async (template: TemplateDef) => {
    if (busy) return;
    setBusy(template.id);
    try {
      const project = await createProject({
        name: template.name,
        accent: extractMeta(template.html).accent,
        templateId: template.id,
      });
      await commitVersion({
        projectId: project.id,
        html: template.html,
        label: `模板 · ${template.name}`,
        source: "template",
        meta: extractMeta(template.html),
      });
      if (template.seedData) {
        const timestamp = nowIso();
        for (const [collection, rows] of Object.entries(template.seedData)) {
          for (const row of rows) {
            await putRecord({
              projectId: project.id,
              collection,
              id: newId(),
              data: JSON.stringify(row),
              createdAt: timestamp,
              updatedAt: timestamp,
            });
          }
        }
      }
      navigate(`/p/${project.id}`);
    } catch (error) {
      useUiStore.getState().pushToast({ message: error instanceof Error ? error.message : "创建模板项目失败" });
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[960px] px-6 py-8">
      <div className="mb-5">
        <h1 className="text-[20px] font-semibold tracking-tight">Templates</h1>
        <p className="mt-0.5 text-[12.5px] text-ink-3">从内置模板开始，0 token 创建可交互项目。</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {TEMPLATES.map((template) => {
          const Icon = ICONS[template.icon as keyof typeof ICONS] ?? Sparkles;
          return (
            <article key={template.id} className="flex flex-col rounded-card border border-line bg-panel p-4 shadow-card">
              <div className="mb-3 flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-card bg-brand-soft text-brand">
                  <Icon size={18} strokeWidth={1.75} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold">{template.name}</h2>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{template.description}</p>
                </div>
              </div>
              <div className="mt-auto flex items-center justify-between">
                <span className="text-[11px] text-ink-3">{template.id}</span>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void useTemplate(template)}
                  className="rounded-button bg-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
                >
                  {busy === template.id ? "创建中…" : "使用模板"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
