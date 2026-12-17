import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import {
  clearProjectData,
  countRecords,
  deleteRecord,
  getRecord,
  listRecords,
  putRecord,
  transactRecords,
} from "./appDataStore";

const projectId = "p1";

beforeEach(async () => {
  await db.appData.clear();
});

describe("record storage", () => {
  it("stores and reads a record by composite key", async () => {
    await putRecord({
      projectId,
      collection: "bookings",
      id: "r1",
      data: '{"name":"张三"}',
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(await getRecord(projectId, "bookings", "r1")).toMatchObject({ data: '{"name":"张三"}' });
    expect(await getRecord(projectId, "bookings", "missing")).toBeUndefined();
  });

  it("keeps collections and projects isolated", async () => {
    await putRecord({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId, collection: "votes", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId: "p2", collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });

    expect(await listRecords(projectId, "bookings")).toHaveLength(1);
    expect(await listRecords(projectId, "votes")).toHaveLength(1);
    expect(await listRecords("p2", "bookings")).toHaveLength(1);
  });

  it("counts and deletes records of one collection only", async () => {
    await putRecord({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId, collection: "bookings", id: "r2", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId, collection: "votes", id: "r3", data: "{}", createdAt: "", updatedAt: "" });

    expect(await countRecords(projectId, "bookings")).toBe(2);
    expect(await deleteRecord(projectId, "bookings", "r1")).toBe(true);
    expect(await deleteRecord(projectId, "bookings", "r1")).toBe(false);
    expect(await countRecords(projectId, "bookings")).toBe(1);
    expect(await countRecords(projectId, "votes")).toBe(1);
  });

  it("returns records in creation order", async () => {
    await putRecord({ projectId, collection: "bookings", id: "r2", data: "{}", createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "" });
    await putRecord({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "" });

    expect((await listRecords(projectId, "bookings")).map((record) => record.id)).toEqual(["r1", "r2"]);
  });

  it("clears every collection of a project", async () => {
    await putRecord({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId, collection: "votes", id: "r2", data: "{}", createdAt: "", updatedAt: "" });
    await putRecord({ projectId: "p2", collection: "bookings", id: "r3", data: "{}", createdAt: "", updatedAt: "" });

    await clearProjectData(projectId);

    expect(await countRecords(projectId, "bookings")).toBe(0);
    expect(await countRecords(projectId, "votes")).toBe(0);
    expect(await countRecords("p2", "bookings")).toBe(1);
  });
});

describe("transactRecords", () => {
  it("commits every write of one read-modify-write cycle", async () => {
    await transactRecords(projectId, "bookings", async (tx) => {
      await tx.put({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
      await tx.put({ projectId, collection: "bookings", id: "r2", data: "{}", createdAt: "", updatedAt: "" });
    });

    expect(await countRecords(projectId, "bookings")).toBe(2);
  });

  it("rolls back when the body throws", async () => {
    await expect(
      transactRecords(projectId, "bookings", async (tx) => {
        await tx.put({ projectId, collection: "bookings", id: "r1", data: "{}", createdAt: "", updatedAt: "" });
        throw new Error("boom");
      }),
    ).rejects.toThrowError("boom");

    expect(await countRecords(projectId, "bookings")).toBe(0);
  });

  it("serializes concurrent read-modify-write cycles so no update is lost", async () => {
    await putRecord({ projectId, collection: "seats", id: "r1", data: '{"left":10}', createdAt: "", updatedAt: "" });

    const decrement = () =>
      transactRecords(projectId, "seats", async (tx) => {
        const record = await tx.get("r1");
        const left = (JSON.parse(record!.data) as { left: number }).left;
        await tx.put({ ...record!, data: JSON.stringify({ left: left - 1 }) });
      });

    await Promise.all([decrement(), decrement(), decrement()]);

    const stored = await getRecord(projectId, "seats", "r1");
    expect(JSON.parse(stored!.data)).toEqual({ left: 7 });
  });
});
