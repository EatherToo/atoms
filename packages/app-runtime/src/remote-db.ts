import { AtomsDbError } from "./engine/names.js";
import type { AtomsDbRecord } from "./engine/index.js";
import type {
  AtomsCollection,
  AtomsDbApi,
  AtomsInc,
  AtomsIncOptions,
  FetchLike,
} from "./api.js";

const TIMEOUT_MS = 10000;

interface CallResult {
  status: number;
  data: unknown;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "NOT_FOUND"
  );
}

export function createRemoteAtomsDb(slug: string, fetchImpl?: FetchLike): AtomsDbApi {
  const base = `/s/${encodeURIComponent(slug)}/api/db`;

  function buildUrl(path: string, query?: Record<string, string>): string {
    if (!query) return base + path;
    const pairs = Object.keys(query).map(
      (key) => `${encodeURIComponent(key)}=${encodeURIComponent(query[key]!)}`,
    );
    return `${base}${path}${pairs.length ? `?${pairs.join("&")}` : ""}`;
  }

  async function call(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ): Promise<CallResult> {
    const fetcher: FetchLike | undefined =
      fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
    if (!fetcher) throw new AtomsDbError("DB_NETWORK", "fetch 不可用");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AtomsDbError("DB_TIMEOUT", "数据请求超时"));
      }, TIMEOUT_MS);
    });
    let response: Response;
    try {
      const init: RequestInit = { method, signal: controller.signal };
      if (body !== undefined) {
        init.headers = { "content-type": "application/json" };
        init.body = JSON.stringify(body);
      }
      response = await Promise.race([fetcher(buildUrl(path, query), init), timeout]);
    } catch (error) {
      if (timer !== undefined) clearTimeout(timer);
      if (error instanceof AtomsDbError) throw error;
      if ((error as { name?: unknown } | null)?.name === "AbortError") {
        throw new AtomsDbError("DB_TIMEOUT", "数据请求超时");
      }
      throw new AtomsDbError(
        "DB_NETWORK",
        error instanceof Error ? error.message : "网络请求失败",
      );
    }
    if (timer !== undefined) clearTimeout(timer);

    if (response.status === 404) return { status: 404, data: null };
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new AtomsDbError("DB_NETWORK", `HTTP ${response.status}`);
    }
    const envelope = payload as {
      ok?: unknown;
      data?: unknown;
      error?: { code?: unknown; message?: unknown };
    };
    if (envelope.ok !== true) {
      const code = typeof envelope.error?.code === "string" ? envelope.error.code : "DB_NETWORK";
      const message =
        typeof envelope.error?.message === "string"
          ? envelope.error.message
          : `HTTP ${response.status}`;
      throw new AtomsDbError(code as ConstructorParameters<typeof AtomsDbError>[0], message);
    }
    return { status: response.status, data: envelope.data };
  }

  function requireFound(result: CallResult): void {
    if (result.status === 404) throw new AtomsDbError("DB_NETWORK", "HTTP 404");
  }

  function listQuery(query: Record<string, unknown>): Record<string, string> {
    const params: Record<string, string> = {};
    if (query.where !== undefined) params.where = JSON.stringify(query.where);
    if (query.orderBy !== undefined && Array.isArray(query.orderBy)) {
      params.orderBy = `${String(query.orderBy[0])}:${String(query.orderBy[1])}`;
    }
    if (query.limit !== undefined) params.limit = String(query.limit);
    if (query.offset !== undefined) params.offset = String(query.offset);
    return params;
  }

  function makeCollection(name: string): AtomsCollection {
    const path = `/${encodeURIComponent(name)}`;
    return {
      async list(query) {
        const result = await call(
          "GET",
          path,
          undefined,
          listQuery((query ?? {}) as Record<string, unknown>),
        );
        requireFound(result);
        const data = result.data as { items?: unknown } | null;
        return Array.isArray(data?.items) ? (data.items as AtomsDbRecord[]) : [];
      },
      async get(id) {
        try {
          const result = await call("GET", `${path}/${encodeURIComponent(id)}`);
          if (result.status === 404) return null;
          const data = result.data as { item?: AtomsDbRecord | null } | null;
          return data?.item ?? null;
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
      },
      async count(where) {
        const params = where === undefined ? undefined : { where: JSON.stringify(where) };
        const result = await call("GET", `${path}/count`, undefined, params);
        requireFound(result);
        const data = result.data as { count?: unknown } | null;
        return typeof data?.count === "number" ? data.count : 0;
      },
      async insert(record) {
        const result = await call("POST", path, { record });
        requireFound(result);
        return (result.data as { item: AtomsDbRecord }).item;
      },
      async update(id, patch) {
        try {
          const result = await call("PATCH", `${path}/${encodeURIComponent(id)}`, { patch });
          if (result.status === 404) return null;
          const data = result.data as { item?: AtomsDbRecord | null } | null;
          return data?.item ?? null;
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
      },
      async remove(id) {
        try {
          const result = await call("DELETE", `${path}/${encodeURIComponent(id)}`);
          if (result.status === 404) return false;
          const data = result.data as { removed?: unknown } | null;
          return data?.removed === true;
        } catch (error) {
          if (isNotFound(error)) return false;
          throw error;
        }
      },
    };
  }

  function inc(n: number, opts?: AtomsIncOptions): AtomsInc {
    const result: AtomsInc = { $inc: n };
    if (opts !== undefined && opts.min !== undefined) result.$min = opts.min;
    return result;
  }

  return { collection: makeCollection, inc };
}

export function installRemoteAtomsDb(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  let slug = "";
  try {
    slug = document.querySelector('meta[name="atoms-slug"]')?.getAttribute("content") ?? "";
  } catch {
    slug = "";
  }
  if (!slug) {
    try {
      const segment = window.location.pathname.split("/")[2] ?? "";
      slug = decodeURIComponent(segment);
    } catch {
      slug = "";
    }
  }
  const holder = window as unknown as { atoms?: { db?: unknown } };
  holder.atoms = holder.atoms ?? {};
  holder.atoms.db = createRemoteAtomsDb(slug);
}
