-- atoms-publish 初始 schema（docs/技术方案/09-发布服务与云数据后端.md §3）
-- 迁移纪律：只增不改；每次 schema 变更新增 000N_*.sql。

CREATE TABLE releases (
  slug             TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL,
  project_id       TEXT NOT NULL,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  html             TEXT NOT NULL,
  manifest         TEXT NOT NULL DEFAULT '{}',
  version          INTEGER NOT NULL,
  size             INTEGER NOT NULL,
  owner_token_hash TEXT,                       -- SHA-256(ownerToken)，R1
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_releases_workspace ON releases(workspace_id);

CREATE TABLE app_records (
  slug       TEXT NOT NULL,
  collection TEXT NOT NULL,
  id         TEXT NOT NULL,
  data       TEXT NOT NULL,          -- 业务字段 JSON（不含 id/createdAt/updatedAt），≤4KB
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (slug, collection, id)
);
CREATE INDEX idx_app_records_coll ON app_records(slug, collection, created_at);

CREATE TABLE app_unique (
  slug       TEXT NOT NULL,
  collection TEXT NOT NULL,
  fields     TEXT NOT NULL,          -- 'slot,phone'（声明顺序）
  value      TEXT NOT NULL,          -- 字段值以 \u001f 连接
  record_id  TEXT NOT NULL,
  PRIMARY KEY (slug, collection, fields, value)
);
CREATE INDEX idx_app_unique_record ON app_unique(slug, collection, record_id);

-- 注意：v1.1 的 app_rate 表已删除（R3/R4），限流改用 Rate Limiting binding
