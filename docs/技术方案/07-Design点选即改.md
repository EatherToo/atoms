# 07 · Design 点选即改

> 依赖：05 · 06
> 产出：`features/design/{DesignOverlay,DesignPanel,patchClient,useDesignSession}.tsx`、L1 补丁算法、L2 定向修改流程
> 吸收 P0 修订：R7（L2 走 patch 协议）

---

## 1. 目标与边界

**做**：Design 模式开关；悬停/选中高亮覆盖层；浮动编辑面板（文案 / 样式 / AI 修改三 tab）；L1 确定性补丁（0 延迟 0 token）；L2 定向 AI 修改（patch 协议）；撤销；错误与重试。

**不做**：patch 解析与校验（在 05）；桥通信与坐标映射（在 06）；模型调用编排（在 04，本模块构造 L2 请求后交给 runner）。

---

## 2. 交互规格

### 2.1 进入 / 退出

- 进入：工具条 `✧ 编辑`（快捷键 `E`，**输入框聚焦时不触发**）。
- 进入后：iframe 内十字光标；工具条下浅紫提示条 `点选预览中的任意元素直接修改 · Esc 退出`。
- 退出：`Esc` 依次「关面板 → 退出 Design」；再点 `✧ 编辑`；切换 tab 到 Code。

### 2.2 悬停

2px 紫色描边 + 左上标签 `button · 立即预订`（标签在元素上方 6px，超界则放内部）。

### 2.3 选中

- 点击元素 → 实线描边（2px `#6C5CE7`）+ 4 角手柄（纯视觉）+ 元素旁弹出**浮动卡片**（宽 288px）。
- 面板定位：优先元素右侧 +12px；放不下翻左侧；横向都放不下贴画布右下；垂直 clamp 画布内。
- 点击画布空白或元素外 → 取消选中。
- 滚动页面 / 切换设备 / 窗口 resize → 选中重置，提示重新点选。

### 2.4 浮动卡片

```
┌────────────────────────────────────┐
│ button · 立即预订          fid:cta-book│  ← 头部：tag · 文本摘要（省略）+ fid 小徽标
│ [ 文案 ] [ 样式 ] [ ✧ AI 修改 ]      │  ← 3 个 tab
├────────────────────────────────────┤
│ 文案                               │
│ [ 立即预订                        ] │  ← 文本域：debounce 300ms 应用 L1
├────────────────────────────────────┤
│ 样式                               │
│ 主题主色  ■■■■■■■  （应用到全站）    │  ← L1 token: --primary
│ 文字色    ■■■■■■■                   │  ← L1 style: color
│ 背景色    ■■■■■■■                   │  ← L1 style: background-color
│ 圆角      [0] [8] [12] [24] [●999]  │  ← L1 style: border-radius
│ 字号      [−] 16 [+]               │  ← L1 style: font-size
│ 粗细      [B]（切换 600/400）        │  ← L1 style: font-weight
│ 对齐      [左][中][右]              │  ← L1 style: text-align
│ 间距      [−] 12 [+]               │  ← L1 style: padding
├────────────────────────────────────┤
│ AI 修改                            │
│ [ 想让它怎么变？例如：改成下拉选择   ] │  ← textarea + chips 行
│ (改成下拉选择) (更醒目一点) (加一行说明)│
│                        [ 让 Agent 修改 ]│
└────────────────────────────────────┘
```

**文案 tab 禁用条件**：`hasChildElements === true` → 禁用并提示 `该元素包含子元素，请用 AI 修改`。

### 2.5 状态与反馈

| 事件 | 反馈 |
| --- | --- |
| L1 变更 | 立即应用 patch → 重挂预览 → 300ms debounce 后写版本 → toast `已更新 · v4`（含 `撤销`） |
| L2 提交 | 卡片 loading（按钮 `修改中…`，不可重复提交） |
| L2 成功 | 新版本 `AI 编辑 · button` + toast |
| L2 失败 / 校验不过 | 卡片内联红色报错 + `重试`，保留旧版本 |
| patch 被拒 | 提示 `该修改无法应用，请换一种方式` |

---

## 3. 会话状态（`useDesignSession`）

```ts
interface DesignSession {
  on: boolean;
  hovered?: { fid: string; tag: string; label: string; rect: Rect };
  selected?: {
    fid: string; tag: string; label: string; rect: Rect;
    text: string; styles: ComputedStyles; hasChildElements: boolean; page?: string;
  };
  panelTab: 'text' | 'style' | 'ai';
  l2: { status: 'idle' | 'loading' | 'error'; error?: string; instruction: string };
}
```

- 选中时**快照** `styles`（来自 `design:select`）；后续 hover 更新 rect，不覆盖 styles（除非重新选中）。
- `design:clear` / resize / 设备切换 → `selected = undefined`。
- Design 关闭 → 清空全部。
- 每次 patch 后预览重挂 → `selected` 被清空（重挂后需要重新点选）。

---

## 4. L1 确定性补丁（`@atoms/design-patch`）

