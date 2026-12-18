import { expect, it } from "vitest";
import config from "../../../vite.config";
import headers from "../../../public/_headers?raw";

for (const [name, expected] of Object.entries({
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
})) {
  it(`sets ${name} in Studio dev`, () => {
    expect(config.server?.headers?.[name]).toBe(expected);
  });
  it(`sets ${name} in Studio static assets`, () => {
    expect(headers).toContain(`${name}: ${expected}`);
  });
}
