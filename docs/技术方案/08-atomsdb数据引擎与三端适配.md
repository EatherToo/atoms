# 08 · `atoms.db` 数据引擎与三端适配

> 依赖：02 · 06
> 产出：`packages/app-runtime`（共用纯引擎 + 三端 shim + `compose*Html` + 协议类型 + CSP 常量）
> 吸收 P0 修订：R2（字段名白名单 + `$inc` 语义）

---

## 1. 目标与边界

**做**：`window.atoms.db` 的 API 契约；**三端共用**的纯函数引擎（查询 / 校验 / 唯一 / 原子）；三端适配器（预览桥 RPC / 发布 remote shim / 导出 local shim）；统一错误码；`composePreviewHtml` / `composePublishHtml` / `composeExportHtml`；CSP 常量。

**不做**：云端路由与 D1 操作（在 09，但**复用本模块的纯函数**）；宿主侧消息校验（在 06）。

---

## 2. 对生成应用暴露的 API

```ts
type AtomsDbRecord = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string };

interface AtomsDbQuery {
  where?: Record<string, string | number | boolean | null>;  // 等值，≤5 键
  orderBy?: [string, 'asc' | 'desc'];                        // createdAt / updatedAt / 业务字段
  limit?: number;                                            // 1..500，默认 500
  offset?: number;                                           // ≥0，默认 0
}

interface AtomsCollection {
  list(query?: AtomsDbQuery): Promise<AtomsDbRecord[]>;
  get(id: string): Promise<AtomsDbRecord | null>;
  count(where?: Record<string, string | number | boolean | null>): Promise<number>;
  insert(record: Record<string, unknown>): Promise<AtomsDbRecord>;
  update(id: string, patch: Record<string, unknown>): Promise<AtomsDbRecord | null>;
  remove(id: string): Promise<boolean>;
}

interface AtomsAppGlobal {
  db: {
    collection(name: string): AtomsCollection;
    inc(n: number, opts?: { min?: number }): { $inc: number; $min?: number };
  };
}
```

三端应用侧 `list()` **统一返回数组**（云端接口响应 `{items,total}`，remote shim 取 `items`）。需要总数时用 `count(where)`。

### 2.1 保留字段

`id` / `createdAt` / `updatedAt` 由存储层生成：
- `insert` 输入中含保留字段 → **静默忽略**（不报错，避免模型生成的代码因多余字段失败）。
- `update` 的 `patch` 含保留字段 → **`DB_VALIDATION`**（明确拒绝，因为 patch 语义是「我要改这个字段」）。

### 2.2 `id` 生成

`r<base36(now)><rand4>`，例如 `r1k2j3x9f2a`。本地与云端同规则。云端并发冲突概率极低（同一毫秒 + 4 位随机 = 1/1.6M），冲突时重试 1 次。

### 2.3 错误

```ts
class AtomsDbError extends Error { code: DbErrorCode }
type DbErrorCode = 'DB_VALIDATION' | 'DB_UNIQUE' | 'DB_LIMIT' | 'DB_RATE_LIMITED' | 'DB_NETWORK' | 'DB_TIMEOUT';
```

| code | 触发 |
| --- | --- |
| `DB_VALIDATION` | 集合名/字段名非法、保留字段被 patch、记录非普通对象、不可 JSON 序列化、字段数 > 32、嵌套深度 > 3、`$inc` 目标非数值、`$inc` 结果低于 `$min`、query 参数非法 |
| `DB_UNIQUE` | 唯一约束冲突 |
| `DB_LIMIT` | 单条 > 4KB、集合条数 > `maxRows`、集合数 > 8、请求体 > 16KB |
| `DB_RATE_LIMITED` | 云端限流（预览/导出不触发） |
| `DB_NETWORK` | 发布页断网 / 非 2xx 且无法解析 |
| `DB_TIMEOUT` | 预览桥 5s / 云端 10s |

**404 的统一处理**：`get` 返回 `null`；`update` 返回 `null`；`remove` 返回 `false`——**不抛错**。云端接口本身返回 `404 NOT_FOUND`，由 shim 层转成上述返回值，让应用代码更简单（与本地引擎一致）。

---

## 3. 共用纯引擎（`@atoms/app-runtime/engine`）

