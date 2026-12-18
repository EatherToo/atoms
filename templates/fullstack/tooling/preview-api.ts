import type { Plugin } from "vite";

export function previewApi(): Plugin {
  return {
    name: "local-task-api",
    apply: "serve",
    configureServer(server) {
      type Preview = typeof import("@app/api/preview").preview;
      let current: { factory: Preview; app: ReturnType<Preview> } | undefined;
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !/^\/api(?:\/|\?|$)/.test(req.url)) return next();
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 16384) { res.writeHead(413).end(); return; }
            chunks.push(chunk);
          }
          const body = chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined;
          const { preview } = await server.ssrLoadModule("@app/api/preview") as { preview: Preview };
          if (current?.factory !== preview) current = { factory: preview, app: preview() };
          const response = await current.app.request(req.url, { method: req.method, body });
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(await response.text());
        } catch (err) { next(err); }
      });
    },
  };
}
