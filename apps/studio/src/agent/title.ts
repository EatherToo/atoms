import type { ModelAdapter } from "@atoms/agent-loop";
import type { ModelSetting } from "../store/types";
import { getProject, renameProject } from "../store/projectStore";
import { listMessages } from "../store/messageStore";
import { readModelConfig } from "../store/settingsStore";
import { getDraftVersion } from "../store/versionStore";
import { UNTITLED_PROJECT_NAME, titleFromPrompt } from "../lib/format";
import { buildProvider } from "./provider";

export interface GenerateProjectNameInput {
  config: ModelSetting;
  prompt: string;
  pageTitle?: string;
  signal?: AbortSignal;
  /** Test seam; production builds a provider from the saved model setting. */
  adapter?: ModelAdapter;
}

const NAME_SYSTEM_PROMPT = [
  "你是应用命名助手。根据用户需求和页面标题，为这个应用起一个自然、简洁的名称。",
  "要求：2–10 个字（使用与用户需求相同的语言），只输出名称本身，",
  "不要引号、书名号、句号，不要解释，不要 Markdown。",
].join("");

export function cleanGeneratedTitle(raw: string): string | undefined {
  const firstLine =
    raw
      .replace(/^```[^\n]*\n?/g, "")
      .replace(/```$/g, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  const cleaned = firstLine
    .replace(/^(?:项目|应用|页面)?(?:名称|标题|名字)\s*[:：]\s*/i, "")
    .replace(/^[#>*\-\d.、\s]+/, "")
    .replace(/^[「『"'“”‘’《【[(（]+|[」』"'“”‘’》】\])）]+$/g, "")
    .replace(/[。.!！?？]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 24).trim() || undefined;
}

export function pageTitleFromHtml(html: string): string {
  const decode = (value: string) =>
    value
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (title?.[1]) return decode(title[1]).slice(0, 160);
  const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return heading?.[1] ? decode(heading[1]).slice(0, 160) : "";
}

/**
 * Ask the configured model for a concise project name. Naming is best-effort:
 * a failed request must never interrupt or roll back the actual build.
 */
export async function generateProjectName(input: GenerateProjectNameInput): Promise<string | undefined> {
  const prompt = input.prompt.trim().slice(0, 2000);
  const pageTitle = (input.pageTitle ?? "").trim().slice(0, 160);
  if (!prompt && !pageTitle) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  const adapter = input.adapter ?? buildProvider(input.config);
  let text = "";
  try {
    for await (const event of adapter.stream(
      {
        model: input.config.model,
        messages: [
          { role: "system", content: NAME_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              prompt ? `用户需求：\n${prompt}` : "",
              pageTitle ? `页面标题：${pageTitle}` : "",
              "请只输出一个项目名称。",
            ]
              .filter(Boolean)
              .join("\n\n"),
          },
        ],
        tools: [],
        maxOutputTokens: 512,
        purpose: "auxiliary",
      },
      signal,
    )) {
      if (event.type === "text") text += event.delta;
      if (event.type === "error") return undefined;
      if (event.type === "finish") break;
      if (text.length > 1000) break;
    }
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
  return cleanGeneratedTitle(text);
}

const naming = new Set<string>();

/**
 * Name projects created from the Home prompt. Only the placeholder and the
 * legacy truncated-prompt name are eligible; a user-chosen name is never touched.
 */
export async function autoNameProject(
  projectId: string,
  options: { adapter?: ModelAdapter } = {},
): Promise<string | undefined> {
  if (naming.has(projectId)) return undefined;
  naming.add(projectId);
  try {
    const project = await getProject(projectId);
    if (!project) return undefined;
    const messages = await listMessages(projectId);
    const firstPrompt = messages.find((message) => message.role === "user" && !message.queued && message.text.trim())?.text.trim() ?? "";
    const legacyName = firstPrompt ? titleFromPrompt(firstPrompt) : undefined;
    if (project.name !== UNTITLED_PROJECT_NAME && project.name !== legacyName) return undefined;
    const config = await readModelConfig();
    if (!config) return undefined;
    const draft = await getDraftVersion(projectId);
    const name = await generateProjectName({
      config,
      prompt: firstPrompt,
      pageTitle: draft ? pageTitleFromHtml(draft.html) : "",
      ...(options.adapter ? { adapter: options.adapter } : {}),
    });
    if (!name) return undefined;
    const latest = await getProject(projectId);
    if (!latest || (latest.name !== UNTITLED_PROJECT_NAME && latest.name !== legacyName)) return undefined;
    await renameProject(projectId, name);
    return name;
  } finally {
    naming.delete(projectId);
  }
}
