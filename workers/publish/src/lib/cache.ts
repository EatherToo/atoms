export const PUBLIC_PAGE_CACHE_CONTROL = "public, max-age=60, must-revalidate";
export const NO_STORE = "no-store";

export function etagForVersion(version: number): string {
  return `"v${version}"`;
}

export function matchesIfNoneMatch(
  header: string | null | undefined,
  etag: string,
): boolean {
  if (!header) return false;
  for (const raw of header.split(",")) {
    const candidate = raw.trim();
    if (candidate === "*" || candidate === etag) return true;
    if (candidate.startsWith("W/") && candidate.slice(2).trim() === etag) return true;
  }
  return false;
}

const NOT_FOUND_HTML = [
  "<!doctype html>",
  '<html lang="en">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<title>404</title>",
  "</head>",
  "<body>",
  "<h1>404</h1>",
  "<p>Not found</p>",
  "</body>",
  "</html>",
].join("");

export function notFoundHtmlResponse(): Response {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": NO_STORE,
    },
  });
}

export function isAppDbPath(path: string): boolean {
  return /^\/s\/[^/]+\/api\/db(?:\/|$)/.test(path);
}
