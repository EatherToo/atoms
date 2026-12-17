import { newId } from "../lib/id";
import type { Step, StepPhase } from "../store/types";

const PREVIEW_LIMIT = 200;

/**
 * 4 张阶段卡由管线事件驱动，不是模型输出（04 §5.2）：
 * ① 理解需求 → ② 规划页面与数据 → ③ 编写 HTML/CSS/JS → ④ 校验与渲染预览。
 */
export class PhaseTracker {
  private readonly phases: Step[] = [];
  private readonly tools = new Map<string, Step>();
  private buffer = "";
  private sawArtifact = false;

  constructor(private readonly clock: () => number = Date.now) {
    this.open("understand");
  }

  steps(): Step[] {
    return [...this.phases, ...this.tools.values()].map((step) => ({ ...step }));
  }

  onDelta(delta: string): void {
    this.buffer += delta;
    const current = this.current();
    if (current?.phase === "understand") this.advance("plan");
    if (this.sawArtifact) return;
    if (this.buffer.includes("```html") || this.buffer.includes("<atoms-patch>")) {
      this.sawArtifact = true;
      this.advance("write");
    }
  }

  onFinish(): void {
    if (!this.sawArtifact) {
      // 纯文本回答（仅规划 / 问答）：阶段卡合并为一张「已完成」
      const first = this.phases[0];
      if (first) {
        this.phases.length = 0;
        this.phases.push(first);
        this.close(first, "done");
      }
      return;
    }
    this.advance("verify");
  }

  onVerified(): void {
    this.close(this.current(), "done");
  }

  onError(message: string): void {
    const current = this.current();
    if (current) this.close(current, "error", message);
  }

  onToolStart(name: string, argsPreview: string, invocationId?: string): void {
    this.tools.set(invocationId ?? name, {
      id: newId(12),
      kind: "tool",
      status: "running",
      startedAt: this.clock(),
      toolName: name,
      argsPreview: argsPreview.slice(0, PREVIEW_LIMIT),
    });
  }

  onToolEnd(name: string, resultPreview: string, invocationId?: string): void {
    this.settleTool(invocationId ?? name, "done", resultPreview);
  }

  onToolError(name: string, message: string, invocationId?: string): void {
    this.settleTool(invocationId ?? name, "error", message);
  }

  private settleTool(key: string, status: "done" | "error", detail: string): void {
    const tool = this.tools.get(key);
    if (!tool) return;
    tool.status = status;
    tool.endedAt = this.clock();
    if (status === "error") tool.error = detail.slice(0, PREVIEW_LIMIT);
    else tool.resultPreview = detail.slice(0, PREVIEW_LIMIT);
  }

  private current(): Step | undefined {
    return this.phases.at(-1);
  }

  private open(phase: StepPhase): void {
    this.phases.push({
      id: newId(12),
      kind: "phase",
      phase,
      status: "running",
      startedAt: this.clock(),
    });
  }

  private advance(next: StepPhase): void {
    const current = this.current();
    if (current?.phase === next) return;
    if (current) this.close(current, "done");
    this.open(next);
  }

  private close(step: Step | undefined, status: "done" | "error", error?: string): void {
    if (!step || step.status !== "running") return;
    step.status = status;
    step.endedAt = this.clock();
    if (error !== undefined) step.error = error;
  }
}
