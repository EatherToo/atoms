export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])$/;
export const RESERVED_SLUGS = new Set(["admin", "api", "s", "assets", "health", "v1", "static"]);

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

export function randomSlug(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";
  for (let index = 0; index < 5; index += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `app-${suffix}`;
}

export function slugIssue(slug: string): string | null {
  if (RESERVED_SLUGS.has(slug)) return "该地址为保留词";
  if (!SLUG_RE.test(slug)) return "地址需为 3–30 位小写字母、数字或连字符，且首尾不能是连字符";
  return null;
}
