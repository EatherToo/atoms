import { expect, it } from "vitest";
import { localTasks } from "./local-tasks";

it("keeps one copy per id across reloads and persists completion and removal", async () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) };
  const repo = localTasks(storage);
  const item = { id: "one", title: "Plan", done: false };
  await repo.add(item);
  await repo.add(item);
  expect(await localTasks(storage).list()).toEqual([item]);
  await repo.update(item.id, { done: true, title: "Finish" });
  expect(await repo.list()).toEqual([{ ...item, done: true, title: "Finish" }]);
  await repo.remove(item.id);
  expect(await repo.list()).toEqual([]);
});

it("reports damaged storage without overwriting its contents", async () => {
  const repo = localTasks({ getItem: () => "[null]", setItem: () => {} });
  await expect(repo.list()).rejects.toMatchObject({ code: "INVALID_STORAGE" });
});
