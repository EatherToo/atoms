// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "parse5";
import { AtomsDbError } from "../engine/index.js";
import { createRemoteAtomsDb } from "../remote-db.js";
import { composePublishHtml } from "../compose.js";
import { REMOTE_SHIM_SOURCE } from "../shim-text.generated.js";
import type { FetchLike } from "../api.js";

function respond(status: number, payload: unknown): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
  } as unknown as Response;
}

function responseWithBadJson(status: number): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      throw new SyntaxError("bad json");
    },
  } as unknown as Response;
}

function headInner(html: string): string {
  const document = parse(html, { sourceCodeLocationInfo: true }) as any;
  const htmlNode = document.childNodes.find((node: any) => node.tagName === "html");
  const head = htmlNode.childNodes.find((node: any) => node.tagName === "head");
  return html.slice(head.sourceCodeLocation.startTag.endOffset, head.sourceCodeLocation.endTag.startOffset);
}

beforeEach(() => {
  document.head.innerHTML = "<title>x</title>";
  document.body.innerHTML = "";
  delete (window as unknown as { atoms?: unknown }).atoms;
  window.history.pushState({}, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createRemoteAtomsDb", () => {
  it("maps list queries onto the documented URL and returns data.items", async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      respond(200, { ok: true, data: { items: [{ id: "r1" }], total: 1 } }),
    );
    const db = createRemoteAtomsDb("demo", fetchMock);
    const items = await db.collection("notes").list({
      where: { slot: "a", note: null },
      orderBy: ["name", "desc"],
      limit: 10,
      offset: 2,
    });
    expect(items).toEqual([{ id: "r1" }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/^\/s\/demo\/api\/db\/notes\?/);
    const parsed = new URL(url, "http://atoms.test");
    expect(parsed.pathname).toBe("/s/demo/api/db/notes");
    expect(JSON.parse(parsed.searchParams.get("where")!)).toEqual({ slot: "a", note: null });
    expect(parsed.searchParams.get("orderBy")).toBe("name:desc");
    expect(parsed.searchParams.get("limit")).toBe("10");
    expect(parsed.searchParams.get("offset")).toBe("2");
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(init?.signal).toBeTruthy();
  });

  it("omits unset query parameters and returns the list array", async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      respond(200, { ok: true, data: { items: [], total: 0 } }),
    );
    const db = createRemoteAtomsDb("my slug", fetchMock);
    expect(await db.collection("notes").list()).toEqual([]);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/s/my%20slug/api/db/notes");
  });

  it("maps get/update/remove 404 to null/null/false and success payloads correctly", async () => {
    const fetchMock = vi.fn<FetchLike>();
    fetchMock.mockResolvedValueOnce(respond(200, { ok: true, data: { item: { id: "r1" } } }));
    fetchMock.mockResolvedValueOnce(
      respond(404, { ok: false, error: { code: "NOT_FOUND", message: "no" } }),
    );
    const db = createRemoteAtomsDb("demo", fetchMock);
    const notes = db.collection("notes");
    expect(await notes.get("r1")).toEqual({ id: "r1" });
    expect(await notes.get("missing")).toBeNull();
    expect(fetchMock.mock.calls[0]![0]).toBe("/s/demo/api/db/notes/r1");

    fetchMock.mockResolvedValueOnce(respond(200, { ok: true, data: { item: { id: "r1", a: 2 } } }));
    fetchMock.mockResolvedValueOnce(
      respond(404, { ok: false, error: { code: "NOT_FOUND", message: "no" } }),
    );
    expect(await notes.update("r1", { a: 2 })).toEqual({ id: "r1", a: 2 });
    expect(await notes.update("missing", { a: 2 })).toBeNull();
    expect(fetchMock.mock.calls[2]![1]?.method).toBe("PATCH");
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body))).toEqual({ patch: { a: 2 } });

    fetchMock.mockResolvedValueOnce(respond(200, { ok: true, data: { removed: true } }));
    fetchMock.mockResolvedValueOnce(
      respond(404, { ok: false, error: { code: "NOT_FOUND", message: "no" } }),
    );
    expect(await notes.remove("r1")).toBe(true);
    expect(await notes.remove("missing")).toBe(false);
    expect(fetchMock.mock.calls[4]![1]?.method).toBe("DELETE");
  });

  it("maps count and insert", async () => {
    const fetchMock = vi.fn<FetchLike>();
    fetchMock.mockResolvedValueOnce(respond(200, { ok: true, data: { count: 3 } }));
    fetchMock.mockResolvedValueOnce(respond(201, { ok: true, data: { item: { id: "new" } } }));
    const db = createRemoteAtomsDb("demo", fetchMock);
    const notes = db.collection("notes");
    expect(await notes.count({ slot: "a" })).toBe(3);
    const firstUrl = new URL(fetchMock.mock.calls[0]![0], "http://atoms.test");
    expect(firstUrl.pathname).toBe("/s/demo/api/db/notes/count");
    expect(JSON.parse(firstUrl.searchParams.get("where")!)).toEqual({ slot: "a" });
    expect(await notes.insert({ a: 1 })).toEqual({ id: "new" });
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe("/s/demo/api/db/notes");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual({ record: { a: 1 } });
  });

  it("maps error envelopes and network failures to AtomsDbError codes", async () => {
    const fetchMock = vi.fn<FetchLike>();
    fetchMock.mockResolvedValueOnce(
      respond(409, { ok: false, error: { code: "DB_UNIQUE", message: "duplicate" } }),
    );
    const db = createRemoteAtomsDb("demo", fetchMock);
    const notes = db.collection("notes");
    await expect(notes.insert({ a: 1 })).rejects.toMatchObject({
      name: "AtomsDbError",
      code: "DB_UNIQUE",
      message: "duplicate",
    });

    fetchMock.mockResolvedValueOnce(
      respond(429, { ok: false, error: { code: "DB_RATE_LIMITED", message: "slow down" } }),
    );
    await expect(notes.list()).rejects.toMatchObject({ code: "DB_RATE_LIMITED" });

    fetchMock.mockResolvedValueOnce(responseWithBadJson(500));
    await expect(notes.list()).rejects.toMatchObject({ code: "DB_NETWORK" });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(notes.list()).rejects.toMatchObject({ code: "DB_NETWORK" });

    try {
      fetchMock.mockResolvedValueOnce(
        respond(400, { ok: false, error: { code: "DB_VALIDATION", message: "bad" } }),
      );
      await notes.list();
      throw new Error("expected throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AtomsDbError);
      expect((error as AtomsDbError).code).toBe("DB_VALIDATION");
    }
  });

  it("emits DB_TIMEOUT after 10s when fetch does not settle", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const fetchMock = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const db = createRemoteAtomsDb("demo", fetchMock);
    const promise = db.collection("notes").list();
    const assertion = expect(promise).rejects.toMatchObject({ code: "DB_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await assertion;
    expect(aborted).toBe(true);
  });

  it("exposes inc with and without min", () => {
    const db = createRemoteAtomsDb("demo", vi.fn<FetchLike>());
    expect(db.inc(2)).toEqual({ $inc: 2 });
    expect(db.inc(2, { min: 0 })).toEqual({ $inc: 2, $min: 0 });
  });
});

