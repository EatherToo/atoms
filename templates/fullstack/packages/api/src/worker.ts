import { createApp } from "./app";
import { d1Tasks } from "./adapters/d1-tasks";
export default {
  fetch(request, env) { return createApp(d1Tasks(env.DB), env.APP_ORIGIN).fetch(request); },
} satisfies ExportedHandler<{ DB: D1Database; APP_ORIGIN?: string }>;
