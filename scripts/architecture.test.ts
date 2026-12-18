import { expect, it } from "vitest";
import { checkArchitecture, dependencyViolation } from "./check-architecture.mjs";

it.each([
  ["fullstack/packages/web/src/App.tsx", "@app/api"],
  ["fullstack/packages/api/src/app.ts", "@app/ui"],
  ["frontend/packages/web/src/App.tsx", "@app/contracts"],
  ["fullstack/packages/contracts/src/index.ts", "react"],
  ["fullstack/packages/web/src/main.tsx", "../../api/src/app"],
  ["frontend/packages/web/src/App.tsx", "@app/ui/src/Dialog"],
])("rejects invalid template dependency %s -> %s", (file, specifier) => {
  expect(dependencyViolation(`templates/${file}`, specifier)).toBeTruthy();
});

it("rejects upward and cross-boundary dependencies", () => {
  expect(
    dependencyViolation("packages/agent-loop/src/session.ts", "@atoms/connector-spec"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/agent-loop/src/session.ts", "../../apps/studio/src/main"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/connector-spec/src/index.ts", "react"),
  ).toBeTruthy();
  expect(
    dependencyViolation("packages/connector-spec/src/index.ts", "@atoms/agent-loop"),
  ).toBeTruthy();
  expect(
    dependencyViolation("workers/publish/src/index.ts", "@atoms/connector-spec"),
  ).toBeTruthy();
  expect(
    dependencyViolation("workers/publish/src/index.ts", "../../apps/studio/src/lib/env"),
  ).toBeTruthy();
  expect(
    dependencyViolation("apps/studio/src/lib/env.ts", "../../../workers/publish/src/index"),
  ).toBeTruthy();
});

it("allows public internal package entries and template-local imports", () => {
  expect(
    dependencyViolation("apps/studio/src/agent/runner.ts", "@atoms/agent-loop"),
  ).toBeUndefined();
  expect(
    dependencyViolation("apps/studio/src/agent/project-tools.ts", "@atoms/agent-loop"),
  ).toBeUndefined();
  expect(
    dependencyViolation("workers/publish/src/routes/prebuilt.ts", "../../types.js"),
  ).toBeUndefined();
  expect(
    dependencyViolation("templates/fullstack/packages/web/src/App.tsx", "@app/ui"),
  ).toBeUndefined();
});

it("keeps the current tree free of architecture violations", () => {
  const result = checkArchitecture();
  expect(result.violations).toEqual([]);
});
