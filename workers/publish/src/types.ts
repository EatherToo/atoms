export interface Env {
  DB: D1Database;
  CF_ACCOUNT_ID?: string;
  CF_DEPLOY_TOKEN?: string;
  CF_WORKERS_SUBDOMAIN?: string;
  PUBLISH_KEY?: string;
  STUDIO_ORIGIN?: string;
  RL_PUBLISH?: RateLimit;
}

export type AppEnv = { Bindings: Env };
