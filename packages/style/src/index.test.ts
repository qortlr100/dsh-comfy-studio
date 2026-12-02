import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMemoryLibrary } from "@cs/library/testing/memory";
import CsProject from "@cs/project";
import type { ProjectId } from "@cs/project/types";
import {
  MemoryAssets,
  agentOrigin,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsStyle from "./index.ts";
import { STYLE_OPERATIONS } from "./types.ts";

describe("CsStyle service", () => {
  it("registers style component, operations, mention/reference kinds, exporter, and resolve()", async () => {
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
    await context.plugin(CsStyle, {}).await();
    const project: ProjectId = await chatProject(
      context.csProject,
      services,
      "Styles",
      userOrigin(),
    );

    const createProposal = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: STYLE_OPERATIONS.create,
      params: { name: "Kodak 2383", summary: "Warm halation film emulation" },
      inputs: [],
    });
    const created = await context.csProject.decideProposal(
      project,
      createProposal.id,
      "accept",
      userOrigin(),
    );
    const id = created.result?.record?.id;
    if (id === undefined) throw new Error("Missing style record.");
    const state = context.csProject.getState(project);
    expect(context.csStyle.resolve(state, "  KODAK 2383 ")?.id).toBe(id);
    expect(context.csStyle.resolve(state, id)?.summary).toBe("Warm halation film emulation");
    expect(context.csProject.latestVersion(state, "style", id)).toBe(1);
    expect(await context.csProject.describeMention(state, "style", id)).toContain("Kodak 2383");

    const delProposal = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: STYLE_OPERATIONS.delete,
      params: { style: "kodak 2383" },
      inputs: [],
    });
    const deleted = await context.csProject.decideProposal(
      project,
      delProposal.id,
      "accept",
      userOrigin(),
    );
    expect(deleted.proposal.status).toBe("accepted");
    expect(context.csStyle.resolve(context.csProject.getState(project), id)).toBeUndefined();

    const lib = createMemoryLibrary();
    context.provide("csLibrary", standIn(lib.service));
    await Promise.resolve();
    const ops = context.csProject
      .listOperations()
      .filter((spec) => spec.component === "style")
      .map((spec) => spec.name);
    expect(ops).toContain("style.import_shared");
    expect(ops).toContain("style.sync_shared");
    const madeProp = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: STYLE_OPERATIONS.create,
      params: { name: "Watercolor", summary: "Soft wash" },
      inputs: [],
    });
    const madeRes = await context.csProject.decideProposal(
      project,
      madeProp.id,
      "accept",
      userOrigin(),
    );
    const published = await lib.service.publish({
      kind: "style",
      project,
      item: madeRes.result!.record!.id,
    });
    expect(published.kind).toBe("style");
    expect(published.name).toBe("Watercolor");
  });
});
