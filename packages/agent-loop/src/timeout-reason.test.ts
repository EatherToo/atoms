import { expect, it } from "vitest";
import { createSession, createMemoryJournal } from "./index";
import type { ModelAdapter } from "./contracts";

function waitingModel() {
  let entered!: () => void,
    requests = 0;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const model: ModelAdapter = {
    id: "waiting",
    async *stream(_request, signal) {
      requests++;
      entered();
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
      signal.throwIfAborted();
    },
  };
  return { model, started, count: () => requests };
}
it("durably distinguishes a single model-request deadline from cancellation and does not retry it", async () => {
  const { model, count } = waitingModel(),
    journal = createMemoryJournal();
  const session = await createSession({
    sessionId: "request-timeout",
    journal,
    model,
    modelId: "test",
    limits: { modelRequestTimeoutMs: 30, maxRunDurationMs: 2000 },
  });
  try {
    const result = await (await session.start({ text: "wait" })).result;
    expect(result).toMatchObject({
      status: "stopped",
      reason: "model_request_timeout",
      durability: "committed",
    });
    expect(result.error).toContain("30");
    expect(count()).toBe(1);
    const event = (await journal.read("request-timeout")).find(
      (event) => event.type === "run.settled",
    );
    expect((event?.payload as any).result.reason).toBe("model_request_timeout");
  } finally {
    await session.close();
  }
});
it("keeps the overall time limit and explicit stop distinguishable", async () => {
  const first = waitingModel();
  const timed = await createSession({
    model: first.model,
    modelId: "test",
    limits: { modelRequestTimeoutMs: 2000, maxRunDurationMs: 30 },
  });
  try {
    expect(await (await timed.start({ text: "wait" })).result).toMatchObject({
      status: "stopped",
      reason: "time_limit",
    });
  } finally {
    await timed.close();
  }
  const second = waitingModel(),
    cancelled = await createSession({ model: second.model, modelId: "test" });
  try {
    const run = await cancelled.start({ text: "cancel" });
    await second.started;
    run.cancel();
    expect(await run.result).toMatchObject({
      status: "cancelled",
      reason: "user_cancelled",
    });
  } finally {
    await cancelled.close();
  }
});
