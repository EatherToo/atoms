import { expect, it } from "vitest";
import { createSession, openSession } from "./session";
import { createMemoryJournal } from "./journal";
import { createScriptedModel } from "./testing";
import type { ModelAdapter } from "./contracts";
import type { JournalStore } from "./journal";
it("durably withdraws queued input once and returns the same receipt after restart", async () => {
  const journal = createMemoryJournal();
  const model: ModelAdapter = { id: "hold", async *stream(_request, signal) {
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } };
  const session = await createSession({ journal, sessionId: "withdraw", model, modelId: "test" });
  const active = await session.start({ text: "active" });
  const queued = await session.enqueue({ text: "do not execute", clientRequestId: "queued" });
  expect(await session.cancelInput(queued, "withdraw-request")).toEqual({ outcome: "withdrawn", queueId: queued });
  expect(await session.cancelInput(queued, "withdraw-request")).toEqual({ outcome: "withdrawn", queueId: queued });
  expect(session.snapshot().inbox).toEqual([]);
  active.cancel();
  await active.result;
  await session.close();
  const reopened = await openSession({ journal, sessionId: "withdraw", model: createScriptedModel([]), modelId: "test" });
  expect(await reopened.cancelInput(queued, "withdraw-request")).toEqual({ outcome: "withdrawn", queueId: queued });
  await expect(reopened.cancelInput("other", "withdraw-request")).rejects.toThrow(/request|different|conflict/i);
  await reopened.close();
});
it("gives start and withdrawal one winner at the existing queue claim point", async () => {
  const model: ModelAdapter = { id: "hold", async *stream(_request, signal) {
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } };
  const session = await createSession({ model, modelId: "test" });
  const first = await session.start({ text: "active" });
  const queueId = await session.enqueue({ text: "next" });
  first.cancel(); await first.result;
  const resume = session.resumeQueue();
  const result = await session.cancelInput(queueId, "racing-with-start");
  expect(result.outcome).toBe("already-started");
  await resume;
  await session.cancelActive();
  await session.waitForIdle();
  await session.close();
});
it("does not lose queued input when the withdrawal journal commit fails", async () => {
  const memory = createMemoryJournal();
  const writer = await memory.openWriter("failure");
  await writer.commit({ commandId: "seed", expectedSequence: 0, events: [
    { type: "session.created", payload: { protocolVersion: 1 } },
    { type: "input.enqueued", payload: { id: "q", input: { text: "preserve" }, delivery: "queued" } },
  ] });
  await writer.close();
  const failing: JournalStore = { read: (id) => memory.read(id), async openWriter(id) {
    const port = await memory.openWriter(id);
    return { ...port, commit: (command) => command.events.some((event) => event.type === "input.withdrawal")
      ? Promise.reject(new Error("Injected withdrawal write failure")) : port.commit(command) };
  } };
  const session = await openSession({ sessionId: "failure", journal: failing, model: createScriptedModel([]), modelId: "test" });
  await expect(session.cancelInput("q", "retry-after-failure")).rejects.toThrow("Injected");
  expect(session.snapshot().inbox.map((item) => item.id)).toEqual(["q"]);
  await session.close();
  const restored = await openSession({ sessionId: "failure", journal: memory, model: createScriptedModel([]), modelId: "test" });
  expect(await restored.cancelInput("q", "retry-after-failure")).toEqual({ outcome: "withdrawn", queueId: "q" });
  await restored.close();
});
