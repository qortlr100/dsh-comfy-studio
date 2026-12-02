/**
 * The character service on a Cordis context with the real project layer and asset store: the component registers, a
 * character is made from a proposal the user accepts, `resolve` finds it, and a proposal of a profile change that the
 * user edited meanwhile is applied only to the fields that are still what it was made against.
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMemoryLibrary } from "@cs/library/testing/memory";
import CsProject from "@cs/project";
import type { AssetId, ProjectId, RecordId } from "@cs/project/types";
import {
  agentOrigin,
  asError,
  MemoryAssets,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsCharacter from "./index.ts";

/** Mount the project layer, the asset store and the character service, and make a project. */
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
  const assets = new MemoryAssets();
  context.csProject.registerAssetStore(assets);
  await context.plugin(CsCharacter, {}).await();
  const project: ProjectId = await chatProject(
    context.csProject,
    services,
    "Characters",
    userOrigin(),
  );
  const f = {
    context,
    services,
    assets,
    project,
    csProject: context.csProject,
    csCharacter: context.csCharacter,
    image(name: string): AssetId {
      return assets.importAsset(project, new TextEncoder().encode(name), {
        mime: "image/png",
        name,
      });
    },
    /** The agent proposes; the user's decision follows with `decide`. */
    propose(operation: string, params: Record<string, unknown>) {
      return f.csProject.propose({
        ...agentOrigin(),
        project,
        operation,
        params,
        inputs: [],
      });
    },
    decide(proposal: RecordId, decision: "accept" | "reject") {
      return f.csProject.decideProposal(project, proposal, decision, userOrigin());
    },
    slice() {
      const slice = f.csProject.getState(project).components.char;
      if (slice === undefined) throw new Error("no char slice");
      return slice;
    },
  };
  return f;
}

