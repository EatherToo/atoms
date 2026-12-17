import { publishUrl } from "../../lib/env";

export class PublishApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "PublishApiError";
    this.code = code;
    this.status = status;
  }
}

export interface BackendCounts {
  collections: { name: string; records: number }[];
  records: number;
}

export interface PublishResponseData {
  slug: string;
  version: number;
  url: string;
  updatedAt: string;
  ownerToken?: string;
  backend: BackendCounts;
}

export interface ReleaseMetadata {
  slug: string;
  title: string;
  version: number;
  size: number;
  updatedAt: string;
  backend: BackendCounts;
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${publishUrl()}${path}`, init);
  } catch (error) {
    throw new PublishApiError("NETWORK", error instanceof Error ? `网络请求失败：${error.message}` : "网络请求失败");
  }
  let body: Envelope<T> | null = null;
  try {
    body = (await response.json()) as Envelope<T>;
  } catch {
    body = null;
  }
  if (!body) throw new PublishApiError("NETWORK", `发布服务返回异常（HTTP ${response.status}）`, response.status);
  if (!response.ok || body.ok !== true || body.data === undefined) {
    const code = body.error?.code ?? (response.status === 429 ? "RATE_LIMITED" : "HTTP_ERROR");
    const message = body.error?.message ?? `请求失败（HTTP ${response.status}）`;
    throw new PublishApiError(code, message, response.status);
  }
  return body.data;
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { "content-type": "application/json", ...extra };
}

export async function checkSlugAvailability(
  slug: string,
): Promise<{ available: boolean; reason?: string }> {
  const data = await request<{ available: boolean; reason?: string }>(
    `/v1/slugs/${encodeURIComponent(slug)}/available`,
  );
  return data;
}

export interface PublishPayload {
  workspaceId: string;
  projectId: string;
  title: string;
  description?: string;
  html: string;
  version: number;
  manifest: { collections: Record<string, { unique?: string[][]; maxRows?: number }> };
  initialData?: Record<string, Record<string, unknown>[]>;
  resetData?: boolean;
}

export async function publishRelease(
  slug: string,
  payload: PublishPayload,
  options: { publishKey: string; ownerToken?: string },
): Promise<PublishResponseData> {
  const headers = jsonHeaders({ "x-atoms-publish-key": options.publishKey });
  if (options.ownerToken) headers["x-atoms-owner-token"] = options.ownerToken;
  return request<PublishResponseData>(`/v1/releases/${encodeURIComponent(slug)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify(payload),
  });
}

export async function deleteRelease(
  slug: string,
  options: { publishKey: string; ownerToken?: string },
): Promise<void> {
  const headers: Record<string, string> = { "x-atoms-publish-key": options.publishKey };
  if (options.ownerToken) headers["x-atoms-owner-token"] = options.ownerToken;
  await request<unknown>(`/v1/releases/${encodeURIComponent(slug)}`, { method: "DELETE", headers });
}

export async function fetchReleaseMetadata(slug: string): Promise<ReleaseMetadata> {
  return request<ReleaseMetadata>(`/v1/releases/${encodeURIComponent(slug)}`);
}
