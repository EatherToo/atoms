import { describe, expect, it } from "vitest";
import { PhaseTracker } from "./steps";

describe("PhaseTracker", () => {
  it("starts with the understand phase running", () => {
    const tracker = new PhaseTracker();
    expect(tracker.steps()).toEqual([
      expect.objectContaining({ kind: "phase", phase: "understand", status: "running" }),
    ]);
  });

  it("completes understand on the first token and starts plan", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("你");
    tracker.onDelta("好");

    const steps = tracker.steps();
    expect(steps[0]).toMatchObject({ phase: "understand", status: "done" });
    expect(steps[1]).toMatchObject({ phase: "plan", status: "running" });
    expect(steps).toHaveLength(2);
  });

  it("moves to write when an html fence appears", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("先说明\n```html\n<html>");
    tracker.onDelta("</html>\n```");

    expect(tracker.steps().map((step) => [step.phase, step.status])).toEqual([
      ["understand", "done"],
      ["plan", "done"],
      ["write", "running"],
    ]);
  });

  it("moves to write when an atoms-patch block appears", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("改一下\n<atoms-patch>\n[");

    expect(tracker.steps().at(-1)).toMatchObject({ phase: "write", status: "running" });
  });

  it("detects a fence split across deltas", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("说明 ``");
    tracker.onDelta("`html\n<html>");

    expect(tracker.steps().at(-1)).toMatchObject({ phase: "write", status: "running" });
  });

  it("opens verify when the stream finishes", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("```html\n<html></html>\n```");
    tracker.onFinish();

    expect(tracker.steps().at(-1)).toMatchObject({ phase: "verify", status: "running" });
    expect(tracker.steps().slice(0, 3).every((step) => step.status === "done")).toBe(true);
  });

  it("collapses to a single done phase when the model answers with plain text", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("这是一个方案说明");
    tracker.onFinish();

    expect(tracker.steps().map((step) => step.status)).toEqual(["done"]);
    expect(tracker.steps()).toHaveLength(1);
  });

  it("marks the current phase as error on failure", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("```html\n<html>");
    tracker.onError("输出被截断");

    const steps = tracker.steps();
    expect(steps.at(-1)).toMatchObject({ status: "error", error: "输出被截断" });
  });

  it("completes verify after the artifact is committed", () => {
    const tracker = new PhaseTracker();
    tracker.onDelta("```html\n<html></html>\n```");
    tracker.onFinish();
    tracker.onVerified();

    expect(tracker.steps().at(-1)).toMatchObject({ phase: "verify", status: "done" });
  });

  it("records elapsed time per phase", () => {
    const tracker = new PhaseTracker(() => 1000);
    tracker.onDelta("x");
    expect(tracker.steps()[0]?.endedAt).toBe(1000);
    expect(tracker.steps()[1]?.startedAt).toBe(1000);
  });

  it("nests a tool step under the current phase", () => {
    const tracker = new PhaseTracker();
    tracker.onToolStart("venue_search", '{"city":"上海"}');
    tracker.onToolEnd("venue_search", '{"venues":[]}');

    const tool = tracker.steps().find((step) => step.kind === "tool");
    expect(tool).toMatchObject({ toolName: "venue_search", status: "done" });
    expect(tool?.argsPreview).toBe('{"city":"上海"}');
    expect(tool?.resultPreview).toBe('{"venues":[]}');
  });

  it("truncates tool previews to 200 characters", () => {
    const tracker = new PhaseTracker();
    tracker.onToolStart("t", "a".repeat(500));
    tracker.onToolEnd("t", "b".repeat(500));

    const tool = tracker.steps().find((step) => step.kind === "tool");
    expect(tool?.argsPreview).toHaveLength(200);
    expect(tool?.resultPreview).toHaveLength(200);
  });

  it("marks a failed tool call without failing the phase", () => {
    const tracker = new PhaseTracker();
    tracker.onToolStart("t", "{}");
    tracker.onToolError("t", "connection refused");

    const steps = tracker.steps();
    expect(steps.find((step) => step.kind === "tool")).toMatchObject({ status: "error", error: "connection refused" });
    expect(steps.find((step) => step.kind === "phase")?.status).not.toBe("error");
  });
});