**这一层是三端语义一致的唯一保证**。纯函数、无 DOM、无网络依赖，Worker 直接 import。

```
packages/app-runtime/src/engine/
├─ limits.ts       # 常量：MAX_COLLECTIONS=8, MAX_ROWS=500, MAX_RECORD_BYTES=4096,
│                  #       MAX_FIELDS=32, MAX_DEPTH=3, MAX_WHERE_KEYS=5, MAX_BODY_BYTES=16384,
│                  #       MAX_INITIAL_DATA_BYTES=307200
├─ names.ts        # COLLECTION_RE, FIELD_NAME_RE, RESERVED_FIELDS, assertCollectionName, assertFieldName
├─ validate.ts     # validateRecord, validatePatch, validateQuery, validateManifest, measureDepth
├─ query.ts        # applyQuery(rows, q) —— 语义规范 + 云端降级路径
├─ unique.ts       # uniqueKeysOf(record, uniqueSpecs) → string[]；valueKey(fields, record)
├─ atomic.ts       # applyInc(current, $inc, $min) → { ok, next } | { ok:false, reason }
└─ index.ts
```

### 3.1 名称校验（R2）

```ts
export const COLLECTION_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const RESERVED_FIELDS = new Set(['id', 'createdAt', 'updatedAt']);

export function assertFieldName(name: string): void {
  if (!FIELD_NAME_RE.test(name)) throw new AtomsDbError('DB_VALIDATION', `非法字段名：${name}`);
  if (RESERVED_FIELDS.has(name)) throw new AtomsDbError('DB_VALIDATION', `保留字段不可写入：${name}`);
}
```

**这是 R2 的核心**：字段名白名单保证 JSON path 拼接（`$.<field>`）在云端 SQL 中安全，无需额外转义。三端共用同一函数。`assertFieldName` 同时用于：记录字段、patch 字段、`where` 键、`orderBy` 字段、manifest 的 `unique` 字段。

### 3.2 记录校验

```ts
export function validateRecord(input: unknown): Record<string, unknown>  // 抛 DB_VALIDATION / DB_LIMIT
```

规则：
- 必须是普通对象（`typeof === 'object' && !Array.isArray && proto === Object.prototype`）。
- 可 JSON 序列化（`JSON.stringify` 不抛错；`undefined` 值字段被丢弃；`Date` 序列化为 ISO 字符串；函数 / Symbol / 循环引用 → `DB_VALIDATION`）。
- 字段数 ≤ 32（不含保留字段）。
- 嵌套深度 ≤ 3（`measureDepth`：对象/数组每层 +1）。
- 序列化后 ≤ 4096 字节（`new TextEncoder().encode(json).length`）。
- 每个字段名通过 `assertFieldName`（保留字段静默忽略）。
- 值为 `NaN` / `Infinity` → `DB_VALIDATION`（JSON 无法表达）。

### 3.3 patch 校验

```ts
export function validatePatch(patch: unknown): { plain: Record<string, unknown>; incs: Record<string, { $inc: number; $min?: number }> }
```

- 顶层字段名通过 `assertFieldName`；**含保留字段 → `DB_VALIDATION`**。
- 原子操作对象：`{ $inc: number, $min?: number }`（`$inc` 必须是有限数；`$min` 必须是有限数）。
- **原子操作只允许出现在 patch 的顶层字段**（`atoms.db.inc` 用于顶层字段）；嵌套对象内的 `$inc` → `DB_VALIDATION`。
- 普通字段做浅合并（整体替换该字段值，不做深度合并）。
- 同一字段不能既是普通值又是原子操作。

### 3.4 query 校验

```ts
export function validateQuery(q: unknown): NormalizedQuery
```

- `where`：≤ 5 键；键通过字段名正则（允许保留字段作为查询键）；值类型限 `string | number | boolean | null`（有限数）。
- `orderBy`：`[field, 'asc'|'desc']`；field 通过字段名正则（允许保留字段）。
- `limit`：整数 1..500，默认 500。
- `offset`：整数 ≥ 0，默认 0。

### 3.5 排序（沿用 v1.1）

```ts
// applyQuery 内部
function compare(a: unknown, b: unknown): number {
  const ea = a === null || a === undefined, eb = b === null || b === undefined;
  if (ea && eb) return 0;
  if (ea) return 1;        // null / 缺省 排末尾
  if (eb) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}
```

