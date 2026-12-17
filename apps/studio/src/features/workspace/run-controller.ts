import { buildMcpAgentTools } from "../../agent/mcp-tools";
import { processArtifact } from "../../agent/artifact";
import { runAgent, type ArtifactProcessor, type RunResult } from "../../agent/runner";
import { autoNameProject } from "../../agent/title";
import type { PromptMode } from "../../agent/prompt";
import { appendMessage, dequeueMessage, removeQueued } from "../../store/messageStore";
import { readMcpServers } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import type { MessageImage } from "../../store/types";
import { useRunViewStore } from "./run-store";

const controllers = new Map<string, AbortController>();

interface PendingPrompt {
  text: string;
  mode: "build" | "plan";
  images?: MessageImage[];
}

const pendingPrompts = new Map<string, PendingPrompt>();

export function setPendingPrompt(
  projectId: string,
  text: string,
  mode: "build" | "plan" = "build",
  images?: MessageImage[],
): void {
  pendingPrompts.set(projectId, { text, mode, ...(images && images.length > 0 ? { images } : {}) });
}

export function takePendingPrompt(projectId: string): PendingPrompt | undefined {
  const pending = pendingPrompts.get(projectId);
  pendingPrompts.delete(projectId);
  return pending;
}

export function isProjectRunning(projectId: string): boolean {
  return controllers.has(projectId);
}

export interface ProjectRunOptions {
  projectId: string;
  text: string;
  mode: PromptMode;
  targetFids?: string[];
  label?: string;
  images?: MessageImage[];
  onFinish?: (result: RunResult) => void;
}

const artifactProcessor: ArtifactProcessor = async (input) => {
  return processArtifact({
    text: input.text,
    baseHtml: input.baseHtml,
    mode: input.mode,
    ...(input.targetFids === undefined ? {} : { targetFids: input.targetFids }),
    ...(input.label === undefined ? {} : { label: input.label }),
  });
};

/** One run per project: runner enforces the same guard; the UI store blocks parallel builds. */
export async function startProjectRun(options: ProjectRunOptions): Promise<RunResult> {
  const { projectId, text } = options;
  const ui = useUiStore.getState();
  if (!ui.startBuild()) {
    return { ok: false, error: { code: "BUSY", message: "正在生成中，请稍候" } };
  }
  const controller = new AbortController();
  controllers.set(projectId, controller);
  useRunViewStore.getState().begin({
    projectId,
    text,
    mode: options.mode,
    steps: [],
    streamText: "",
    reasoningText: "",
    streamingTools: [],
    startedAt: Date.now(),
  });

  let result: RunResult = { ok: false, error: { code: "RUN_FAILED", message: "生成失败" } };
  try {
    const tools = options.mode === "l2" ? [] : buildMcpAgentTools(await readMcpServers());
    result = await runAgent(
      {
        projectId,
        text,
        mode: options.mode,
        ...(options.targetFids === undefined ? {} : { targetFids: options.targetFids }),
        ...(options.label === undefined ? {} : { label: options.label }),
        ...(options.images && options.images.length > 0 ? { images: options.images } : {}),
      },
      {
        artifact: artifactProcessor,
        tools,
        signal: controller.signal,
        onSteps: (steps) => useRunViewStore.getState().setSteps(projectId, steps),
        onDelta: (delta) => useRunViewStore.getState().appendStream(projectId, delta),
        onReasoning: (delta) => useRunViewStore.getState().appendReasoning(projectId, delta),
        onToolDraftStart: (id, name) => useRunViewStore.getState().startToolDraft(projectId, id, name),
        onToolDraftDelta: (id, delta) =>
          useRunViewStore.getState().appendToolDraftArgs(projectId, id, delta),
        onToolDraftClear: () => useRunViewStore.getState().clearToolDrafts(projectId),
      },
    );
  } catch (error) {
    result = {
      ok: false,
      error: {
        code: "RUN_FAILED",
        message: error instanceof Error ? error.message : "生成失败",
      },
    };
  } finally {
    controllers.delete(projectId);
    useUiStore.getState().finishBuild(result?.ok ? "success" : "error");
    useRunViewStore.getState().clear(projectId);
  }

  options.onFinish?.(result);
  if (result.ok) void autoNameProject(projectId);
  if (!result.aborted) await drainProjectQueue(projectId);
  return result;
}

export function stopProjectRun(projectId: string): void {
  controllers.get(projectId)?.abort();
}

export async function queueProjectMessage(
  projectId: string,
  text: string,
  images?: MessageImage[],
): Promise<boolean> {
  try {
    await appendMessage({
      projectId,
      role: "user",
      text,
      queued: true,
      ...(images && images.length > 0 ? { images } : {}),
    });
    return true;
  } catch (error) {
    useUiStore.getState().pushToast({
      message: error instanceof Error ? error.message : "排队失败",
    });
    return false;
  }
}

/** Pop the oldest queued message and run it after the current run has settled. */
export async function drainProjectQueue(projectId: string): Promise<void> {
  if (controllers.has(projectId)) return;
  const next = await dequeueMessage(projectId);
  if (!next) return;
  await removeQueued(next.id);
  await startProjectRun({
    projectId,
    text: next.text,
    mode: "build",
    ...(next.images && next.images.length > 0 ? { images: next.images } : {}),
  });
}

export async function resumeQueuedRun(projectId: string): Promise<void> {
  if (controllers.has(projectId)) return;
  await drainProjectQueue(projectId);
}
