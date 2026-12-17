// 无状态演示用的内嵌 mock 数据：周末市集摊位余量、摊位类型与月度活动手册。

export interface BoothType {
  id: string;
  name: string;
  price: number;
  currency: "CNY";
  size: string;
  includes: readonly string[];
  description: string;
}

export const BOOTH_TYPES: readonly BoothType[] = [
  {
    id: "handmade",
    name: "手作摊位",
    price: 280,
    currency: "CNY",
    size: "3m × 3m",
    includes: ["1.8m 折叠长桌 1 张", "椅子 2 把", "基础照明"],
    description: "适合手作、饰品、插画与文创。",
  },
  {
    id: "food",
    name: "轻食摊位",
    price: 480,
    currency: "CNY",
    size: "4m × 3m",
    includes: ["1.8m 操作台 1 张", "独立电源 1 路", "上下水接口"],
    description: "适合咖啡、烘焙与轻食（需食品经营许可）。",
  },
  {
    id: "vintage",
    name: "复古杂货摊位",
    price: 320,
    currency: "CNY",
    size: "3m × 3m",
    includes: ["1.8m 折叠长桌 1 张", "椅子 2 把", "陈列立架 1 个"],
    description: "适合复古服饰、旧物、黑胶与收藏品。",
  },
  {
    id: "workshop",
    name: "体验工坊",
    price: 560,
    currency: "CNY",
    size: "5m × 4m",
    includes: ["长桌 2 张", "椅子 10 把", "独立电源 1 路"],
    description: "适合手作体验课、小型分享会与亲子活动。",
  },
];

export interface VenueSlot {
  id: string;
  event: string;
  venue: string;
  city: string;
  date: string;
  boothType: string;
  remaining: number;
  capacity: number;
  notes: string;
  tags: readonly string[];
}

export interface VenueSearchResult {
  id: string;
  event: string;
  venue: string;
  city: string;
  date: string;
  boothType: string;
  boothTypeName: string;
  price: number;
  currency: string;
  remaining: number;
  capacity: number;
  notes: string;
}

type SlotSeed = readonly [
  boothType: string,
  remaining: number,
  capacity: number,
  notes: string,
  tags: readonly string[],
];

interface DaySeed {
  id: string;
  event: string;
  venue: string;
  city: string;
  date: string;
  slots: readonly SlotSeed[];
}

