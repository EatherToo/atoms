import { AtomsError } from "../lib/errors";
import { newId } from "../lib/id";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import type { Message, MessageRole, MessageImage, Step, MessageError } from "./types";

export const MAX_QUEUED_MESSAGES = 3;

export interface AppendMessageInput {
  projectId: string;
  role: MessageRole;
  text: string;
  images?: MessageImage[];
  steps?: Step[];
  error?: MessageError;
  queued?: boolean;
}

export async function appendMessage(input: AppendMessageInput): Promise<Message> {
  const message: Message = {
    id: newId(),
    projectId: input.projectId,
    role: input.role,
    text: input.text,
    createdAt: nowIso(),
    ...(input.images === undefined ? {} : { images: input.images }),
    ...(input.steps === undefined ? {} : { steps: input.steps }),
    ...(input.error === undefined ? {} : { error: input.error }),
    ...(input.queued === true ? { queued: true } : {}),
  };

  await db.transaction("rw", db.messages, async () => {
    if (message.queued === true) {
      const queued = await db.messages
        .where("[projectId+createdAt]")
        .between([input.projectId, ""], [input.projectId, "\uffff"])
        .filter((item) => item.queued === true)
        .count();
      if (queued >= MAX_QUEUED_MESSAGES) {
        throw new AtomsError("QUEUE_FULL", `排队消息最多 ${MAX_QUEUED_MESSAGES} 条`);
      }
    }
    await db.messages.put(message);
  });

  return message;
}

export async function listMessages(projectId: string): Promise<Message[]> {
  const messages = await db.messages
    .where("[projectId+createdAt]")
    .between([projectId, ""], [projectId, "\uffff"])
    .toArray();
  return messages.sort((left, right) => (left.createdAt < right.createdAt ? -1 : 1));
}

export async function updateMessage(id: string, patch: Partial<Message>): Promise<void> {
  await db.messages.update(id, patch);
}

export async function listQueued(projectId: string): Promise<Message[]> {
  return (await listMessages(projectId)).filter((message) => message.queued === true);
}

/** 当前生成结束后自动出队：取最早的一条并清掉排队标记。 */
export async function dequeueMessage(projectId: string): Promise<Message | undefined> {
  return db.transaction("rw", db.messages, async () => {
    const next = (await listQueued(projectId))[0];
    if (!next) return undefined;
    await db.messages.update(next.id, { queued: false });
    return { ...next, queued: false };
  });
}

export async function removeQueued(id: string): Promise<void> {
  await db.messages.delete(id);
}