`orderBy` 最终比较器追加 `id` 兜底保证稳定：

```ts
const cmp = (x, y) => compare(x[field], y[field]) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
rows.sort(asc ? cmp : (x, y) => -cmp(x, y));   // id 兜底不随 desc 反转
```

> ⚠️ 已知限制（R13 搁置）：`localeCompare` 在浏览器与 Workers ICU 下结果可能不同，且混合类型（数字 vs 字符串）未定义全序。**云端因此不对业务字段排序做 SQL 下推**（见 `09` §5.3），只在内存里用本函数排序，三端仍保持一致。改进方向是改用确定性比较器（类型优先级 + 码点比较），之后才可下推业务字段排序。

### 3.6 `applyQuery`

```ts
export function applyQuery<T extends AtomsDbRecord>(rows: T[], q: NormalizedQuery): T[]
```

1. `where` 全等匹配（`null` 匹配「值为 null」或「字段缺省」）。
2. `orderBy`（缺省按 `createdAt asc`）。
3. `offset` / `limit`。

**双重角色**：
- **语义规范**：单测以它为基准，云端下推实现必须与它对拍一致。
- **降级路径**：云端 SQL 不可用时，取全量行后用它过滤。

### 3.7 唯一约束

```ts
export function valueKey(fields: string[], record: Record<string, unknown>): string
// 字段值以 \u001f 连接；null/缺省 → 空串；值中的 \u001f 替换为 \u001e（避免歧义）
export function uniqueKeysOf(record, specs: string[][]): { fields: string; value: string }[]
```

- `specs` 为 manifest 声明的 `unique` 组合数组（如 `[['slot','phone'], ['email']]`）。
- 每个组合生成一个键；`fields` 用 `,` 连接（按声明顺序），`value` 用 `\u001f` 连接。
- 任一组合冲突 → `DB_UNIQUE`。
- **缺省/null 字段参与唯一键**（空串），即「`['slot','phone']` 中 phone 缺省」也算一个唯一组合。

### 3.8 `$inc` 语义（R2）

```ts
export function applyInc(current: unknown, $inc: number, $min?: number): { ok: true; next: number } | { ok: false; reason: string }
```

- `current` 为 `number`（有限）或**缺省 / null** → 视为 0。
- `current` 为 string / boolean / object → `DB_VALIDATION('字段类型不可增减')`。
- `next = current + $inc`；若 `next < $min`（声明了 `$min`）→ `DB_VALIDATION('低于最小值')`，**不写入**。
- 不声明 `$min` 时允许为负。

云端 SQL 与本函数在边界用例上必须结果一致（`09` §5.5）。

---

## 4. 三端适配器

| 场景 | 适配器 | 存储 | 注入方式 |
| --- | --- | --- | --- |
| 预览（Studio iframe） | 预览桥 RPC | Studio IndexedDB（`appData`，按 projectId 隔离） | `composePreviewHtml` 注入桥脚本 |
| 发布页 `/s/:slug` | **remote shim**（同源 fetch） | Cloudflare D1 | `composePublishHtml` 注入 |
| 导出 HTML（离线） | **local shim**（localStorage） | 浏览器 localStorage | `composeExportHtml` 注入 |

三者**共用**：API 表面、错误码、名称校验、`$inc` 语义、限额常量、排序函数。区别只在「记录存在哪、怎么取」。

### 4.1 预览桥（`bridge`）

桥脚本内的 `atoms.db` 实现为 RPC 客户端（见 `06` §4.3）；宿主 `previewHost` 收到 `db:req` 后：

```ts
// 伪代码（宿主侧）
async function handleDbReq(projectId: string, req: DbReq): Promise<DbRes> {
  const spec = manifestOf(projectId).collections[req.collection];
  if (!spec) return err('DB_VALIDATION', `未声明的集合：${req.collection}`);
  switch (req.method) {
    case 'list':   return ok(await appDataStore.list(projectId, req.collection, validateQuery(req.args.query)));
    case 'get':    return ok(await appDataStore.get(projectId, req.collection, req.args.id));
    case 'count':  return ok(await appDataStore.count(projectId, req.collection, validateQuery({ where: req.args.where }).where));
    case 'insert': return ok(await appDataStore.insert(projectId, req.collection, validateRecord(req.args.record), spec));
    case 'update': return ok(await appDataStore.update(projectId, req.collection, req.args.id, validatePatch(req.args.patch), spec));
    case 'remove': return ok(await appDataStore.remove(projectId, req.collection, req.args.id));
  }
}
```

