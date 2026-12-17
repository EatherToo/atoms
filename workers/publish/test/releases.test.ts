import { describe, expect, it, vi } from "vitest";
import { CSP_PUBLISH_HEADER } from "@atoms/app-runtime/protocol";
import {
  ADMIN_TOKEN,
  BASE_HTML,
  PUBLISH_KEY,
  STUDIO_ORIGIN,
  call,
  createPublished,
  jsonBody,
  makeEnv,
  publishHeaders,
  putRelease,
  releasePayload,
  seedHeaders,
  sqlCount,
} from "../test-utils/harness";

const FORBIDDEN_FIELDS = ["html", "manifest", "workspaceId", "ownerToken"] as const;

describe("publish worker · health and CORS", () => {
  it("serves health", async () => {
    const { env } = makeEnv();
    const response = await call(env, "/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { status: "ok" } });
  });

  it("answers preflight and sets CORS only for the configured studio origin", async () => {
    const { env } = makeEnv();
    const preflight = await call(env, "/v1/releases/demo", {
      method: "OPTIONS",
      origin: STUDIO_ORIGIN,
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(STUDIO_ORIGIN);
    expect(preflight.headers.get("vary")).toContain("Origin");
    expect(preflight.headers.get("access-control-allow-headers")).toBe(
      "content-type, x-atoms-publish-key, x-atoms-owner-token, x-atoms-workspace",
    );
    expect(preflight.headers.get("access-control-allow-methods")).toBe(
      "DELETE, GET, POST, PUT, OPTIONS",
    );

    const allowed = await call(env, "/v1/slugs/demo/available", { origin: STUDIO_ORIGIN });
    expect(allowed.headers.get("access-control-allow-origin")).toBe(STUDIO_ORIGIN);

    const forbidden = await call(env, "/v1/releases/demo", {
      method: "PUT",
      origin: STUDIO_ORIGIN,
      body: releasePayload(),
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("access-control-allow-origin")).toBe(STUDIO_ORIGIN);

    const other = await call(env, "/v1/slugs/demo/available", {
      origin: "https://evil.example",
    });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("never sets CORS headers on public pages or data API responses", async () => {
    const { env } = makeEnv();
    await createPublished(env, "cors-demo");
    const page = await call(env, "/s/cors-demo", { origin: STUDIO_ORIGIN });
    expect(page.headers.get("access-control-allow-origin")).toBeNull();
    const api = await call(env, "/s/cors-demo/api/db/items", { origin: STUDIO_ORIGIN });
    expect(api.status).toBe(200);
    expect(api.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("publish worker · PUT authentication and validation", () => {
  it("rejects PUT without a valid publish key and creates nothing", async () => {
    const { env } = makeEnv();
    const missing = await call(env, "/v1/releases/demo", {
      method: "PUT",
      body: releasePayload(),
    });
    expect(missing.status).toBe(403);
    expect((await jsonBody(missing)).error.code).toBe("FORBIDDEN");

    const wrong = await call(env, "/v1/releases/demo", {
      method: "PUT",
      headers: { "x-atoms-publish-key": "wrong-key" },
      body: releasePayload(),
    });
    expect(wrong.status).toBe(403);
    expect((await jsonBody(wrong)).error.code).toBe("FORBIDDEN");

    const metadata = await call(env, "/v1/releases/demo");
    expect(metadata.status).toBe(404);
  });

  it("validates slug format and reserved words", async () => {
    const { env } = makeEnv();
    for (const slug of ["ab", "UPPER", "has_underscore", "api", "admin", "v1"]) {
      const response = await putRelease(env, slug);
      expect(response.status).toBe(400);
      expect((await jsonBody(response)).error.code).toBe("INVALID_SLUG");
    }
  });

  it("rejects oversized html, invalid html, invalid manifest and invalid seed data", async () => {
    const { env } = makeEnv();
    const tooLargeHtml =
      "<html><body>" + "a".repeat(65536) + "</body></html>";
    const tooLarge = await putRelease(env, "too-large", { html: tooLargeHtml });
    expect(tooLarge.status).toBe(413);
    expect((await jsonBody(tooLarge)).error.code).toBe("HTML_TOO_LARGE");

    const invalidHtml = await putRelease(env, "invalid-html", {
      html: "<html><body>nope</body>",
    });
    expect(invalidHtml.status).toBe(400);
    expect((await jsonBody(invalidHtml)).error.code).toBe("INVALID_HTML");

    const badManifest = await putRelease(env, "bad-manifest", {
      manifest: { collections: { "Bad.Name": {} } },
    });
    expect(badManifest.status).toBe(400);
    expect((await jsonBody(badManifest)).error.code).toBe("MANIFEST_INVALID");

    const undeclared = await putRelease(env, "undeclared", {
      manifest: { collections: { items: {} } },
      initialData: { nope: [{ a: 1 }] },
    });
    expect(undeclared.status).toBe(400);
    expect((await jsonBody(undeclared)).error.code).toBe("SEED_DATA_INVALID");

    const tooMany = await putRelease(env, "too-many", {
      manifest: { collections: { items: { maxRows: 1 } } },
      initialData: { items: [{ a: 1 }, { a: 2 }] },
    });
    expect(tooMany.status).toBe(400);
    expect((await jsonBody(tooMany)).error.code).toBe("SEED_DATA_INVALID");

    const bigRecord = await putRelease(env, "big-record", {
      manifest: { collections: { items: {} } },
      initialData: { items: [{ text: "x".repeat(5000) }] },
    });
    expect(bigRecord.status).toBe(400);
    expect((await jsonBody(bigRecord)).error.code).toBe("SEED_DATA_INVALID");

    const totalTooLarge = await putRelease(env, "total-too-large", {
      manifest: { collections: { items: { maxRows: 500 } } },
      initialData: {
        items: Array.from({ length: 110 }, (_, index) => ({
          text: `${index}` + "x".repeat(3000),
        })),
      },
    });
    expect(totalTooLarge.status).toBe(400);
    expect((await jsonBody(totalTooLarge)).error.code).toBe("SEED_DATA_INVALID");

    const duplicateUnique = await putRelease(env, "dup-unique", {
      manifest: { collections: { items: { unique: [["code"]] } } },
      initialData: { items: [{ code: "a" }, { code: "a" }] },
    });
    expect(duplicateUnique.status).toBe(400);
    expect((await jsonBody(duplicateUnique)).error.code).toBe("SEED_DATA_INVALID");
  });

  it("accepts html exactly at the 64KB boundary", async () => {
    const { env } = makeEnv();
    const prefix = "<html><body>";
    const suffix = "</body></html>";
    const html = prefix + "a".repeat(65536 - prefix.length - suffix.length) + suffix;
    expect(new TextEncoder().encode(html).length).toBe(65536);
    const response = await putRelease(env, "exact-64k", { html });
    expect(response.status).toBe(200);
  });

  it("returns ownerToken once on first PUT and exposes public metadata only", async () => {
    const { env } = makeEnv();
    const response = await putRelease(env, "meta-demo", {
      title: "Meta Demo",
      description: "visible on discover only for seed",
      version: 3,
      initialData: { items: [{ name: "a" }, { name: "b" }] },
    });
    expect(response.status).toBe(200);
    const body = await jsonBody(response);
    expect(body.ok).toBe(true);
    expect(body.data.slug).toBe("meta-demo");
    expect(body.data.version).toBe(3);
    expect(body.data.url).toMatch(/\/s\/meta-demo$/);
    expect(typeof body.data.updatedAt).toBe("string");
    expect(body.data.ownerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(body.data.backend).toEqual({
      collections: [{ name: "items", records: 2 }],
      records: 2,
    });
    for (const key of ["html", "manifest", "workspaceId"]) {
      expect(body.data).not.toHaveProperty(key);
    }

    const metadata = await jsonBody(await call(env, "/v1/releases/meta-demo"));
    expect(metadata.ok).toBe(true);
    expect(Object.keys(metadata.data).sort()).toEqual(
      ["backend", "size", "slug", "title", "updatedAt", "version"].sort(),
    );
    expect(metadata.data.title).toBe("Meta Demo");
    expect(metadata.data.version).toBe(3);
    expect(metadata.data.size).toBe(new TextEncoder().encode(BASE_HTML).length);
    expect(metadata.data.backend).toEqual({
      collections: [{ name: "items", records: 2 }],
      records: 2,
    });
    for (const key of FORBIDDEN_FIELDS) {
      expect(metadata.data).not.toHaveProperty(key);
    }

    const missing = await call(env, "/v1/releases/not-published");
    expect(missing.status).toBe(404);
    expect((await jsonBody(missing)).error.code).toBe("NOT_FOUND");
  });

  it("reports slug availability including invalid and taken slugs", async () => {
    const { env } = makeEnv();
    const before = await jsonBody(await call(env, "/v1/slugs/free-slug/available"));
    expect(before.data).toEqual({ available: true });

    const invalid = await jsonBody(await call(env, "/v1/slugs/x/available"));
    expect(invalid.data.available).toBe(false);
    expect(invalid.data.reason).toBe("INVALID_SLUG");

    await createPublished(env, "taken-slug");
    const taken = await jsonBody(await call(env, "/v1/slugs/taken-slug/available"));
    expect(taken.data.available).toBe(false);
    expect(taken.data.reason).toBe("SLUG_TAKEN");
  });

  it("requires the matching owner token for updates and omits ownerToken on update", async () => {
    const { env } = makeEnv();
    const { ownerToken } = await createPublished(env, "owned-demo");
    expect(ownerToken).toMatch(/^[0-9a-f]{64}$/);

    const noOwner = await putRelease(env, "owned-demo", { version: 2 });
    expect(noOwner.status).toBe(403);
    expect((await jsonBody(noOwner)).error.code).toBe("FORBIDDEN");

    const wrongOwner = await putRelease(
      env,
      "owned-demo",
      { version: 2 },
      { "x-atoms-owner-token": "deadbeef" },
    );
    expect(wrongOwner.status).toBe(403);

    const updated = await putRelease(
      env,
      "owned-demo",
      { version: 2, title: "Updated", html: BASE_HTML.replace("Demo", "Updated") },
      { "x-atoms-owner-token": ownerToken },
    );
    expect(updated.status).toBe(200);
    const updatedBody = await jsonBody(updated);
    expect(updatedBody.data.version).toBe(2);
    expect(updatedBody.data).not.toHaveProperty("ownerToken");
    expect(updatedBody.data.backend.collections[0].records).toBe(0);

    const metadata = await jsonBody(await call(env, "/v1/releases/owned-demo"));
    expect(metadata.data.title).toBe("Updated");
    expect(metadata.data.version).toBe(2);
  });

  it("keeps data on update without resetData, validates resetData, and supports manifest changes immediately", async () => {
    const { env } = makeEnv();
    const { ownerToken } = await createPublished(env, "data-demo", {
      manifest: { collections: { items: {} } },
      initialData: { items: [{ name: "a" }, { name: "b" }] },
    });

    const updateBody = {
      manifest: { collections: { items: {}, notes: {} } },
      version: 2,
      initialData: { unknown: "ignored when not resetting" },
    };
    const updated = await putRelease(env, "data-demo", updateBody, {
      "x-atoms-owner-token": ownerToken,
    });
    expect(updated.status).toBe(200);

    const list = await jsonBody(await call(env, "/s/data-demo/api/db/items"));
    expect(list.data.total).toBe(2);
    expect(list.data.items.map((item: any) => item.name).sort()).toEqual(["a", "b"]);

    const newCollection = await call(env, "/s/data-demo/api/db/notes", {
      method: "POST",
      body: { record: { text: "now available" } },
    });
    expect(newCollection.status).toBe(201);

    const meta = await jsonBody(await call(env, "/v1/releases/data-demo"));
    expect(meta.data.backend).toEqual({
      collections: [
        { name: "items", records: 2 },
        { name: "notes", records: 1 },
      ],
      records: 3,
    });

    const reset = await putRelease(
      env,
      "data-demo",
      {
        version: 3,
        manifest: { collections: { items: {} } },
        resetData: true,
        initialData: { items: [{ name: "only" }] },
      },
      { "x-atoms-owner-token": ownerToken },
    );
    expect(reset.status).toBe(200);
    const afterReset = await jsonBody(await call(env, "/s/data-demo/api/db/items"));
    expect(afterReset.data.items.map((item: any) => item.name)).toEqual(["only"]);

    const cleared = await putRelease(
      env,
      "data-demo",
      {
        version: 4,
        manifest: { collections: { items: {} } },
        resetData: true,
      },
      { "x-atoms-owner-token": ownerToken },
    );
    expect(cleared.status).toBe(200);
    const afterClear = await jsonBody(await call(env, "/s/data-demo/api/db/items"));
    expect(afterClear.data.total).toBe(0);
    expect(sqlCount(env.DB, "app_unique", "data-demo")).toBe(0);
  });

  it("returns 403/400 per the documented ordering before touching data", async () => {
    const { env } = makeEnv();
    // Rate limit comes first; a spoofed high-usage IP is not needed because the
    // body/slug checks still run only after the valid publish key.
    const withBadKeyAndBadSlug = await call(env, "/v1/releases/x", {
      method: "PUT",
      headers: { "x-atoms-publish-key": "nope" },
      body: releasePayload({ html: "broken" }),
    });
    expect(withBadKeyAndBadSlug.status).toBe(403);

    const badSlugWithBadHtml = await putRelease(env, "x", { html: "broken" });
    expect(badSlugWithBadHtml.status).toBe(400);
    expect((await jsonBody(badSlugWithBadHtml)).error.code).toBe("INVALID_SLUG");
  });
});

describe("publish worker · seed channel and discover", () => {
  it("requires a valid seed token for workspaceId=seed and bypasses publish key/owner", async () => {
    const { env } = makeEnv();
    const withoutToken = await call(env, "/v1/releases/seed-demo", {
      method: "PUT",
      body: releasePayload({ workspaceId: "seed" }),
    });
    expect(withoutToken.status).toBe(403);

    const wrongToken = await call(env, "/v1/releases/seed-demo", {
      method: "PUT",
      headers: { "x-seed-token": "wrong" },
      body: releasePayload({ workspaceId: "seed" }),
    });
    expect(wrongToken.status).toBe(403);

    const created = await call(env, "/v1/releases/seed-demo", {
      method: "PUT",
      headers: seedHeaders(),
      body: releasePayload({
        workspaceId: "seed",
        title: "Seed Demo",
        description: "Seed description",
        manifest: { collections: { items: {} } },
        initialData: { items: [{ name: "one" }] },
      }),
    });
    expect(created.status).toBe(200);

    // A seed token is not a publish key for non-seed workspaces.
    const nonSeed = await call(env, "/v1/releases/other-demo", {
      method: "PUT",
      headers: seedHeaders(),
      body: releasePayload({ workspaceId: "ws-1" }),
    });
    expect(nonSeed.status).toBe(403);

    // Repeating seed without owner token and with resetData succeeds.
    const repeated = await call(env, "/v1/releases/seed-demo", {
      method: "PUT",
      headers: seedHeaders(),
      body: releasePayload({
        workspaceId: "seed",
        version: 2,
        manifest: { collections: { items: {} } },
        initialData: { items: [{ name: "two" }] },
        resetData: true,
      }),
    });
    expect(repeated.status).toBe(200);
    const repeatedBody = await jsonBody(repeated);
    expect(repeatedBody.data).not.toHaveProperty("ownerToken");
    const list = await jsonBody(await call(env, "/s/seed-demo/api/db/items"));
    expect(list.data.items.map((item: any) => item.name)).toEqual(["two"]);
  });

  it("seed updates bypass owner checks for an existing slug", async () => {
    const { env } = makeEnv();
    await createPublished(env, "owned-by-user");
    const seeded = await call(env, "/v1/releases/owned-by-user", {
      method: "PUT",
      headers: seedHeaders(),
      body: releasePayload({
        workspaceId: "seed",
        version: 2,
        manifest: { collections: { items: {} } },
        initialData: { items: [{ name: "seed" }] },
        resetData: true,
      }),
    });
    expect(seeded.status).toBe(200);
    const list = await jsonBody(await call(env, "/s/owned-by-user/api/db/items"));
    expect(list.data.items.map((item: any) => item.name)).toEqual(["seed"]);
  });

  it("lists only seed releases on discover without leaking internals", async () => {
    const { env } = makeEnv();
    await createPublished(env, "normal-release");
    await call(env, "/v1/releases/seed-release", {
      method: "PUT",
      headers: seedHeaders(),
      body: releasePayload({
        workspaceId: "seed",
        title: "Seed Release",
        description: "Discover me",
      }),
    });
    const response = await call(env, "/v1/discover");
    expect(response.status).toBe(200);
    const body = await jsonBody(response);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data).toEqual([
      { slug: "seed-release", title: "Seed Release", description: "Discover me" },
    ]);
    for (const item of body.data) {
      for (const key of FORBIDDEN_FIELDS) expect(item).not.toHaveProperty(key);
    }
  });

  it("lists releases by workspace without internal fields", async () => {
    const { env } = makeEnv();
    await createPublished(env, "ws1-a", { workspaceId: "ws-1", title: "A", description: "da" });
    await createPublished(env, "ws2-a", { workspaceId: "ws-2", title: "B", description: "db" });
    const response = await call(env, "/v1/workspace/ws-1/releases");
    expect(response.status).toBe(200);
    const body = await jsonBody(response);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      slug: "ws1-a",
      title: "A",
      description: "da",
      version: 1,
      size: new TextEncoder().encode(BASE_HTML).length,
    });
    for (const key of FORBIDDEN_FIELDS) expect(body.data[0]).not.toHaveProperty(key);
  });
});

describe("publish worker · delete", () => {
  it("requires publish key and owner token, then clears release data and frees the slug", async () => {
    const { env } = makeEnv();
    const { ownerToken } = await createPublished(env, "delete-demo", {
      manifest: { collections: { items: { unique: [["code"]] } } },
      initialData: { items: [{ code: "a", name: "one" }] },
    });

    const noKey = await call(env, "/v1/releases/delete-demo", { method: "DELETE" });
    expect(noKey.status).toBe(403);

    const noOwner = await call(env, "/v1/releases/delete-demo", {
      method: "DELETE",
      headers: publishHeaders(),
    });
    expect(noOwner.status).toBe(403);

    const wrongOwner = await call(env, "/v1/releases/delete-demo", {
      method: "DELETE",
      headers: publishHeaders({ "x-atoms-owner-token": "bad" }),
    });
    expect(wrongOwner.status).toBe(403);

    const deleted = await call(env, "/v1/releases/delete-demo", {
      method: "DELETE",
      headers: publishHeaders({ "x-atoms-owner-token": ownerToken }),
    });
    expect(deleted.status).toBe(200);
    expect((await jsonBody(deleted)).data.removed).toBe(true);

    expect((await call(env, "/v1/releases/delete-demo")).status).toBe(404);
    const page = await call(env, "/s/delete-demo");
    expect(page.status).toBe(404);
    expect(sqlCount(env.DB, "releases", "delete-demo")).toBe(0);
    expect(sqlCount(env.DB, "app_records", "delete-demo")).toBe(0);
    expect(sqlCount(env.DB, "app_unique", "delete-demo")).toBe(0);

    const missing = await call(env, "/v1/releases/never-there", {
      method: "DELETE",
      headers: publishHeaders(),
    });
    expect(missing.status).toBe(404);

    const recreated = await putRelease(env, "delete-demo");
    expect(recreated.status).toBe(200);
    const recreatedBody = await jsonBody(recreated);
    expect(recreatedBody.data.ownerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(recreatedBody.data.ownerToken).not.toBe(ownerToken);
    const rows = await jsonBody(await call(env, "/s/delete-demo/api/db/items"));
    expect(rows.data.total).toBe(0);

    const oldOwner = await putRelease(
      env,
      "delete-demo",
      { version: 2 },
      { "x-atoms-owner-token": ownerToken },
    );
    expect(oldOwner.status).toBe(403);
  });
});

describe("publish worker · public page and caching", () => {
  it("serves the published html with security and cache headers and supports 304", async () => {
    const { env } = makeEnv();
    await createPublished(env, "page-demo");
    const response = await call(env, "/s/page-demo");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    expect(response.headers.get("etag")).toBe('"v1"');
    expect(response.headers.get("content-security-policy")).toBe(CSP_PUBLISH_HEADER);
    expect(await response.text()).toBe(BASE_HTML);

    const notModified = await call(env, "/s/page-demo", {
      headers: { "if-none-match": '"v1"' },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe('"v1"');
    expect(await notModified.text()).toBe("");

    const multi = await call(env, "/s/page-demo", {
      headers: { "if-none-match": 'W/"other", "v1"' },
    });
    expect(multi.status).toBe(304);

    const other = await call(env, "/s/page-demo", {
      headers: { "if-none-match": '"v0"' },
    });
    expect(other.status).toBe(200);
  });

  it("changes the etag after an update and serves the new html immediately", async () => {
    const { env } = makeEnv();
    const { ownerToken } = await createPublished(env, "etag-demo");
    const nextHtml = BASE_HTML.replace("Demo", "Version Two");
    const updated = await putRelease(
      env,
      "etag-demo",
      { version: 2, html: nextHtml },
      { "x-atoms-owner-token": ownerToken },
    );
    expect(updated.status).toBe(200);

    const stale = await call(env, "/s/etag-demo", { headers: { "if-none-match": '"v1"' } });
    expect(stale.status).toBe(200);
    expect(stale.headers.get("etag")).toBe('"v2"');
    expect(await stale.text()).toBe(nextHtml);
  });

  it("returns a built-in 404 page without reflecting the slug", async () => {
    const { env } = makeEnv();
    const response = await call(env, "/s/not-a-real-slug");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("<title>404</title>");
    expect(html).not.toContain("not-a-real-slug");
    expect(html).not.toContain("ownerToken");
  });
});

describe("publish worker · secrets never leak", () => {
  it("keeps tokens and business data out of error responses and logs", async () => {
    const { env } = makeEnv();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { ownerToken } = await createPublished(env, "secret-demo", {
        title: "Secret Demo",
        description: "secret description",
        html: BASE_HTML.replace("Demo</h1>", "SECRET_BODY</h1>"),
        initialData: { items: [{ secret: "SECRET_BUSINESS_VALUE" }] },
      });

      const responses: Response[] = [
        await call(env, "/v1/releases/secret-demo", {
          method: "PUT",
          headers: publishHeaders({ "x-atoms-owner-token": "bad-owner-token" }),
          body: releasePayload({ version: 2 }),
        }),
        await call(env, "/v1/releases/secret-demo", {
          method: "PUT",
          headers: { "x-atoms-publish-key": "bad-publish-key" },
          body: releasePayload({ version: 2 }),
        }),
        await call(env, "/v1/releases/secret-demo"),
        await call(env, "/v1/discover"),
        await call(env, "/v1/workspace/ws-1/releases"),
        await call(env, "/v1/releases/secret-demo", {
          method: "DELETE",
          headers: publishHeaders({ "x-atoms-owner-token": "bad-owner-token" }),
        }),
      ];
      const combined = (await Promise.all(responses.map((r) => r.text()))).join("\n");
      expect(combined).not.toContain(ownerToken);
      expect(combined).not.toContain(PUBLISH_KEY);
      expect(combined).not.toContain(ADMIN_TOKEN);
      expect(combined).not.toContain("bad-publish-key");
      expect(combined).not.toContain("SECRET_BUSINESS_VALUE");
      expect(combined).not.toContain("SECRET_BODY");

      const logged = errorSpy.mock.calls.flat().map((value) => String(value)).join("\n");
      expect(logged).not.toContain(ownerToken);
      expect(logged).not.toContain(PUBLISH_KEY);
      expect(logged).not.toContain(ADMIN_TOKEN);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("does not store plain owner tokens in D1", async () => {
    const { env, db } = makeEnv();
    const { ownerToken } = await createPublished(env, "hashed-demo");
    const row = db.sqlite
      .prepare("SELECT owner_token_hash FROM releases WHERE slug = ?")
      .get("hashed-demo") as { owner_token_hash: string };
    expect(row.owner_token_hash).not.toBe(ownerToken);
    expect(row.owner_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.owner_token_hash).toBe(
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ownerToken)))]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    );
  });
});
