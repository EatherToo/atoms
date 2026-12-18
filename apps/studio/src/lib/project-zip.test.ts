import { expect, it } from "vitest";
import { createProjectZip } from "./project-zip";

it("exports a UTF-8 ZIP with a central directory and standard CRC32", async () => {
  const blob = createProjectZip({ "目录/a.ts": "123456789" });
  expect(blob.type).toBe("application/zip");
  const bytes = await blob.arrayBuffer();
  const data = new DataView(bytes);
  const end = data.byteLength - 22;
  expect(data.getUint32(end, true)).toBe(0x06054b50);
  const directory = data.getUint32(end + 16, true);
  expect(data.getUint32(directory, true)).toBe(0x02014b50);
  expect(data.getUint32(directory + 16, true)).toBe(0xcbf43926);
  expect(data.getUint32(0, true)).toBe(0x04034b50);
  expect(data.getUint16(6, true)).toBe(0x800);
  expect(new TextDecoder().decode(bytes.slice(30, directory))).toBe("目录/a.ts123456789");
});

it.each(["../x", "a//b", "x/./y", "C:/x", "a\\b", "/x", "node_modules/a", "a/dist/x", "a/.git/config", "__proto__"])("rejects unsafe or blocked file %s", path => {
  expect(() => createProjectZip({ [path]: "x" })).toThrow(expect.objectContaining({ code: "INVALID_SOURCE_PATH" }));
});

it.each([".env.local", "a/.dev.vars", ".npmrc", "logs/a.log", "packages/api/src/adapters/d1-reservations.ts", "packages/api/migrations/0002_reservations.sql"])("allows source file %s", path => {
  expect(() => createProjectZip({ [path]: "x" })).not.toThrow();
});

it("rejects files with ambiguous case", () => {
  expect(() => createProjectZip({ a: "", A: "" })).toThrow(expect.objectContaining({code: "INVALID_SOURCE_PATH"}));
});

it("rejects paths conflicting with a file under case-insensitive extraction", () => {
  expect(() => createProjectZip({ "A/b": "", a: "" })).toThrow(expect.objectContaining({code: "INVALID_SOURCE_PATH"}));
});
