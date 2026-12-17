const KEY_PARAMS = ["publishKey", "publish_key"] as const;

/** Read a publish key from either the query string or the URL fragment. */
export function readPublishKeyFromUrl(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  const sources = [new URLSearchParams(url.search)];
  if (url.hash.length > 1) sources.push(new URLSearchParams(url.hash.slice(1)));
  for (const params of sources) {
    for (const name of KEY_PARAMS) {
      const value = params.get(name)?.trim();
      if (value) return value;
    }
  }
  return undefined;
}

/** Remove only the publish-key param, keeping unrelated query/hash values intact. */
export function stripPublishKeyFromUrl(href: string): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return href;
  }
  for (const name of KEY_PARAMS) url.searchParams.delete(name);
  if (url.hash.length > 1) {
    const params = new URLSearchParams(url.hash.slice(1));
    let changed = false;
    for (const name of KEY_PARAMS) {
      if (params.has(name)) {
        params.delete(name);
        changed = true;
      }
    }
    if (changed) {
      const hash = params.toString();
      url.hash = hash ? `#${hash}` : "";
    }
  }
  return url.toString();
}
