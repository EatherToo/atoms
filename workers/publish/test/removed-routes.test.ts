import { expect, it } from "vitest";
import { call, jsonBody, makeEnv } from "../test-utils/harness";

it.each([
  ["GET", "/v1/releases/demo"],
  ["PUT", "/v1/releases/demo"],
  ["GET", "/v1/discover"],
  ["GET", "/s/demo"],
  ["GET", "/s/demo/api/db/items"],
])("does not serve the removed HTML route %s %s", async (method, path) => {
  const { env } = makeEnv();
  const response = await call(env, path, { method, ...(method === "PUT" ? { body: {} } : {}) });
  expect(response.status).toBe(404);
  expect(await jsonBody<{ error: { code: string } }>(response)).toMatchObject({ error: { code: "NOT_FOUND" } });
});
