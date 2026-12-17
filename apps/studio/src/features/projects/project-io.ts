import { importProject, ProjectImportConflictError } from "../../store/exportImport";
import type { ProjectExport } from "../../store/types";
import type { Project } from "../../store/types";

export async function readProjectFile(file: File): Promise<ProjectExport> {
  const text = await file.text();
  return JSON.parse(text) as ProjectExport;
}

export async function importProjectFromFile(file: File): Promise<Project | undefined> {
  const data = await readProjectFile(file);
  try {
    return await importProject(data);
  } catch (error) {
    if (error instanceof ProjectImportConflictError) {
      if (typeof window !== "undefined" && window.confirm(`${error.message}\n\n是否作为副本导入（不接管线上）？`)) {
        return await importProject(data, { onSlugConflict: "copy" });
      }
      return undefined;
    }
    throw error;
  }
}

export function projectExportFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "project";
  return `${safe}.atoms.json`;
}
