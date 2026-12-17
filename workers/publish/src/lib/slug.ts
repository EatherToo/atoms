export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "s",
  "assets",
  "health",
  "v1",
  "static",
]);

export function isValidSlug(value: unknown): value is string {
  return (
    typeof value === "string" && SLUG_RE.test(value) && !RESERVED_SLUGS.has(value)
  );
}
