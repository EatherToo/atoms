import { describe, expect, it } from "vitest";
import * as runtime from "../index.js";

describe("public package surface", () => {
  it("exports the engine, protocol, compose helpers and shim factories", () => {
    for (const name of [
      "COLLECTION_RE",
      "FIELD_NAME_RE",
      "RESERVED_FIELDS",
      "AtomsDbError",
      "assertCollectionName",
      "assertFieldName",
      "validateRecord",
      "validatePatch",
      "validateQuery",
      "validateManifest",
      "measureDepth",
      "applyQuery",
      "valueKey",
      "uniqueKeysOf",
      "applyInc",
      "MAX_COLLECTIONS",
      "MAX_ROWS",
      "MAX_RECORD_BYTES",
      "MAX_FIELDS",
      "MAX_DEPTH",
      "MAX_WHERE_KEYS",
      "MAX_BODY_BYTES",
      "MAX_INITIAL_DATA_BYTES",
    ]) {
      expect(runtime).toHaveProperty(name);
    }
    expect(runtime.CSP_BASE).toBeTruthy();
    expect(runtime.CSP_PREVIEW).toContain("connect-src 'none'");
    expect(runtime.CSP_PUBLISH).toContain("connect-src 'self'");
    expect(runtime.CSP_EXPORT).toBe(runtime.CSP_PREVIEW);
    expect(typeof runtime.isAtomsAppMessage).toBe("function");
    expect(typeof runtime.isAtomsHostMessage).toBe("function");
    expect(typeof runtime.injectIntoHead).toBe("function");
    expect(typeof runtime.composePreviewHtml).toBe("function");
    expect(typeof runtime.composePublishHtml).toBe("function");
    expect(typeof runtime.composeExportHtml).toBe("function");
    expect(typeof runtime.createLocalAtomsDb).toBe("function");
    expect(typeof runtime.createRemoteAtomsDb).toBe("function");
    expect(typeof runtime.installPreviewBridge).toBe("function");
    expect(typeof runtime.LOCAL_SHIM_SOURCE).toBe("string");
    expect(typeof runtime.REMOTE_SHIM_SOURCE).toBe("string");
    expect(typeof runtime.PREVIEW_BRIDGE_SOURCE).toBe("string");
  });

  it("fails compose with a coded error in a Node environment without a head", () => {
    try {
      runtime.composePreviewHtml("<div>x</div>");
      throw new Error("expected throw");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("INVALID_HTML");
    }
  });
});