const DAY_SEEDS: readonly DaySeed[] = [
  {
    id: "spring-0314",
    event: "春分手作市集",
    venue: "滨江公园·东草坪",
    city: "杭州",
    date: "2026-03-14",
    slots: [
      ["handmade", 6, 12, "近主入口，树荫下，可接 220V 电源", ["手作", "文创", "亲子"]],
      ["food", 2, 4, "需自备灭火器与食材保温箱，提供上下水", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 3, 6, "靠河步道一侧，人流量较高", ["复古", "旧物", "黑胶"]],
      ["workshop", 1, 2, "带遮阳棚的独立区域，可容纳 10 人", ["体验", "手作课"]],
    ],
  },
  {
    id: "spring-0315",
    event: "春分手作市集",
    venue: "滨江公园·东草坪",
    city: "杭州",
    date: "2026-03-15",
    slots: [
      ["handmade", 4, 12, "近主入口，树荫下，可接 220V 电源", ["手作", "文创", "亲子"]],
      ["food", 1, 4, "需自备灭火器与食材保温箱，提供上下水", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 2, 6, "靠河步道一侧，人流量较高", ["复古", "旧物", "黑胶"]],
      ["workshop", 1, 2, "带遮阳棚的独立区域，可容纳 10 人", ["体验", "手作课"]],
    ],
  },
  {
    id: "farmer-0321",
    event: "城市农夫周末市集",
    venue: "青禾农场·北区",
    city: "杭州",
    date: "2026-03-21",
    slots: [
      ["handmade", 5, 8, "农场入口右手边，可接水", ["手作", "亲子", "农夫市集"]],
      ["food", 3, 5, "需使用农场指定油污回收桶", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 0, 4, "本期已满，可候补", ["复古", "旧物"]],
      ["workshop", 2, 3, "棚内场地，含桌椅", ["体验", "手作课"]],
    ],
  },
  {
    id: "farmer-0322",
    event: "城市农夫周末市集",
    venue: "青禾农场·北区",
    city: "杭州",
    date: "2026-03-22",
    slots: [
      ["handmade", 2, 8, "农场入口右手边，可接水", ["手作", "亲子", "农夫市集"]],
      ["food", 0, 5, "本期已满，可候补", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 1, 4, "靠近谷仓，遮阳", ["复古", "旧物"]],
      ["workshop", 1, 3, "棚内场地，含桌椅", ["体验", "手作课"]],
    ],
  },
  {
    id: "lake-0328",
    event: "金鸡湖春日生活节",
    venue: "金鸡湖·月光码头",
    city: "苏州",
    date: "2026-03-28",
    slots: [
      ["handmade", 8, 10, "湖畔步道，风大请带配重", ["手作", "文创", "湖畔"]],
      ["food", 4, 6, "提供独立电源，不可明火", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 5, 8, "临湖区域，适合陈列", ["复古", "旧物", "黑胶"]],
      ["workshop", 2, 4, "有遮阳顶棚", ["体验", "手作课"]],
    ],
  },
  {
    id: "lake-0329",
    event: "金鸡湖春日生活节",
    venue: "金鸡湖·月光码头",
    city: "苏州",
    date: "2026-03-29",
    slots: [
      ["handmade", 5, 10, "湖畔步道，风大请带配重", ["手作", "文创", "湖畔"]],
      ["food", 1, 6, "提供独立电源，不可明火", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 3, 8, "临湖区域，适合陈列", ["复古", "旧物", "黑胶"]],
      ["workshop", 1, 4, "有遮阳顶棚", ["体验", "手作课"]],
    ],
  },
  {
    id: "dock-0411",
    event: "老码头复古节",
    venue: "十六铺码头·B 区",
    city: "上海",
    date: "2026-04-11",
    slots: [
      ["vintage", 5, 15, "老仓库改造空间，层高 6 米", ["复古", "旧物", "黑胶"]],
      ["handmade", 2, 8, "靠近舞台，音量较大", ["手作", "文创"]],
      ["food", 2, 4, "限轻食与饮品，不可明火", ["轻食", "咖啡"]],
      ["workshop", 1, 2, "需提前一天布场", ["体验", "手作课"]],
    ],
  },
  {
    id: "dock-0412",
    event: "老码头复古节",
    venue: "十六铺码头·B 区",
    city: "上海",
    date: "2026-04-12",
    slots: [
      ["vintage", 4, 15, "老仓库改造空间，层高 6 米", ["复古", "旧物", "黑胶"]],
      ["handmade", 1, 8, "靠近舞台，音量较大", ["手作", "文创"]],
      ["food", 1, 4, "限轻食与饮品，不可明火", ["轻食", "咖啡"]],
      ["workshop", 1, 2, "需提前一天布场", ["体验", "手作课"]],
    ],
  },
  {
    id: "maker-0501",
    event: "五一造物节",
    venue: "运河文化广场",
    city: "杭州",
    date: "2026-05-01",
    slots: [
      ["handmade", 10, 20, "广场中央，统一搭建", ["手作", "文创", "亲子"]],
      ["food", 5, 8, "需提供食品经营许可证副本", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 7, 12, "复古主题区，统一门头", ["复古", "旧物", "黑胶"]],
      ["workshop", 3, 5, "带舞台的工坊区", ["体验", "手作课"]],
    ],
  },
  {
    id: "maker-0502",
    event: "五一造物节",
    venue: "运河文化广场",
    city: "杭州",
    date: "2026-05-02",
    slots: [
      ["handmade", 7, 20, "广场中央，统一搭建", ["手作", "文创", "亲子"]],
      ["food", 3, 8, "需提供食品经营许可证副本", ["轻食", "咖啡", "烘焙"]],
      ["vintage", 4, 12, "复古主题区，统一门头", ["复古", "旧物", "黑胶"]],
      ["workshop", 2, 5, "带舞台的工坊区", ["体验", "手作课"]],
    ],
  },
];

export const VENUE_AVAILABILITY: readonly VenueSlot[] = DAY_SEEDS.flatMap((day) =>
  day.slots.map(([boothType, remaining, capacity, notes, tags]) => ({
    id: `${day.id}-${boothType}`,
    event: day.event,
    venue: day.venue,
    city: day.city,
    date: day.date,
    boothType,
    remaining,
    capacity,
    notes,
    tags,
  })),
);

export interface VenueSearchFilter {
  query?: string;
  date?: string;
  type?: string;
}

