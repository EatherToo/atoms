import app from "../src/index";
import { TestD1 } from "./d1";

export const STUDIO_ORIGIN = "https://studio.example";
export const PUBLISH_KEY = "test-publish-key-secret";
export const PUBLISH_URL = "https://publish.example";

export interface TestEnv {
  DB: TestD1;
  PUBLISH_KEY: string;
  STUDIO_ORIGIN: string;
  RL_PUBLISH?: unknown;
}

export function makeEnv(overrides: Partial<TestEnv> = {}): { env: TestEnv; db: TestD1 } {
  const db = overrides.DB ?? new TestD1();
  const env: TestEnv = {
    DB: db,
    PUBLISH_KEY,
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

export async function call(env: TestEnv, path: string, options: CallOptions = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.origin !== undefined) headers.set("origin", options.origin);
  if (options.ip !== null) headers.set("cf-connecting-ip", options.ip ?? nextDefaultIp());
  let body: string | undefined = options.rawBody;
  if (options.body !== undefined) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  return app.request(`${PUBLISH_URL}${path}`, { method: options.method ?? "GET", headers, body }, env as never);
}

export async function jsonBody<T = unknown>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export const publishHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  "x-atoms-publish-key": PUBLISH_KEY,
  ...extra,
});
