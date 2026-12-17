import {
  applyPatches,
  classify,
  droppedFidsOf,
  extractHtml,
  extractMeta,
  normalizeManifest,
  parsePatches,
  postProcess,
  staticScan,
  validateHtml,
  validateTargetedPatch,
} from "@atoms/design-patch";
import type { AtomsPatch, VersionMeta } from "@atoms/design-patch";
import type { MessageError, VersionSource } from "../store/types";
import type { PromptMode } from "./prompt";

export {
  applyL1Patch,
  applyPatches,
  buildElementMap,
  classify,
  extractHtml,
  extractMeta,
  normalizeManifest,
  parsePatches,
  postProcess,
  scanFids,
  staticScan,
  subtreeFids,
  validateHtml,
  validateTargetedPatch,
} from "@atoms/design-patch";
export type { CollectionSpec, ScanWarning, VersionMeta } from "@atoms/design-patch";

export interface ArtifactInput {
  text: string;
  baseHtml: string | null;
  mode: PromptMode;
  targetFids?: string[];
  /** Label override, e.g. L2's `AI 编辑 · button`. */
  label?: string;
  /** Ask the model once more after an invalid output. */
  retry?: (fixInstruction: string) => Promise<string>;
}

export type ArtifactResult =
  | { ok: true; kind: "none" }
  | {
      ok: true;
      kind: "html";
      html: string;
      meta: VersionMeta;
      label: string;
      source: VersionSource;
    }
  | { ok: false; error: MessageError };

const MISSING_FIX =
  "上一次输出里没有完整的 HTML 代码块，也没有 <atoms-patch> 块。请只输出一个完整 ```html 代码块，或一个 <atoms-patch> 块";

interface AttemptFailure {
  ok: false;
  error: MessageError;
  fix: string;
}

type AttemptResult = Exclude<ArtifactResult, { ok: false }> | AttemptFailure;

function defaultLabel(input: ArtifactInput): string {
  if (input.mode === "l2") return "AI 编辑";
  return input.baseHtml === null ? "生成" : "AI 修改";
}

function sourceOf(input: ArtifactInput): VersionSource {
  if (input.mode === "l2") return "l2";
  return input.baseHtml === null ? "generate" : "chat";
}

function failAttempt(reason: string, fix: string, code = "ARTIFACT_INVALID"): AttemptFailure {
  return { ok: false, error: { code, message: reason }, fix };
}

function validateFix(reason: string, targetFids: string[]): string {
  const targets = targetFids.join(", ");
  return `上一次修改未通过校验：${reason}。请重新输出 <atoms-patch>，只改 fid=${targets} 相关部分，保留其它所有 data-fid`;
}

function connectorBoundaryIssue(html: string): string | undefined {
  if (/\batoms\s*(?:\?\.|\.)\s*(?:connectors?|ai|llm|models?|chat)\b/i.test(html)) {
    return "生成的应用使用了不存在的 atoms.connector / atoms.ai 接口";
  }
  return undefined;
}

function connectorBoundaryFix(reason: string): string {
  return `${reason}。生成的应用不能访问 Studio 的模型设置、Connector 或 API Key，也不能在运行时调用大模型。请删除这些探测和提示，把聊天改成纯本地规则/剧本演示，并在说明中明确这一点。`;
}

function attemptFromHtml(html: string, input: ArtifactInput): AttemptResult {
  const rawValidation = validateHtml(html);
  if (!rawValidation.ok) {
    return failAttempt(
      `HTML 校验失败：${rawValidation.reason}`,
      `上一次输出的 HTML 未通过校验：${rawValidation.reason}。请重新输出完整的 \`\`\`html 代码块，确保包含 <html> 与 </html>。`,
    );
  }
  const processed = postProcess(html);
  const finalValidation = validateHtml(processed.html);
  if (!finalValidation.ok) {
    return failAttempt(
      `HTML 校验失败：${finalValidation.reason}`,
      `上一次输出的 HTML 未通过校验：${finalValidation.reason}。请重新输出完整的 \`\`\`html 代码块。`,
    );
  }
  const connectorIssue = connectorBoundaryIssue(processed.html);
  if (connectorIssue) return failAttempt(connectorIssue, connectorBoundaryFix(connectorIssue));
  if (input.mode === "l2" && input.baseHtml !== null) {
    const targeted = validateTargetedPatch(input.baseHtml, processed.html, input.targetFids ?? []);
    if (!targeted.ok) {
      const reason = targeted.reason;
      return failAttempt(reason, validateFix(reason, input.targetFids ?? []));
    }
  }
  const meta = extractMeta(processed.html, {
    path: "generate",
    ...(processed.notes.length === 0 ? {} : { notes: processed.notes }),
  });
  return {
    ok: true,
    kind: "html",
    html: processed.html,
    meta,
    label: input.label ?? defaultLabel(input),
    source: sourceOf(input),
  };
}

