function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function publishUrl(): string {
  return trimTrailingSlash(import.meta.env.VITE_PUBLISH_URL ?? "http://localhost:8787");
}

export function mcpDemoUrl(): string {
  return import.meta.env.VITE_MCP_DEMO_URL ?? "http://localhost:8788/mcp";
}

export function publishSitePrefix(): string {
  return `${publishUrl()}/s/`;
}

export function publishedUrl(slug: string): string {
  return `${publishUrl()}/s/${encodeURIComponent(slug)}`;
}
