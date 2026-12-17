import { expect, it } from "vitest";
import { checkArchitecture, dependencyViolation } from "./check-architecture.mjs";

it("rejects upward and cross-boundary dependencies", () => {
  expect(
    dependencyViolation("packages/agent-loop/src/session.ts", "@atoms/app-runtime"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/agent-loop/src/session.ts", "../../apps/studio/src/main"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/design-patch/src/patch.ts", "react"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/app-runtime/src/engine/query.ts", "dexie"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/connector-spec/src/index.ts", "@atoms/agent-loop"),
  ).toBeTruthy();
  expect(
    dependencyViolation("workers/publish/src/index.ts", "@atoms/app-runtime"),
  ).toBeTruthy();
  expect(
    dependencyViolation("workers/publish/src/index.ts", "../../apps/studio/src/lib/env"),
  ).toBeTruthy();
  expect(
    dependencyViolation("apps/studio/src/lib/env.ts", "../../../workers/publish/src/index"),
  ).toBeTruthy();
});

it("allows downward composition and the DOM-free subpaths", () => {
  expect(
    dependencyViolation("apps/studio/src/agent/runner.ts", "@atoms/agent-loop"),
  ).toBeUndefined();
  expect(
    dependencyViolation("apps/studio/src/agent/artifact.ts", "@atoms/design-patch"),
  ).toBeUndefined();
  expect(
    dependencyViolation("apps/studio/src/bridge/previewHost.ts", "@atoms/app-runtime"),
  ).toBeUndefined();
  expect(
    dependencyViolation("workers/publish/src/routes/appDb.ts", "@atoms/app-runtime/engine"),
  ).toBeUndefined();
  expect(
    dependencyViolation("workers/publish/src/lib/cors.ts", "@atoms/app-runtime/protocol"),
  ).toBeUndefined();
  expect(
    dependencyViolation("packages/app-runtime/src/index.ts", "./engine/index.js"),
  ).toBeUndefined();
});

it("allows the studio to import seed templates as raw assets", () => {
  expect(
    dependencyViolation(
      "apps/studio/src/features/templates/seed.ts",
      "../../../../../seeds/templates/market-booth.html?raw",
    ),
  ).toBeUndefined();
  expect(
    dependencyViolation(
      "apps/studio/src/features/templates/seed.ts",
      "../../../../../seeds/discover/secret.html?raw",
    ),
  ).toBeUndefined();
  expect(
    dependencyViolation("apps/studio/src/features/templates/seed.ts", "../../../../workers/publish/x.html?raw"),
  ).toBeTruthy();
});

it("keeps the current tree free of architecture violations", () => {
  const result = checkArchitecture();
  expect(result.violations).toEqual([]);
});
