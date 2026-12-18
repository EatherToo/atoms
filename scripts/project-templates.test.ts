import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe.each(["frontend", "fullstack"])("standalone %s template", (id) => {
  const root = join(import.meta.dirname, "..", "templates", id);
  const text = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
  const json = (name: string) => JSON.parse(text(name) || "{}");
  const packages = id === "frontend" ? ["ui", "web"] : ["api", "contracts", "ui", "web"];

  it("exports a self-contained workspace with a frozen dependency graph", () => {
    expect(json("atoms.project.json")).toMatchObject({ templateId: id, templateVersion: "1.0.0" });
    expect(json("package.json")).toMatchObject({ packageManager: "pnpm@10.26.0", scripts: {
      dev: expect.any(String), check: expect.any(String), build: expect.any(String),
    } });
    expect(text("pnpm-workspace.yaml")).toContain("packages/*");
    const lock = text("pnpm-lock.yaml");
    expect(lock).not.toContain("@atoms/");
    for (const pkg of packages) {
      expect(lock).toContain(`packages/${pkg}:`);
      expect(json(`packages/${pkg}/package.json`).name).toBe(`@app/${pkg}`);
    }
    expect(readdirSync(join(root, "packages")).filter(n => !n.startsWith(".")).sort()).toEqual(packages);
  });

  it("uses one React instance and keeps the Worker out of browser dependencies", () => {
    const web = json("packages/web/package.json");
    expect(web.dependencies).toMatchObject({ "@app/ui": "workspace:*", react: /^19\./, zustand: /^5\./ });
    expect(web.dependencies).not.toHaveProperty("@app/api");
    expect(web.devDependencies.vite).toMatch(/^7\./);
    const ui = json("packages/ui/package.json");
    expect(ui.peerDependencies.react).toBeTruthy();
    expect(ui.dependencies["@radix-ui/react-dialog"]).toBeTruthy();
  });

  it("ships server resources only for the fullstack application", () => {
    const lock = text("pnpm-lock.yaml");
    if (id === "frontend") {
      expect(lock).not.toMatch(/wrangler@|hono@|@cloudflare\/workers-types/);
      expect(text("packages/web/src/data/local-tasks.ts")).toBeTruthy();
      return;
    }
    expect(json("packages/api/wrangler.jsonc").d1_databases).toEqual([expect.objectContaining({ binding: "DB" })]);
    expect(text("packages/api/migrations/0001_tasks.sql")).toMatch(/CREATE TABLE IF NOT EXISTS tasks/i);
    expect(text("tooling/preview-api.ts")).toBeTruthy();
  });

  it("splits production builds into browser-run Vite commands without Wrangler", () => {
    const scripts = json("package.json").scripts;
    expect(scripts["build:web"]).toEqual(expect.any(String));
    expect(scripts.build).toContain("build:web");
    if (id === "frontend") {
      expect(scripts["build:worker"]).toBeUndefined();
      expect(scripts.build).not.toMatch(/wrangler/i);
      return;
    }
    expect(scripts["build:worker"]).toEqual(expect.stringMatching(/vite/i));
    expect(scripts.build).toContain("build:worker");
    expect(scripts.build).not.toMatch(/wrangler/i);
    expect(json("packages/api/package.json").scripts.build).toMatch(/vite/i);
    expect(json("packages/api/package.json").scripts.build).not.toMatch(/wrangler/i);
    const config = text("packages/api/vite.config.ts");
    expect(config).toMatch(/src\/worker\.ts/);
    expect(config).toMatch(/worker\.js/);
    expect(config).toMatch(/format\s*:\s*["']es["']/);
  });
});
