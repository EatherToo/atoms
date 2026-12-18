CREATE TABLE prebuilt_sites (
  project_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  template TEXT NOT NULL CHECK(template IN ('frontend','fullstack')),
  title TEXT NOT NULL,
  owner_token_hash TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  active_release_id TEXT,
  pages_project TEXT,
  worker_name TEXT,
  database_id TEXT,
  url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE prebuilt_releases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  template TEXT NOT NULL CHECK(template IN ('frontend','fullstack')),
  generation INTEGER NOT NULL,
  source_revision INTEGER NOT NULL,
  source_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  pages_project TEXT,
  pages_deployment_id TEXT,
  worker_name TEXT,
  worker_deployment_id TEXT,
  database_id TEXT,
  url TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  activated_at TEXT,
  UNIQUE(project_id, idempotency_key),
  UNIQUE(slug, generation)
);

CREATE INDEX prebuilt_release_project ON prebuilt_releases(project_id, generation);