describe("composed publish HTML shim", () => {
  it("executes in jsdom and reads the slug, fetch and URL mapping", async () => {
    const app = '<!doctype html><html><head><title>x</title></head><body><p>x</p></body></html>';
    const html = composePublishHtml(app, "my-app");
    document.head.innerHTML = headInner(html);
    document.body.innerHTML = "<p>x</p>";
    expect(document.querySelector('meta[name="atoms-slug"]')?.getAttribute("content")).toBe("my-app");
    const script = document.getElementById("atoms-runtime");
    expect(script).toBeTruthy();

    const fetchMock = vi.fn<FetchLike>(async () =>
      respond(200, { ok: true, data: { items: [{ id: "r1", createdAt: "", updatedAt: "" }] } }),
    );
    (window as unknown as { fetch: FetchLike }).fetch = fetchMock;
    (globalThis as unknown as { fetch: FetchLike }).fetch = fetchMock;
    new Function(script!.textContent ?? "")();
    const atoms = (window as unknown as { atoms: { db: ReturnType<typeof createRemoteAtomsDb> } }).atoms;
    const items = await atoms.db.collection("notes").list({ where: { a: 1 } });
    expect(items).toHaveLength(1);
    const url = fetchMock.mock.calls[0]![0];
    expect(url).toContain("/s/my-app/api/db/notes?");
    expect(new URL(url, "http://atoms.test").searchParams.get("where")).toBe('{"a":1}');
  });

  it("falls back to the path slug when the meta tag is missing", async () => {
    document.head.innerHTML = "<title>x</title>";
    window.history.pushState({}, "", "/s/from-path/extra");
    const fetchMock = vi.fn<FetchLike>(async () => respond(200, { ok: true, data: { items: [] } }));
    (window as unknown as { fetch: FetchLike }).fetch = fetchMock;
    (globalThis as unknown as { fetch: FetchLike }).fetch = fetchMock;
    new Function(REMOTE_SHIM_SOURCE)();
    const atoms = (window as unknown as { atoms: { db: ReturnType<typeof createRemoteAtomsDb> } }).atoms;
    await atoms.db.collection("notes").list();
    expect(fetchMock.mock.calls[0]![0]).toBe("/s/from-path/api/db/notes");
  });
});