describe("CsCharacter", () => {
  it("registers the char component, its reducer and its ten operations", async () => {
    const f = await mount();
    expect(
      f.csProject
        .listOperations()
        .filter((spec) => spec.component === "char")
        .map((spec) => spec.name)
        .toSorted(),
    ).toEqual([
      "char.add_references",
      "char.copy",
      "char.create",
      "char.delete",
      "char.get",
      "char.list",
      "char.remove_reference",
      "char.set_reference",
      "char.set_roles",
      "char.update",
    ]);
    expect(f.slice().items).toEqual({});
    expect(f.slice().roles.map((role) => role.key)).toEqual([
      "closeup",
      "bust",
      "full",
      "sheet",
      "outfit",
      "expression",
    ]);
  });

  it("makes a character from an accepted proposal, and `resolve` finds it by ID or name", async () => {
    const f = await mount();
    const proposal = await f.propose("char.create", { name: "Hana", summary: "A knight" });
    expect(f.slice().items).toEqual({});
    const outcome = await f.decide(proposal.id, "accept");
    const record = outcome.result?.record;
    if (record === null || record === undefined) throw new Error("accept wrote no record");
    expect(record.actor).toBe("user");
    const state = f.csProject.getState(f.project);
    expect(f.csCharacter.resolve(state, record.id)?.name).toBe("Hana");
    expect(f.csCharacter.resolve(state, " HANA ")?.summary).toBe("A knight");
    expect(f.csCharacter.resolve(state, "constructor")).toBeUndefined();
    expect(f.csCharacter.resolve(state, "nobody")).toBeUndefined();
  });

  it("skips the fields the user changed since the proposal and applies the others", async () => {
    const f = await mount();
    const made = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.create",
      params: { name: "Hana", appearance: "tall", personality: "calm" },
      inputs: [],
    });
    const id = made.record?.id;
    if (id === undefined) throw new Error("create wrote no record");
    const proposal = await f.propose("char.update", {
      character: "Hana",
      changes: { appearance: "short", personality: "wild", notes: "n" },
    });
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.update",
      params: { character: id, changes: { personality: "shy" } },
      inputs: [],
    });
    const outcome = await f.decide(proposal.id, "accept");
    expect(outcome.proposal.status).toBe("accepted");
    expect(outcome.result?.report).toMatchObject({
      changed: { appearance: "short", notes: "n" },
      skipped: ["personality"],
    });
    expect(f.slice().items[id]).toMatchObject({
      appearance: "short",
      personality: "shy",
      notes: "n",
    });
  });

  it("refuses to accept a proposal whose fields all changed, and the proposal stays pending", async () => {
    const f = await mount();
    const made = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.create",
      params: { name: "Hana", appearance: "tall" },
      inputs: [],
    });
    const id = made.record?.id;
    if (id === undefined) throw new Error("create wrote no record");
    const proposal = await f.propose("char.update", {
      character: id,
      changes: { appearance: "short" },
    });
    await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.update",
      params: { character: id, changes: { appearance: "taller" } },
      inputs: [],
    });
    const error = asError(
      await f.decide(proposal.id, "accept").catch((caught: unknown) => caught),
      Error,
    );
    expect(error.message).toContain("so accepting it would change nothing. Reject it");
    expect(f.csProject.getState(f.project).components.proj.proposals[proposal.id]?.status).toBe(
      "pending",
    );
    expect(f.slice().items[id]?.appearance).toBe("taller");
    // The user can still reject it.
    await f.decide(proposal.id, "reject");
    expect(f.csProject.getState(f.project).components.proj.proposals[proposal.id]?.status).toBe(
      "rejected",
    );
  });

  it("copies a character between projects through the real asset store", async () => {
    const f = await mount();
    const other = await chatProject(f.csProject, f.services, "Other", userOrigin(), "s2");
    const portrait = f.image("face.png");
    const made = await f.csProject.run({
      ...userOrigin(),
      project: other,
      operation: "char.create",
      params: { name: "Hana", prompt_tags: ["a"] },
      inputs: [{ role: "portrait", ref: { asset: portrait } }],
    });
    const copied = await f.csProject.run({
      ...userOrigin(),
      project: f.project,
      operation: "char.copy",
      params: { from_project: other, character: made.record?.id },
      inputs: [],
    });
    const copiedId = copied.record?.id;
    if (copiedId === undefined) throw new Error("copy wrote no record");
    expect(f.slice().items[copiedId]).toMatchObject({
      name: "Hana",
      prompt_tags: ["a"],
      portrait,
      copied_from: { project: other },
    });
    expect(f.assets.has(portrait)).toBe(true);
  });

  it("registers shared provider and char.import_shared/char.sync_shared when csLibrary is mounted", async () => {
    const f = await mount();
    const lib = createMemoryLibrary();
    f.context.provide("csLibrary", standIn(lib.service));
    await Promise.resolve();
    const ops = f.csProject
      .listOperations()
      .filter((spec) => spec.component === "char")
      .map((spec) => spec.name);
    expect(ops).toContain("char.import_shared");
    expect(ops).toContain("char.sync_shared");
    const created = await f.decide(
      (await f.propose("char.create", { name: "Nora", summary: "Pilot", voice_hint: "nova calm" }))
        .id,
      "accept",
    );
    const published = await lib.service.publish({
      kind: "character",
      project: f.project,
      item: created.result!.record!.id,
    });
    expect(published.kind).toBe("character");
    expect(published.name).toBe("Nora");
    expect(published.payload["voice_hint"]).toBe("nova calm");

    // Importing a newly published item keeps `voice_hint`, and importing a pre-6-1 item without `voice_hint` defaults to "".
    const project2 = await chatProject(f.csProject, f.services, "Characters 2", userOrigin(), "s3");
    const imported = await f.csProject.run({
      ...userOrigin(),
      project: project2,
      operation: "char.import_shared",
      params: { shared_id: published.id },
      inputs: [],
    });
    const importedItem = f.csProject.getState(project2).components.char?.items[imported.record!.id];
    expect(importedItem?.voice_hint).toBe("nova calm");

    const legacyPayload = Object.fromEntries(
      Object.entries(published.payload).filter(([key]) => key !== "voice_hint"),
    );
    lib.table.records.set("lib-legacy-char", {
      ...published,
      id: "lib-legacy-char",
      name: "Legacy Nora",
      payload: legacyPayload,
    });
    const importedLegacy = await f.csProject.run({
      ...userOrigin(),
      project: project2,
      operation: "char.import_shared",
      params: { shared_id: "lib-legacy-char" },
      inputs: [],
    });
    const legacyImportedItem =
      f.csProject.getState(project2).components.char?.items[importedLegacy.record!.id];
    expect(legacyImportedItem?.voice_hint).toBe("");
  });
});
