/**
 * The document service on a Cordis context with the real project layer and asset store: the component registers, an
 * agent writes and edits a document at once, `resolve` and `readText` find and read it, and a delete is a proposal the
 * user accepts.
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import CsProject from "@cs/project";
import type { ProjectId, RecordId } from "@cs/project/types";
import { agentOrigin, MemoryAssets, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsDocument from "./index.ts";

/** Mount the project layer, the asset store and the document service, and make a project. */
async function mount() {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  context.csProject.registerAssetStore(new MemoryAssets());
  await context.plugin(CsDocument, {}).await();
  const project: ProjectId = await chatProject(
    context.csProject,
    services,
    "Documents",
    userOrigin(),
  );
  const f = {
    context,
    project,
    csProject: context.csProject,
    csDocument: context.csDocument,
    /** Run an operation as the agent, at once. */
    async agentRun(operation: string, params: Record<string, unknown>): Promise<RecordId> {
      const result = await f.csProject.run({
        ...agentOrigin(),
        project,
        operation,
        params,
        inputs: [],
      });
      if (result.record === null || result.record === undefined) throw new Error("no record");
      return result.record.id;
    },
    slice() {
      const slice = f.csProject.getState(project).components.doc;
      if (slice === undefined) throw new Error("no doc slice");
      return slice;
    },
  };
  return f;
}

describe("CsDocument", () => {
  it("registers the doc component, its reducer and its eight operations", async () => {
    const f = await mount();
    expect(
      f.csProject
        .listOperations()
        .filter((spec) => spec.component === "doc")
        .map((spec) => spec.name)
        .toSorted(),
    ).toEqual([
      "doc.add_link",
      "doc.create",
      "doc.delete",
      "doc.import",
      "doc.list",
      "doc.read",
      "doc.restore",
      "doc.update",
    ]);
    expect(f.slice().items).toEqual({});
  });

  it("lets an agent write and edit a document, and `resolve` and `readText` find and read it", async () => {
    const f = await mount();
    const id = await f.agentRun("doc.create", { name: "Plan.md", content: "one two three" });
    await f.agentRun("doc.update", { doc: "plan.md", edits: [{ old_text: "two", new_text: "2" }] });
    const state = f.csProject.getState(f.project);
    const found = f.csDocument.resolve(state, " PLAN.MD ");
    expect(found?.id).toBe(id);
    expect(f.csDocument.resolve(state, id)?.name).toBe("Plan.md");
    expect(f.csDocument.resolve(state, "constructor")).toBeUndefined();
    expect(f.csDocument.resolve(state, "nobody")).toBeUndefined();
    expect(f.csDocument.readText(found ?? f.slice().items[id]!)).toBe("one 2 three");
    expect(found?.versions).toHaveLength(1);
  });

  it("does not resolve a name two documents share, and reads no text of a link", async () => {
    const f = await mount();
    await f.agentRun("doc.create", { name: "Same", content: "1" });
    await f.agentRun("doc.create", { name: "same", content: "2" });
    const link = await f.agentRun("doc.add_link", { url: "https://example.com/", title: "Ref" });
    const state = f.csProject.getState(f.project);
    expect(f.csDocument.resolve(state, "Same")).toBeUndefined();
    const item = f.csDocument.resolve(state, link);
    expect(item?.kind).toBe("link");
    expect(item === undefined ? "missing" : f.csDocument.readText(item)).toBeNull();
  });

  it("makes a delete a proposal that the user accepts", async () => {
    const f = await mount();
    const id = await f.agentRun("doc.create", { name: "Plan.md", content: "t" });
    const proposal = await f.csProject.propose({
      ...agentOrigin(),
      project: f.project,
      operation: "doc.delete",
      params: { doc: "Plan.md" },
      inputs: [],
    });
    expect(f.slice().items[id]).toBeDefined();
    const outcome = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    expect(outcome.result?.record?.actor).toBe("user");
    expect(f.slice().items).toEqual({});
  });
});