function attemptFromPatches(
  patches: AtomsPatch[],
  input: ArtifactInput,
  baseHtml: string,
): AttemptResult {
  let applied: { html: string; applied: number };
  try {
    applied = applyPatches(baseHtml, patches);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "patch 无法应用";
    return failAttempt(reason, validateFix(reason, input.targetFids ?? patches.map((patch) => patch.fid)));
  }
  const rawValidation = validateHtml(applied.html);
  if (!rawValidation.ok) {
    return failAttempt(
      `HTML 校验失败：${rawValidation.reason}`,
      `上一次修改未通过校验：${rawValidation.reason}。请重新输出 <atoms-patch>，只改 fid=${(input.targetFids ?? patches.map((patch) => patch.fid)).join(", ")} 相关部分，保留其它所有 data-fid`,
    );
  }
  const targetFids = input.targetFids ?? [...new Set(patches.map((patch) => patch.fid))];
  const processed = postProcess(applied.html);
  const finalValidation = validateHtml(processed.html);
  if (!finalValidation.ok) {
    return failAttempt(
      `HTML 校验失败：${finalValidation.reason}`,
      `上一次修改未通过校验：${finalValidation.reason}。请重新输出 <atoms-patch>，只改 fid=${targetFids.join(", ")} 相关部分，保留其它所有 data-fid`,
    );
  }
  const connectorIssue = connectorBoundaryIssue(processed.html);
  if (connectorIssue) return failAttempt(connectorIssue, connectorBoundaryFix(connectorIssue));
  const targeted = validateTargetedPatch(baseHtml, processed.html, targetFids, {
    droppedFids: droppedFidsOf(patches),
  });
  if (!targeted.ok) {
    const reason = targeted.reason;
    return failAttempt(reason, validateFix(reason, targetFids));
  }
  const noteList = patches.map((patch) => patch.note).filter((note): note is string => typeof note === "string" && note.length > 0);
  const meta = extractMeta(processed.html, {
    path: "patch",
    ...(noteList.length === 0 ? {} : { patchNotes: noteList }),
    ...(processed.notes.length === 0 ? {} : { notes: processed.notes }),
  });
  return {
    ok: true,
    kind: "html",
    html: processed.html,
    meta,
    label: input.label ?? defaultLabel(input),
    source: sourceOf(input),
  };
}

function attempt(text: string, input: ArtifactInput): AttemptResult {
  const kind = classify(text);
  if (kind === "none") return failAttempt("模型输出里没有可用的 HTML 或 patch", MISSING_FIX, "ARTIFACT_MISSING");
  if (kind === "patch") {
    const patches = parsePatches(text);
    if (patches && input.baseHtml !== null) return attemptFromPatches(patches, input, input.baseHtml);
    if (patches && input.baseHtml === null) {
      const html = extractHtml(text);
      if (html !== null) return attemptFromHtml(html, input);
      return failAttempt(
        "首轮生成只能输出完整 HTML，不能使用 patch",
        "当前没有可修改的 HTML。请输出一个完整的 ```html 代码块（不要使用 <atoms-patch>）。",
      );
    }
  }
  const html = extractHtml(text);
  if (html === null) return failAttempt("模型输出里没有完整的 HTML 代码块", MISSING_FIX);
  return attemptFromHtml(html, input);
}

function toFailure(result: AttemptFailure): { ok: false; error: MessageError } {
  return { ok: false, error: { ...result.error, hint: result.error.hint ?? result.fix } };
}

/**
 * Artifact pipeline (05 §2/§7): classify → extract → validate → post-process →
 * meta → targeted validation. One retry is allowed; failure keeps the old version.
 */
export async function processArtifact(input: ArtifactInput): Promise<ArtifactResult> {
  if (input.mode === "plan") return { ok: true, kind: "none" };
  const first = attempt(input.text, input);
  if (first.ok) return first;
  if (!input.retry) return toFailure(first);
  let retryText: string;
  try {
    retryText = await input.retry(first.fix);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "ARTIFACT_RETRY_FAILED",
        message: error instanceof Error ? error.message : "重试请求失败",
      },
    };
  }
  const second = attempt(retryText, input);
  return second.ok ? second : toFailure(second);
}
