// secret 字段永不进入日志 / 报告 / 导出：redact 用于日志，maskSecret 用于 UI 回显（10 §4.3）。

const SECRET_KEYS = new Set(["apiKey", "publishKey", "ownerToken", "headers", "authorization"]);

export function maskSecret(value: string): string {
  if (value.length <= 4) return "••••••";
  return `••••••${value.slice(-4)}`;
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEYS.has(key)) {
      result[key] = typeof item === "string" ? maskSecret(item) : "••••••";
    } else {
      result[key] = redact(item);
    }
  }
  return result;
}