```ts
export type L1Op =
  | { kind: 'text'; fid: string; text: string }
  | { kind: 'style'; fid: string; prop: StyleProp; value: string }
  | { kind: 'token'; name: '--primary' | '--radius' | ...; value: string };

export function applyL1Patch(html: string, op: L1Op): { ok: true; html: string } | { ok: false; reason: string }
```

### 4.1 `text`

1. `buildElementMap(html)` 取 `fid` 的 `ElementInfo`。
2. 若 `hasElementChildren` → 拒绝（`该元素包含子元素`）。
3. 定位该元素的**直接文本节点**（parse5 `childNodes` 中 `nodeName === '#text'` 的节点），取其 `sourceCodeLocation`（`startOffset` / `endOffset`）。
4. 用 `op.text` 替换该区间（保留标签、属性、周围空白格式）。
5. 元素无文本节点（空元素）→ 在 `startTag.endOffset` 处插入文本。
6. 多个文本节点（元素含多个非空文本）→ 替换第一个非空，其余清空为 `''`（保留结构）。

### 4.2 `style`（沿用 v1.1 §3.4.3）

**不修改原标记**，在 `<head>` 末尾 upsert `<style id="atoms-design">`：

```css
/* 规则形态 */
[data-fid="cta-book"]{ color: #FFFFFF !important; border-radius: 12px !important; }
```

- 同 fid 多属性合并在同一规则块。
- `prop` 白名单：`color` / `background-color` / `border-radius` / `font-size` / `font-weight` / `text-align` / `padding`。
- 值校验：`color` / `background-color` 只接受 `#rgb` / `#rrggbb` / `rgb()` / `rgba()` / `hsl()` / `var(--x)`；`font-size` 接受 `Npx`；`font-weight` 只接受 `400|500|600|700`；`border-radius` 接受 `Npx` 或 `999px`；`text-align` 接受 `left|center|right`；`padding` 接受 `Npx` 或 `Npx Npx`。
- 样式块位置：`<head>` 末尾（在应用 `<style>` 之后）。

> ⚠️ 已知限制（R9 搁置）：`!important` 会连 `:hover` / `:active` / `:focus` 一起覆盖，改背景色后按钮的交互态会消失。改进方向是改用 `[data-fid="x"][data-fid]{...}`（特异性 0,2,0，不加 `!important`），并要求应用 CSS 不使用 `!important`。

### 4.3 `token`

同块内 upsert `:root{--primary:<value>}`（置于 `#atoms-design` 顶部）。只允许 `:root` 中已存在或属于默认契约的变量名（`--primary` / `--bg` / `--surface` / `--text` / `--muted` / `--radius`）。

### 4.4 校验（每次 patch 后）

| 校验 | 失败处理 |
| --- | --- |
| parse5 解析新 HTML 无新增错误 | 拒绝 |
| fid 集合完全一致（L1 不允许增删 fid） | 拒绝 |
| 长度增长 ≤ 4KB | 拒绝 |
| `op` 的值格式合法 | 拒绝 |

拒绝 → toast `该修改无法应用，请换一种方式`，不写版本。

### 4.5 输出

新完整 HTML 字符串（未触及字节完全不变）。

### 4.6 提交流程

```ts
async function commitL1(op: L1Op) {
  const r = applyL1Patch(currentHtml, op);
  if (!r.ok) return toast(r.reason);
  // 立即应用 + 重挂预览（沿用 v1.1：patch → 新 HTML → 写入版本 → iframe 重渲染）
  applyPreviewHtml(r.html);                                  // 06 §7
  scheduleCommit({ html: r.html, label: `L1 · ${labelOf(op)}`, source: 'l1', meta: extractMeta(r.html) });
}
```

`scheduleCommit` 用 300ms debounce 合并连续变更（同 fid 同 prop 的连续拖拽/输入合并为一次版本）。

---

## 5. L2 定向 AI 修改

### 5.1 上下文拼装（`designBridge.buildL2Request`）

```ts
interface L2Context {
  targetFid: string;
  instruction: string;
}
function buildL2Request(html: string, ctx: L2Context): { prompt: string; targetFids: string[] }
```

拼入 prompt 的内容（总量目标 ≤ 4KB）：

| # | 内容 | 上限 |
| --- | --- | --- |
| ① | 目标元素 `outerHTML` | 1.5KB（超出截断并标注 `…（已截断）`） |
| ② | 父元素 `outerHTML`（含目标，用于理解上下文） | 1KB |
| ③ | 命中元素的 CSS 规则文本：用 css-tree 解析所有 `<style>` 块，按选择器匹配目标元素 | 1KB |
| ④ | 目标元素的 `data-fid` 子树 fid 列表（提示模型保留） | 0.5KB |
| ⑤ | 指令 + 语义 chips | — |

**不拼入完整 HTML**——完整 HTML 由 `04` §4 的 `<current_app>` 块提供。

### 5.2 Prompt 模板

