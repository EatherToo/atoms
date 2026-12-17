import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postProcess, extractMeta } from "@atoms/design-patch";
import { db } from "../../store/dexie";
import { createProject } from "../../store/projectStore";
import { commitVersion, listVersions } from "../../store/versionStore";
import { useDesignStore } from "./use-design-session";
import { getL1Committer } from "./l1-committer";

const HTML = postProcess(
  `<!doctype html><html><head><title>演示</title></head><body><button data-fid="cta">立即预订</button></body></html>`,
).html;

async function seed() {
  const project = await createProject({ name: "p", accent: "#6C5CE7" });
  await commitVersion({
    projectId: project.id,
    html: HTML,
    label: "生成",
    source: "generate",
    meta: extractMeta(HTML),
  });
  return project.id;
}

beforeEach(async () => {
  await db.projects.clear();
  await db.versions.clear();
  await db.messages.clear();
  useDesignStore.getState().reset();
});

afterEach(() => {
  useDesignStore.getState().reset();
});

describe("L1 committer", () => {
  it("applies L1 patches optimistically and merges consecutive edits into one version", async () => {
    const projectId = await seed();
    const committer = getL1Committer(projectId);

    expect(await committer.apply({ kind: "style", fid: "cta", prop: "color", value: "#fff" })).toBe(true);
    expect(useDesignStore.getState().overrideHtml).toContain("color: #fff !important;");
    expect(await committer.apply({ kind: "style", fid: "cta", prop: "background-color", value: "#000" })).toBe(true);
    expect(useDesignStore.getState().overrideHtml).toContain("background-color: #000 !important;");

    expect(await listVersions(projectId)).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 350));
    await vi.waitFor(async () => expect(await listVersions(projectId)).toHaveLength(2), { timeout: 2000 });

    const versions = await listVersions(projectId);
    expect(versions).toHaveLength(2);
    expect(versions[0]?.source).toBe("l1");
    expect(versions[0]?.label).toBe("L1 · background-color");
    expect(versions[0]?.html).toContain("color: #fff !important;");
    expect(versions[0]?.html).toContain("background-color: #000 !important;");
  });

  it("rejects an invalid L1 operation without touching versions or preview", async () => {
    const projectId = await seed();
    const committer = getL1Committer(projectId);
    expect(await committer.apply({ kind: "style", fid: "cta", prop: "font-size", value: "abc" })).toBe(false);
    expect(useDesignStore.getState().overrideHtml).toBeNull();
    expect(await listVersions(projectId)).toHaveLength(1);
  });

  it("flushes pending edits before undo so undo sees the committed version", async () => {
    const projectId = await seed();
    const committer = getL1Committer(projectId);
    await committer.apply({ kind: "text", fid: "cta", text: "新文案" });
    await committer.flush();
    expect(await listVersions(projectId)).toHaveLength(2);
    expect((await listVersions(projectId))[0]?.html).toContain("新文案");
  });
});
