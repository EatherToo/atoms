// 统一 ISO 8601 时间戳；同一毫秒内的多次写入靠单调递增保持顺序，
// 否则 [projectId+createdAt] 索引无法稳定还原消息 / 版本的先后。
let last = 0;

export function nowIso(): string {
  const now = Date.now();
  last = now > last ? now : last + 1;
  return new Date(last).toISOString();
}
