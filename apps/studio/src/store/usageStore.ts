import { db } from "./dexie";
import type { Usage, UsageKind } from "./types";

export interface UsageInput {
  kind: UsageKind;
  calls?: number;
  promptTokens?: number;
  completionTokens?: number;
  toolCalls?: number;
  /** 仅测试与补录用；缺省取本机当天 */
  day?: string;
}

export function localDay(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export async function recordUsage(input: UsageInput): Promise<void> {
  const day = input.day ?? localDay();
  const key: [string, string] = [day, input.kind];
  await db.transaction("rw", db.usage, async () => {
    const current = await db.usage.get(key);
    const next: Usage = {
      day,
      kind: input.kind,
      calls: (current?.calls ?? 0) + (input.calls ?? 0),
      promptTokens: (current?.promptTokens ?? 0) + (input.promptTokens ?? 0),
      completionTokens: (current?.completionTokens ?? 0) + (input.completionTokens ?? 0),
      toolCalls: (current?.toolCalls ?? 0) + (input.toolCalls ?? 0),
    };
    await db.usage.put(next);
  });
}

export async function readUsage(kind: UsageKind, day = localDay()): Promise<Usage | undefined> {
  return db.usage.get([day, kind]);
}
