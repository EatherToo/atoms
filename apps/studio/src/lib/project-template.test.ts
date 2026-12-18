import { expect, it } from "vitest";
import { loadProjectTemplate } from "./project-template";

it.each(["frontend", "fullstack"] as const)("loads the independent %s workspace as raw text", async template => {
  const files = await loadProjectTemplate(template);
  expect(files["pnpm-lock.yaml"]).toContain("lockfileVersion");
  expect(files["packages/web/src/main.tsx"]).toContain("react");
  expect(Boolean(files["packages/api/package.json"])).toBe(template === "fullstack");
  expect(Object.keys(files).some(path => /(^|\/)(dist|node_modules|\.wrangler)\//.test(path))).toBe(false);
  expect(Object.values(files).every(text => typeof text === "string")).toBe(true);
});
