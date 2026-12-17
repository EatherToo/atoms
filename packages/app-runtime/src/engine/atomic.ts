export type IncResult =
  | { ok: true; next: number }
  | { ok: false; reason: string };

export function applyInc(current: unknown, inc: number, min?: number): IncResult {
  if (typeof inc !== "number" || !Number.isFinite(inc)) {
    return { ok: false, reason: "增量必须为有限数" };
  }
  if (min !== undefined && (typeof min !== "number" || !Number.isFinite(min))) {
    return { ok: false, reason: "最小值必须为有限数" };
  }
  let base: number;
  if (current === null || current === undefined) {
    base = 0;
  } else if (typeof current === "number" && Number.isFinite(current)) {
    base = current;
  } else {
    return { ok: false, reason: "字段类型不可增减" };
  }
  const next = base + inc;
  if (!Number.isFinite(next)) {
    return { ok: false, reason: "字段类型不可增减" };
  }
  if (min !== undefined && next < min) {
    return { ok: false, reason: "低于最小值" };
  }
  return { ok: true, next };
}