`appDataStore` 内部用 Dexie `readwrite` 事务保证读改写的原子性（`03` §6）。

**超时**：桥侧 5s 未收到 `db:res` → reject `DB_TIMEOUT`。

### 4.2 remote shim（发布页）

注入的 shim 脚本（目标 ≤ 4KB minified）：

```js
(function(){
  const slug = document.querySelector('meta[name="atoms-slug"]')?.content || location.pathname.split('/')[2];
  const base = `/s/${encodeURIComponent(slug)}/api/db`;
  async function call(method, path, body, query) {
    const url = base + path + (query ? '?' + new URLSearchParams(query).toString() : '');
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10000);
    let res;
    try {
      res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: ac.signal });
    } catch (e) {
      clearTimeout(t);
      throw dbErr(e.name === 'AbortError' ? 'DB_TIMEOUT' : 'DB_NETWORK', e.message);
    }
    clearTimeout(t);
    const json = await res.json().catch(() => null);
    if (!json) throw dbErr('DB_NETWORK', `HTTP ${res.status}`);
    if (!json.ok) throw dbErr(json.error.code, json.error.message);
    return json.data;
  }
  // collection(name) → { list, get, count, insert, update, remove }
  // inc(n, opts) → { $inc: n, $min: opts?.min }
})();
```

URL 映射：

| API | HTTP | shim 返回 |
| --- | --- | --- |
| `list(q)` | `GET /s/:slug/api/db/:collection?where=<json>&orderBy=<field:dir>&limit=&offset=` → `data.items` | `data.items`（数组） |
| `get(id)` | `GET /s/:slug/api/db/:collection/:id` → `data.item`；404 → `null` | `data.item` / `null` |
| `count(where)` | `GET /s/:slug/api/db/:collection/count?where=<json>` → `data.count` | `data.count` |
| `insert(rec)` | `POST /s/:slug/api/db/:collection` body `{record}` → `data.item` | `data.item` |
| `update(id, patch)` | `PATCH /s/:slug/api/db/:collection/:id` body `{patch}` → `data.item`；404 → `null` | `data.item` / `null` |
| `remove(id)` | `DELETE /s/:slug/api/db/:collection/:id` → `data.removed`；404 → `false` | `data.removed` / `false` |

**404 统一为 `null` / `false`**（不抛错），与本地引擎一致。

### 4.3 local shim（导出离线 HTML）

```js
(function(){
  const NS = '__ATOMS_NS__';           // composeExportHtml 注入，如 'p-abc123'
  const key = (c) => `atoms.local.${NS}.${c}`;
  function read(c) { try { return JSON.parse(localStorage.getItem(key(c)) || '[]'); } catch { return []; } }
  function write(c, rows) { localStorage.setItem(key(c), JSON.stringify(rows)); }
  // 复用与 engine 相同的校验/排序/唯一/$inc 逻辑
})();
```

**实现选择**：local shim 需要与 engine 完全一致的语义，最省事且最可靠的做法是**把 `@atoms/app-runtime/engine` 的纯函数打包内联进 shim**（压缩后约 3–4KB），而不是手写一份精简版——手写必然漂移。

- 存储：`localStorage`，键 `atoms.local.<namespace>.<collection>`，值为记录数组 JSON。
- 限额：单集合 500 条、单条 4KB；超限 `DB_LIMIT`（`QuotaExceededError` 也映射为 `DB_LIMIT`）。
- 无网络、无 `DB_RATE_LIMITED`、无 `DB_NETWORK`；操作同步完成但 API 仍返回 Promise。

---

## 5. `compose*Html`

```ts
export function composePreviewHtml(appHtml: string): string   // 06 §3
export function composePublishHtml(appHtml: string, slug: string): string
export function composeExportHtml(appHtml: string, namespace: string): string
```

三者共用的注入工具：

```ts
function injectIntoHead(html: string, { prepend?: string; append?: string }): string
```