export function searchVenues(filter: VenueSearchFilter = {}): VenueSearchResult[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const date = (filter.date ?? "").trim();
  const type = (filter.type ?? "").trim().toLowerCase();

  const results: VenueSearchResult[] = [];
  for (const slot of VENUE_AVAILABILITY) {
    if (date && slot.date !== date) continue;

    const booth = BOOTH_TYPES.find((candidate) => candidate.id === slot.boothType);
    const boothTypeName = booth?.name ?? slot.boothType;
    if (
      type &&
      slot.boothType.toLowerCase() !== type &&
      boothTypeName.toLowerCase() !== type
    ) {
      continue;
    }

    if (query) {
      const haystack = [
        slot.event,
        slot.venue,
        slot.city,
        slot.notes,
        slot.boothType,
        boothTypeName,
        ...slot.tags,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    results.push({
      id: slot.id,
      event: slot.event,
      venue: slot.venue,
      city: slot.city,
      date: slot.date,
      boothType: slot.boothType,
      boothTypeName,
      price: booth?.price ?? 0,
      currency: booth?.currency ?? "CNY",
      remaining: slot.remaining,
      capacity: slot.capacity,
      notes: slot.notes,
    });
  }

  return results.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.venue.localeCompare(b.venue) ||
      a.boothType.localeCompare(b.boothType),
  );
}

export interface AlmanacEvent {
  name: string;
  date: string;
  venue: string;
  city: string;
  highlight: string;
}

export interface AlmanacEntry {
  month: string;
  season: string;
  weather: string;
  events: readonly AlmanacEvent[];
  tips: readonly string[];
}

export const EVENT_ALMANAC: readonly AlmanacEntry[] = [
  {
    month: "2026-03",
    season: "早春",
    weather: "8–17°C，多小雨；周末午后风力 3–4 级。建议准备防风帐篷与透明雨棚。",
    events: [
      {
        name: "春分手作市集",
        date: "2026-03-14 至 2026-03-15",
        venue: "滨江公园·东草坪",
        city: "杭州",
        highlight: "手作、文创与轻食，预计日均 3000 人次。",
      },
      {
        name: "城市农夫周末市集",
        date: "2026-03-21 至 2026-03-22",
        venue: "青禾农场·北区",
        city: "杭州",
        highlight: "亲子与农夫市集主题，可接水但无大功率电。",
      },
      {
        name: "金鸡湖春日生活节",
        date: "2026-03-28 至 2026-03-29",
        venue: "金鸡湖·月光码头",
        city: "苏州",
        highlight: "湖畔步道，风大需带配重，不适合明火。",
      },
    ],
    tips: ["早晚温差大，备一些暖宝宝", "3 月多阵雨，准备防雨布与压重沙袋", "食品摊位请自备灭火器"],
  },
  {
    month: "2026-04",
    season: "仲春",
    weather: "13–22°C，晴雨相间；午后偶有阵风，室内外摊位都需注意防潮。",
    events: [
      {
        name: "老码头复古节",
        date: "2026-04-11 至 2026-04-12",
        venue: "十六铺码头·B 区",
        city: "上海",
        highlight: "老仓库改造空间，层高 6 米，复古与黑胶摊位为主。",
      },
    ],
    tips: ["仓库内不可明火，轻食以电加热为主", "提前一天布场，注意仓库卸货时间", "周末客流高峰在 13:00–17:00"],
  },
  {
    month: "2026-05",
    season: "暮春",
    weather: "18–26°C，以晴为主；广场日照强，建议自备遮阳伞与饮用水。",
    events: [
      {
        name: "五一造物节",
        date: "2026-05-01 至 2026-05-02",
        venue: "运河文化广场",
        city: "杭州",
        highlight: "广场中央统一搭建，手作、轻食、复古与工坊四区。",
      },
      {
        name: "湖畔咖啡与烘焙周",
        date: "2026-05-16 至 2026-05-17",
        venue: "金鸡湖·月光码头",
        city: "苏州",
        highlight: "咖啡与烘焙主题，轻食摊位优先。",
      },
    ],
    tips: ["五一假期客流大，建议多备零钱与包装袋", "晴天紫外线强，帐篷请配遮阳布", "轻食摊位需携带食品经营许可证副本"],
  },
];

export function getEventAlmanac(month?: string): AlmanacEntry[] {
  if (!month) return [...EVENT_ALMANAC];
  return EVENT_ALMANAC.filter((entry) => entry.month === month);
}
