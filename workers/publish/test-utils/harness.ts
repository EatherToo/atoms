import app from "../src/index";
import { TestD1 } from "./d1";

export const STUDIO_ORIGIN = "https://studio.example";
export const PUBLISH_KEY = "test-publish-key-secret";
export const ADMIN_TOKEN = "test-admin-token-secret";
export const PUBLISH_URL = "https://publish.example";
export const BASE_HTML =
  "<!doctype html><html><head><meta charset=\"utf-8\"><title>Demo</title></head><body><h1>Demo</h1></body></html>";

export interface TestEnv {
  DB: TestD1;
  PUBLISH_KEY: string;
  ADMIN_TOKEN: string;
  STUDIO_ORIGIN: string;
  RL_PUBLISH?: unknown;
  RL_APP_WRITE?: unknown;
  RL_APP_READ?: unknown;
}

export function makeEnv(overrides: Partial<TestEnv> = {}): { env: TestEnv; db: TestD1 } {
  const db = overrides.DB ?? new TestD1();
  const env: TestEnv = {
    DB: db,
    PUBLISH_KEY,
    ADMIN_TOKEN,
    STUDIO_ORIGIN,
    ...overrides,
  };
  return { env, db };
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  origin?: string;
  ip?: string | null;
}

let defaultIpCounter = 0;

function nextDefaultIp(): string {
  defaultIpCounter += 1;
  return `198.51.${Math.floor(defaultIpCounter / 250) % 250}.${(defaultIpCounter % 250) + 1}`;
}

export async function call(
  env: TestEnv,
  path: string,
  options: CallOptions = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.origin !== undefined) headers.set("origin", options.origin);
  if (options.ip !== null) headers.set("cf-connecting-ip", options.ip ?? nextDefaultIp());
  let body: string | undefined = options.rawBody;
  if (options.body !== undefined) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  return app.request(
    `${PUBLISH_URL}${path}`,
    { method: options.method ?? "GET", headers, body },
    env as never,
  );
}

export async function jsonBody<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export function releasePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspaceId: "ws-1",
    projectId: "project-1",
    title: "Demo",
    description: "A demo app",
    html: BASE_HTML,
    version: 1,
    manifest: { collections: { items: {} } },
    ...overrides,
  };
}

export const publishHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  "x-atoms-publish-key": PUBLISH_KEY,
  ...extra,
});

export const seedHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  "x-seed-token": ADMIN_TOKEN,
  ...extra,
});

export async function putRelease(
  env: TestEnv,
  slug: string,
  overrides: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<Response> {
  return call(env, `/v1/releases/${slug}`, {
    method: "PUT",
    headers: publishHeaders(headers),
    body: releasePayload(overrides),
  });
}

export async function createPublished(
  env: TestEnv,
  slug: string,
  overrides: Record<string, unknown> = {},
): Promise<{ ownerToken: string; body: any }> {
  const response = await putRelease(env, slug, overrides);
  const body = await jsonBody(response);
  if (!response.ok) {
    throw new Error(`publish failed: ${response.status} ${JSON.stringify(body)}`);
  }
  return { ownerToken: body.data.ownerToken as string, body };
}

export function sqlCount(db: TestD1, table: string, slug: string): number {
  const row = db.sqlite
    .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE slug = ?`)
    .get(slug) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}