- 基于 parse5 定位 `<head>` 的 `startTag.endOffset` / `endTag.startOffset`；**不用正则**。
- 若 HTML 无 `<head>`（模型输出不规范）→ `postProcess` 已保证有；仍缺失则报错（不静默拼字符串）。

### 5.1 `composePublishHtml`

在 `<head>`：
1. **最前**注入 CSP meta（`connect-src 'self'`，与 HTTP 头一致，见 `09` §4）。
2. **末尾**注入 `<meta name="atoms-slug" content="<slug>">`。
3. **末尾**注入 remote shim（`<script id="atoms-runtime">`）。

**体积预算**：48KB 产物 + CSP（约 250B）+ shim（≤ 4KB）必须 ≤ 64KB（`09` 的 `HTML_TOO_LARGE` 阈值）。compose 后断言，超限抛错（Studio 侧提示「该应用体积过大，无法发布」）。

### 5.2 `composeExportHtml`

在 `<head>`：
1. **最前**注入 CSP meta（`connect-src 'none'`）。
2. **末尾**注入 local shim（内联 engine）。

### 5.3 CSP 常量（`protocol.ts`）

```ts
const base = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
export const CSP_PREVIEW = `${base}; connect-src 'none'`;
export const CSP_PUBLISH = `${base}; connect-src 'self'`;      // HTTP 头再追加 frame-ancestors 'none'
export const CSP_EXPORT  = `${base}; connect-src 'none'`;
```

三处共用 `base`，只有 `connect-src` 不同 → 单测断言三者差异仅在 `connect-src` 与 `frame-ancestors`。

---

## 6. 对拍测试（三端语义一致）

`packages/app-runtime/src/__tests__/parity.test.ts`：

对同一组 fixture（记录集 + 操作序列 + query），分别用多种实现执行并断言结果**深度相等**：

| 实现 | 说明 |
| --- | --- |
| `engine` | 纯函数 + 内存数组（基准） |
| `previewBridge` | 走 postMessage（jsdom + mock iframe） |
| `localShim` | 走 localStorage（jsdom） |
| `remoteShim` | 走 fetch（mock fetch，返回与 `09` 的 Worker 路由一致的响应） |
| `worker`（可选） | 真实 `wrangler dev` 实例（集成测试） |

对拍用例：

1. `where` 等值 / null 匹配缺省 / 多键 / 5 键上限 / 6 键拒绝。
2. `orderBy`：字符串（`localeCompare`）、数字、null 末尾、同值 id 兜底稳定、desc。
3. `offset` / `limit` 边界（offset 越界返回空数组、limit=0 拒绝）。
4. `count` 与 `list(q).length` 一致。
5. `$inc`：缺省字段、null、整数、浮点、字符串类型拒绝、`$min` 边界（恰好等于 / 低于）、负值允许。
6. 唯一约束：单字段、多字段组合、缺省字段、冲突后 insert / update 均报 `DB_UNIQUE`；update 唯一字段时旧键被替换。
7. 限额：单条 4KB 边界、字段数 32 边界、嵌套深度 3 边界、集合 500 条边界、请求体 16KB。
8. 保留字段：insert 忽略、update patch 拒绝。
9. 错误码映射：各端抛出的 `code` 一致。
10. 字段名注入型（`a.b` · `x') --` · `a[0]` · `$x` · `id`）三端均 `DB_VALIDATION`。

---

## 7. 验收标准

1. 同一份应用 HTML 在预览 / 发布 / 导出三种环境下 `atoms.db` 行为一致（对拍测试全绿）。
2. 字段名 `a.b` / `x') --` / `id` 写入 → 三端均 `DB_VALIDATION`。
3. `$inc` 对缺省字段首次调用按 0 处理（不是「低于最小值」）。
4. 排序在 Chrome / Safari / Firefox 与 Workers 上结果一致（业务字段排序在云端走内存 `applyQuery`，不下推 SQL）。
5. 发布页断网 → `DB_NETWORK`；10s 无响应 → `DB_TIMEOUT`；应用显示可读错误且已有内容不丢。
6. 导出 HTML 双击打开（`file://`），`atoms.db` 可读写；刷新后数据仍在；超 500 条 → `DB_LIMIT`。
7. `composePublishHtml` 产物大小超 64KB 时抛错而非静默发布。
8. 三处 CSP 常量只有 `connect-src` / `frame-ancestors` 不同（单测断言）。
