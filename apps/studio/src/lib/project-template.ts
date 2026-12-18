import { AtomsError } from "./errors";
import type { ProjectTemplate } from "../store/types";
import { sourceEntries } from "./project-files";

const modules = import.meta.glob<string>([
  "../../../../templates/{frontend,fullstack}/**/*.{json,jsonc,ts,tsx,css,html,md,yaml,sql}",
  "!../../../../templates/**/{node_modules,dist,.wrangler,coverage,.git}/**",
], { query: "?raw", import: "default" });

export async function loadProjectTemplate(template: ProjectTemplate): Promise<Record<string, string>> {
  const prefix = `../../../../templates/${template}/`;
  const files = Object.entries(modules).filter(([path]) => path.startsWith(prefix));
  if (!files.length) throw new AtomsError("TEMPLATE_NOT_FOUND", `找不到模板：${template}`);
  const loaded = await Promise.all(files.map(async ([path, load]) => [path.slice(prefix.length), await load()] as const));
  return Object.fromEntries(sourceEntries(Object.fromEntries(loaded)));
}
