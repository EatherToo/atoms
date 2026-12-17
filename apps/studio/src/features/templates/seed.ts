import marketBoothHtml from "../../../../../seeds/templates/market-booth.html?raw";
import readingClubHtml from "../../../../../seeds/templates/reading-club.html?raw";
import copyLandingHtml from "../../../../../seeds/templates/copy-landing.html?raw";
import ledgerHtml from "../../../../../seeds/templates/ledger.html?raw";

export interface TemplateDef {
  id: string;
  name: string;
  description: string;
  /** lucide-react 导出名（PascalCase），例如 icons[template.icon]。 */
  icon: string;
  html: string;
  seedData?: Record<string, Record<string, unknown>[]>;
  /** 「用一句话生成」示例 prompt，用于 chips。 */
  prompt: string;
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: "market-booth",
    name: "周末市集摊位预约",
    description:
      "选择摊位、填写名字和手机号，名额原子扣减，同一手机号不能重复预约同一摊位。",
    icon: "Store",
    html: marketBoothHtml,
    seedData: {
      slots: [
        { slot: "A1", label: "A1 · 手作木器", left: 3 },
        { slot: "A2", label: "A2 · 手冲咖啡", left: 2 },
        { slot: "B1", label: "B1 · 干花与香氛", left: 2 },
        { slot: "B2", label: "B2 · 手绘明信片", left: 1 },
      ],
    },
    prompt:
      "做一个周末市集摊位预约页：摊位名额有限，报名时原子扣减名额，同一手机号不能重复预约同一摊位。",
  },
  {
    id: "reading-club",
    name: "读书会活动报名",
    description:
      "三场共读任选，邮箱唯一，名额上限 24 人；报名名单支持关键词搜索与按场次筛选。",
    icon: "BookOpen",
    html: readingClubHtml,
    prompt:
      "做一个读书会报名页：三场活动可选，邮箱不能重复报名，名额上限 24 人，名单可以搜索并按场次筛选。",
  },
  {
    id: "copy-landing",
    name: "AI 商品文案落地页",
    description:
      "纯展示落地页：输入商品、品类和语气，用本地句式随机生成标题、卖点与收尾文案，不联网。",
    icon: "Sparkles",
    html: copyLandingHtml,
    prompt:
      "做一个商品文案落地页：输入商品名、品类和语气，用本地句式生成标题、卖点和收尾文案，不调用外部接口。",
  },
  {
    id: "ledger",
    name: "轻量记账本",
    description:
      "随手记一笔，按分类汇总统计，可按金额排序，并支持删除记录。",
    icon: "Wallet",
    html: ledgerHtml,
    prompt:
      "做一个轻量记账本：记录金额、分类和备注，按分类汇总统计，可以按金额排序并删除记录。",
  },
];
