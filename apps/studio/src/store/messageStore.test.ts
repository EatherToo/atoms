import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { appendMessage, dequeueMessage, listMessages, listQueued, removeQueued } from "./messageStore";
import { createProject } from "./projectStore";

let projectId: string;

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  projectId = (await createProject({ name: "p", accent: "#000000" })).id;
});

describe("appendMessage", () => {
  it("stores a user message with a generated id and timestamp", async () => {
    const message = await appendMessage({ projectId, role: "user", text: "做一个预约页" });

    expect(message.role).toBe("user");
    expect(message.text).toBe("做一个预约页");
    expect(message.id).toBeTruthy();
    expect(message.createdAt).toBeTruthy();
    expect(await db.messages.get(message.id)).toEqual(message);
  });

  it("keeps assistant steps and errors", async () => {
    const message = await appendMessage({
      projectId,
      role: "assistant",
      text: "失败",
      steps: [{ id: "s1", kind: "phase", phase: "write", status: "error", startedAt: 1, endedAt: 2 }],
      error: { code: "AUTH", message: "Key 无效" },
    });

    expect(message.steps?.[0]?.status).toBe("error");
    expect(message.error?.code).toBe("AUTH");
  });
});

describe("listMessages", () => {
  it("returns messages of one project in chronological order", async () => {
    await appendMessage({ projectId, role: "user", text: "第一条" });
    await appendMessage({ projectId, role: "assistant", text: "第二条" });
    const other = await createProject({ name: "other", accent: "#000000" });
    await appendMessage({ projectId: other.id, role: "user", text: "别的项目" });

    const messages = await listMessages(projectId);
    expect(messages.map((message) => message.text)).toEqual(["第一条", "第二条"]);
  });
});

describe("queue", () => {
  it("queues a message while a build is running", async () => {
    const queued = await appendMessage({ projectId, role: "user", text: "排队 1", queued: true });

    expect(queued.queued).toBe(true);
    expect((await listQueued(projectId)).map((message) => message.text)).toEqual(["排队 1"]);
  });

  it("refuses a fourth queued message", async () => {
    for (const text of ["1", "2", "3"]) {
      await appendMessage({ projectId, role: "user", text, queued: true });
    }

    await expect(
      appendMessage({ projectId, role: "user", text: "4", queued: true }),
    ).rejects.toMatchObject({ code: "QUEUE_FULL" });
  });

  it("does not count normal messages against the queue limit", async () => {
    for (const text of ["1", "2", "3"]) {
      await appendMessage({ projectId, role: "user", text, queued: true });
    }
    await appendMessage({ projectId, role: "assistant", text: "回复" });

    expect(await listQueued(projectId)).toHaveLength(3);
  });

  it("dequeues the oldest queued message and clears its flag", async () => {
    await appendMessage({ projectId, role: "user", text: "先", queued: true });
    await appendMessage({ projectId, role: "user", text: "后", queued: true });

    const next = await dequeueMessage(projectId);

    expect(next?.text).toBe("先");
    expect(next?.queued).toBe(false);
    expect((await listQueued(projectId)).map((message) => message.text)).toEqual(["后"]);
  });

  it("returns undefined when the queue is empty", async () => {
    expect(await dequeueMessage(projectId)).toBeUndefined();
  });

  it("removes a queued message on cancel", async () => {
    const queued = await appendMessage({ projectId, role: "user", text: "取消我", queued: true });

    await removeQueued(queued.id);

    expect(await db.messages.get(queued.id)).toBeUndefined();
  });
});
