import { BOOTH_TYPES, getEventAlmanac, searchVenues } from "./mock-data";

export type MockToolEffect = "read" | "write";

export interface MockToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  effect: MockToolEffect;
}

export class InvalidParamsError extends Error {
  readonly code = "INVALID_PARAMS";

  constructor(message: string) {
    super(message);
    this.name = "InvalidParamsError";
  }
}

export const MOCK_TOOLS: readonly MockToolDescriptor[] = [
  {
    name: "venue_search",
    description:
      "查询周末市集的场地与摊位余量（mock）。可按关键词 query、日期 date（YYYY-MM-DD）或摊位类型 type 过滤；全部参数可选，不传则返回全部余量记录。",
    effect: "read",
    inputSchema: {
      type: "object",
      description: "全部参数均可选。返回符合条件的场地与摊位余量列表。",
      properties: {
        query: {
          type: "string",
          description: "关键词（可选）：匹配活动名、场地名、城市、摊位类型或备注，例如「杭州」「手作」「咖啡」。",
        },
        date: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "活动日期（可选），格式 YYYY-MM-DD，例如 2026-03-14。",
        },
        type: {
          type: "string",
          enum: ["handmade", "food", "vintage", "workshop"],
          description:
            "摊位类型（可选）：handmade 手作 / food 轻食 / vintage 复古杂货 / workshop 体验工坊。",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "booth_types",
    description: "查看全部摊位类型、价格、尺寸与包含设施（mock）。无需参数。",
    effect: "read",
    inputSchema: {
      type: "object",
      description: "无参数。返回全部摊位类型与价格。",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "event_almanac",
    description:
      "查看指定月份的活动安排、天气提示与备货建议（mock）。month 为 YYYY-MM，可选；不传则返回全部月份。",
    effect: "read",
    inputSchema: {
      type: "object",
      description: "全部参数均可选。返回指定月份的活动与天气手册条目。",
      properties: {
        month: {
          type: "string",
          pattern: "^\\d{4}-(0[1-9]|1[0-2])$",
          description: "月份（可选），格式 YYYY-MM，例如 2026-03。",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new InvalidParamsError("arguments 必须为 JSON 对象");
  return value;
}

function rejectUnknownKeys(args: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new InvalidParamsError(`未知参数：${key}`);
  }
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new InvalidParamsError(`${key} 必须为字符串`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1] ?? "");
  const month = Number(match[2] ?? "");
  const day = Number(match[3] ?? "");
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isValidMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function venueSearch(args: Record<string, unknown>): unknown {
  rejectUnknownKeys(args, ["query", "date", "type"]);
  const query = optionalString(args, "query");
  const date = optionalString(args, "date");
  const type = optionalString(args, "type");

  if (date !== undefined && !isValidDate(date)) {
    throw new InvalidParamsError("date 必须为有效的 YYYY-MM-DD 日期");
  }
  if (type !== undefined && !BOOTH_TYPES.some((booth) => booth.id === type)) {
    throw new InvalidParamsError(`type 必须为 ${BOOTH_TYPES.map((booth) => booth.id).join(" / ")} 之一`);
  }

  const results = searchVenues({
    ...(query === undefined ? {} : { query }),
    ...(date === undefined ? {} : { date }),
    ...(type === undefined ? {} : { type }),
  });
  return { count: results.length, results };
}

function boothTypes(args: Record<string, unknown>): unknown {
  rejectUnknownKeys(args, []);
  return { count: BOOTH_TYPES.length, types: BOOTH_TYPES };
}

function eventAlmanac(args: Record<string, unknown>): unknown {
  rejectUnknownKeys(args, ["month"]);
  const month = optionalString(args, "month");
  if (month !== undefined && !isValidMonth(month)) {
    throw new InvalidParamsError("month 必须为有效的 YYYY-MM 月份");
  }
  const entries = getEventAlmanac(month);
  return { count: entries.length, entries };
}

/** 执行 tools/call：校验参数并返回可被 JSON.stringify 的普通对象。 */
export function callMockTool(name: string, rawArgs: unknown): unknown {
  const args = requireObject(rawArgs === undefined ? {} : rawArgs);
  switch (name) {
    case "venue_search":
      return venueSearch(args);
    case "booth_types":
      return boothTypes(args);
    case "event_almanac":
      return eventAlmanac(args);
    default:
      throw new InvalidParamsError(`未知工具：${name}`);
  }
}
