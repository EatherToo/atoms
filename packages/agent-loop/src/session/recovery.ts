import { jsonData, newId } from "../contracts.js";
import type { Message } from "../contracts.js";
import { eventObject, projectSession } from "../journal.js";
import type { JournalEvent, PendingEvent } from "../journal.js";

export interface QueuedInput {
  id: string;
  input: import("../contracts.js").UserInput;
  delivery: "queued" | "steering";
  runId?: string;
}
export function restoreInputQueue(
  history: readonly JournalEvent[],
): QueuedInput[] {
  const pending = new Map<string, QueuedInput>();
  for (const event of history) {
    const p = eventObject(event.payload);
    if (event.type === "input.enqueued")
      pending.set(String(p.id), {
        id: String(p.id),
        input: p.input as unknown as QueuedInput["input"],
        delivery: p.delivery as QueuedInput["delivery"],
        ...(event.runId ? { runId: event.runId } : {}),
      });
    if (event.type === "input.claimed" || event.type === "input.cancelled")
      pending.delete(String(p.id));
  }
  return [...pending.values()].filter((i) => i.delivery === "queued");
}

/** Build the same repair batch without owning the writer or starting work. */
export function sessionRecoveryEvents(
  history: readonly JournalEvent[],
): PendingEvent[] {
  const projection = projectSession(history);
  const repaired: PendingEvent[] = projection.interruptedRuns.map((runId) => ({
    type: "run.settled",
    runId,
    payload: { recovered: true, reason: "interrupted" },
  }));
  for (const invocationId of projection.unresolvedInvocations)
    repaired.push({
      type: "tool.settled",
      payload: {
        invocationId,
        outcome: "unknown",
        content:
          "Execution outcome unknown; reconcile before repeating side effects.",
      },
    });
  const messages: Message[] = [];
  let changed = false;
  for (let i = 0; i < projection.messages.length; i++) {
    const message = projection.messages[i]!;
    messages.push(message);
    if (message.role !== "assistant" || !message.toolCalls?.length) continue;
    const results = new Map<string, Message>();
    while (projection.messages[i + 1]?.role === "tool") {
      const result = projection.messages[++i]!;
      results.set(result.toolCallId!, result);
    }
    for (const call of message.toolCalls) {
      const recorded = results.get(call.id);
      if (recorded) {
        messages.push(recorded);
        continue;
      }
      const started = history.some(
        (event) =>
          event.type === "tool.started" &&
          eventObject(event.payload).providerCallId === call.id,
      );
      messages.push({
        id: newId(),
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: started
          ? "Outcome unknown after interruption. Do not repeat side effects; reconcile actual state first."
          : "Not executed: interrupted before a started record was committed.",
      });
      changed = true;
    }
  }
  if (changed)
    repaired.push({
      type: "context.repaired",
      payload: jsonData({ messages, reason: "interrupted_tool_groups" }),
    });
  return repaired;
}