```
你正在修改一个已生成的单文件网页应用中的一部分。

目标元素 fid：{fid}
目标元素当前 HTML：
{outerHTML}

父元素 HTML（仅供理解上下文，不要修改）：
{parentOuterHTML}

相关 CSS 规则：
{cssRules}

目标元素子树内的 fid（必须保留，除非你有意删除）：
{childFids}

用户要求：{instruction}

请只输出一个 <atoms-patch> 块（协议见下），只修改 fid="{fid}" 及其子树；
保留其它所有元素的 data-fid 不变；不要重做整体风格。
若无法用 patch 表达（例如需要新增大区块），才输出完整的 ```html 代码块。

<atoms-patch> 协议：
[
  { "fid": "<目标 fid>", "html": "<新的 outerHTML>", "css": "<可选，追加的 CSS 规则>", "note": "<一句话说明>" },
  { "fid": "<新元素 fid>", "insert": { "after": "<锚点 fid>" }, "html": "<新元素 outerHTML>", "note": "..." }
]
```

### 5.3 流程

```ts
async function runL2(ctx: L2Context) {
  setL2({ status: 'loading' });
  const { prompt, targetFids } = buildL2Request(currentHtml, ctx);
  const res = await runner.run({ projectId, text: prompt, mode: 'l2', l2Context: { targetFids } }, hooks);
  if (res.ok) { setL2({ status: 'idle' }); toast(`已更新 · v${res.versionN}`); }
  else { setL2({ status: 'error', error: res.error.message }); }   // 面板内联报错 + 重试
}
```

要点：
- **沿用 v1.1 §6.4**：L2 复用 `runner.ts` 的普通消息流程，因此**会在聊天流留一条 assistant 消息**（4 阶段卡 + 产物卡）。R26（改为不留痕）已搁置。
- 版本 `source: 'l2'`，label `AI 编辑 · {tag}`（tag 取目标元素标签）。
- 校验链（`05` §4.4）：`validateTargetedPatch(old, new, targetFids)` → 不通过则把原因回给模型重试 1 次 → 仍失败则面板报错、保留旧版本。
- L2 与普通对话共用状态机：`running` 期间不可并发（面板按钮禁用）。
- L2 成功后 → 重挂 srcdoc + 清空 Design 选中（元素可能已变）。

---

## 6. 撤销

| 入口 | 行为 |
| --- | --- |
| toast `撤销` | `restoreVersion(projectId, draftVersion - 1)` |
| `⌘Z` | 同上（全局拦截，R24 焦点判定已搁置） |
| 撤销后 | 记录新版本（label `撤销回 v{n}`），不删历史；预览重挂 |

L1 debounce 期间（300ms 内）按 `⌘Z` → 先 flush 待提交变更，再撤销。

---

## 7. 覆盖层实现（`DesignOverlay`）

- 绝对定位在画布容器内，`pointer-events: none`（面板除外，`pointer-events: auto`）。
- 高亮框：`div` + `border: 2px solid #6C5CE7` + `border-radius: 2px`；hover 用虚线/半透明，selected 用实线。
- 标签：`div` + `background: #6C5CE7` + `color: #fff` + `font: 11px/1.4` + `padding: 2px 6px` + `border-radius: 4px`。
- 4 角手柄：4 个 8×8 白底紫边小方块（纯视觉，不支持拖拽缩放——本期不做）。
- 位置由 `mapRect(iframeRect, rect)` 计算（`06` §5.1）。
- 面板溢出处理：`clamp(panelRect, canvasRect, gap=12)`。

**性能**：hover 高亮用 `transform: translate()` + 固定尺寸 `div`（不触发 layout）；`will-change: transform`。

---

## 8. 验收标准

1. 点标题改文案 → 文字变化 → toast `已更新 · vN` → `撤销` 可回退。
2. 改主题主色 → 全站 `--primary` 生效（所有使用变量的元素同时变色）。
3. 改文字色 / 背景色 / 圆角 / 字号 / 粗细 / 对齐 / 间距 → 仅目标元素变化。
4. 切到 Code 视图，能看到 `<style id="atoms-design">` 中新增的 `[data-fid="x"]{...!important}` 规则。
5. AI 修改「把按钮改成下拉选择」→ 只有该按钮区域变化，其它区域外观与 fid 完全不变；聊天流新增一条 assistant 消息（4 阶段卡 + 产物卡）。
6. L2 校验不通过（如模型删了外部 fid）→ 自动重试 1 次 → 仍失败则面板内联报错，旧版本保留。
7. 元素含子元素时，文案 tab 禁用并提示。
8. Esc 依次：关面板 → 退出 Design；退出后 iframe 内应用交互恢复正常（点击按钮有反应）。
9. 手机框模式下高亮框与元素对齐；滚动后选中被清除并提示重新点选。
10. 连续拖动字号（10 次）→ 只产生 1 个版本（debounce 合并）。
11. 已知限制已确认：改背景色后按钮 `:hover` 效果消失（`!important` 覆盖，R9 搁置）；每次 L1 变更后预览重挂，应用内表单输入值丢失（R8 搁置）。
