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
import CsLocation from "./index.ts";
import { LOC_OPERATIONS } from "./types.ts";

describe("CsLocation service", () => {
  it("registers loc component, operations, mention/reference kinds, exporter, and resolve()", async () => {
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
    await context.plugin(CsLocation, {}).await();
    const project: ProjectId = await chatProject(
      context.csProject,
      services,
      "Locations",
      userOrigin(),
    );

    const createProposal = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: LOC_OPERATIONS.create,
      params: { name: "Harbor Pier", summary: "Foggy dock" },
      inputs: [],
    });
    const created = await context.csProject.decideProposal(
      project,
      createProposal.id,
      "accept",
      userOrigin(),
    );
    const id = created.result?.record?.id;
    if (id === undefined) throw new Error("Missing location record.");
    const state = context.csProject.getState(project);
    expect(context.csLocation.resolve(state, "  HARBOR PIER ")?.id).toBe(id);
    expect(context.csLocation.resolve(state, id)?.summary).toBe("Foggy dock");
    expect(context.csProject.latestVersion(state, "location", id)).toBe(1);
    expect(await context.csProject.describeMention(state, "location", id)).toContain("Harbor Pier");

    const delProposal = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: LOC_OPERATIONS.delete,
      params: { location: "harbor pier" },
      inputs: [],
    });
    const deleted = await context.csProject.decideProposal(
      project,
      delProposal.id,
      "accept",
      userOrigin(),
    );
    expect(deleted.proposal.status).toBe("accepted");
    expect(context.csLocation.resolve(context.csProject.getState(project), id)).toBeUndefined();

    const lib = createMemoryLibrary();
    context.provide("csLibrary", standIn(lib.service));
    await Promise.resolve();
    const ops = context.csProject
      .listOperations()
      .filter((spec) => spec.component === "loc")
      .map((spec) => spec.name);
    expect(ops).toContain("loc.import_shared");
    expect(ops).toContain("loc.sync_shared");
    const madeProp = await context.csProject.propose({
      ...agentOrigin(),
      project,
      operation: LOC_OPERATIONS.create,
      params: { name: "Station", summary: "Old metro" },
      inputs: [],
    });
    const madeRes = await context.csProject.decideProposal(
      project,
      madeProp.id,
      "accept",
      userOrigin(),
    );
    const published = await lib.service.publish({
      kind: "location",
      project,
      item: madeRes.result!.record!.id,
    });
    expect(published.kind).toBe("location");
    expect(published.name).toBe("Station");
  });
});
