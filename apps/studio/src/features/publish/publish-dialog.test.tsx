// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PublishDialog } from "./publish-dialog";
import { db } from "../../store/dexie";
import { createProject, getProject } from "../../store/projectStore";
import { writePublishKey } from "../../store/settingsStore";
import { commitProjectSnapshot } from "../../store/project-snapshot";
import { webcrypto } from "node:crypto";

vi.mock("./project-artifact", async () => {
  const actual = await vi.importActual<typeof import("./project-artifact")>("./project-artifact");
  return {
    ...actual,
    buildProjectInBrowser: vi.fn(async () => ({
      template: "fullstack" as const,
      webFiles: [{ path: "index.html", bytes: new TextEncoder().encode("<h1>hi</h1>"), size: 12, sha256: "a".repeat(64) }],
      worker: { path: "worker.js", bytes: new TextEncoder().encode("export default {}"), size: 16, sha256: "b".repeat(64) },
      migrations: [],
    })),
  };
});

beforeEach(async () => {
  vi.stubEnv("VITE_PUBLISH_URL", "https://atoms-publish.eathertoo.workers.dev");
  await db.projects.clear();
  await db.projectSnapshots.clear();
  await db.fileBlobs.clear();
  await db.settings.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("PublishDialog", () => {
  it("publishes browser-built artifacts from the project dialog and shows the release URL", async () => {
    vi.stubGlobal("crypto", webcrypto);
    try {
      const project = await createProject({ name: "Cloud", accent: "" });
      await commitProjectSnapshot({projectId:project.id, template:"fullstack", files:{"index.ts":"// hello"}, baseRevision:0});
      await writePublishKey("test-permit");
      const client = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ok:true, data: {
        jobId:"rel", releaseId:"rel", status:"published", sourceRevision:1, slug:"demo", version:1,
        generation:1, ownerToken:"owner", url:"https://demo-app.pages.dev",
      }}));
      render(<PublishDialog open onOpenChange={() => {}} project={await getProject(project.id)} />);
      expect(screen.getByText(/独立 D1/)).toBeTruthy();
      fireEvent.change(screen.getByLabelText("应用地址标识"), {target:{value:"demo"}});
      const publish = screen.getByRole("button", {name:"Publish"}) as HTMLButtonElement;
      await waitFor(() => expect(publish.disabled).toBe(false));
      expect(client).not.toHaveBeenCalled();
      fireEvent.click(publish);
      expect((await screen.findByRole("link")).getAttribute("href")).toBe("https://demo-app.pages.dev");
      const [, init] = client.mock.calls[0] as [string, RequestInit];
      expect(new URL(String(client.mock.calls[0]![0])).pathname).toBe("/v1/prebuilt/releases");
      expect(JSON.parse(String(init.body)).webFiles[0].contentBase64).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("requires a publish key on first publish", async () => {
    const project = await createProject({ name: "Cloud", accent: "" });
    await commitProjectSnapshot({projectId:project.id, template:"fullstack", files:{"index.ts":"// hello"}, baseRevision:0});
    render(<PublishDialog open onOpenChange={() => {}} project={await getProject(project.id)} />);
    expect(await screen.findByLabelText("发布许可码")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not render the old HTML publish dialog for a project without source", async () => {
    const project = await createProject({ name: "Empty", accent: "" });
    const { container } = render(<PublishDialog open onOpenChange={() => {}} project={project} />);
    expect(container.textContent).toBe("");
  });

  it("closes on Escape via Radix dialog", async () => {
    const project = await createProject({ name: "Cloud", accent: "" });
    await commitProjectSnapshot({projectId:project.id, template:"frontend", files:{"index.ts":"// hello"}, baseRevision:0});
    const onOpenChange = vi.fn();
    render(<PublishDialog open onOpenChange={onOpenChange} project={await getProject(project.id)} />);
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
