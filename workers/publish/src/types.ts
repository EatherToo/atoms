export interface Env {
  DB: D1Database;
  PUBLISH_KEY?: string;
  ADMIN_TOKEN?: string;
  STUDIO_ORIGIN?: string;
  RL_PUBLISH?: RateLimit;
  RL_APP_WRITE?: RateLimit;
  RL_APP_READ?: RateLimit;
}

export type AppEnv = { Bindings: Env };
