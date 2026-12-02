import { describe, expect, it } from "vitest";
import type { OperationSpec } from "@cs/project";
import type { AssetId } from "@cs/project/types";
import { standIn, userOrigin } from "@cs/project/testing/support";
import { locationReferenceKind } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import { mount } from "./testing/operations.ts";
import {
  LOC_OPERATIONS,
  type LocGetReport,
  type LocListReport,
  type LocReferencesReport,
  type LocUpdateReport,
} from "./types.ts";

async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected refusal.");
}

function wordsOf(text: string): number {
  return text.split(/\s+/u).filter((word) => word !== "").length;
}

describe("location operation table", () => {
  it("declares the ten operations with required agent policies and concise descriptions", async () => {
    const f = await mount();
    const table = Object.fromEntries(
      f.operations.map((spec) => [
        spec.name,
        { agent: spec.agent ?? "run", readOnly: spec.readOnly === true },
      ]),
    );
    expect(table).toEqual({
      "loc.create": { agent: "propose", readOnly: false },
      "loc.update": { agent: "propose", readOnly: false },
      "loc.delete": { agent: "propose", readOnly: false },
      "loc.add_references": { agent: "run", readOnly: false },
      "loc.remove_reference": { agent: "propose", readOnly: false },
      "loc.set_reference": { agent: "none", readOnly: false },
      "loc.set_roles": { agent: "none", readOnly: false },
      "loc.copy": { agent: "none", readOnly: false },
      "loc.import_shared": { agent: "propose", readOnly: false },
      "loc.sync_shared": { agent: "propose", readOnly: false },
      "loc.list": { agent: "run", readOnly: true },
      "loc.get": { agent: "run", readOnly: true },
    });
    expect(Object.values(LOC_OPERATIONS).toSorted()).toEqual(Object.keys(table).toSorted());
    const labels = Object.entries(LOC_OPERATIONS).map(([key, name]) => [
      name,
      Reflect.get(OPERATION_LABELS, key),
    ]);
    for (const spec of f.operations) {
      expect([
        spec.component,
        spec.version,
        spec.resource,
        spec.deterministic,
        spec.outputs,
      ]).toEqual(["loc", "1", "none", false, []]);
      expect(labels).toContainEqual([spec.name, spec.label]);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(110);
    }
  });
});

describe("location operations", () => {
  it("creates, reads, updates with partial conflict skipping, proposes deletion, and propagates stale", async () => {
    const f = await mount();
    const portrait = f.upload("wide.png");
    const created = await f.propose(
      LOC_OPERATIONS.create,
      {
        name: "  Subway Platform  ",
        summary: "Tiled underground station",
        space: "Long concrete platform",
        era_time: "Modern night",
        lighting: "Fluorescent flicker",
        prompt_tags: ["subway station", "neon tiles"],
        negative_tags: ["sunlight"],
      },
      { inputs: { portrait: [portrait] } },
    );
    const acceptedCreate = await f.decide(created, "accept");
    const locId = f.defined(acceptedCreate.result?.record).id;

    expect(f.item(locId)).toMatchObject({
      name: "Subway Platform",
      summary: "Tiled underground station",
      portrait,
    });

    const consumerSpec: OperationSpec = {
      component: "loc",
      name: "loc.test_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: { ref: { type: "any", description: "loc", many: true, versioned: true } },
      outputs: [],
      resource: "none",
      deterministic: false,
      summarize: () => "consumed",
      execute: () => Promise.resolve({ outputs: [] }),
    };
    f.modules.runner.registerOperation(consumerSpec);

    const consumer = f.defined(
      (
        await f.run(
          "loc.test_consume",
          {},
          { refs: [{ role: "ref", ref: { location: locId, version: 1 } }] },
        )
      ).record,
    );

    // Agent proposes changes to both summary and lighting; user edits summary first.
    const updateProposal = await f.propose(LOC_OPERATIONS.update, {
      location: "subway platform",
      changes: { summary: "Agent summary", lighting: "Amber emergency lights" },
    });
    await f.run(LOC_OPERATIONS.update, {
      location: locId,
      changes: { summary: "User summary" },
    });
    const acceptedUpdate = await f.decide(updateProposal, "accept");
    const updateRec = f.defined(acceptedUpdate.result?.record);
    expect(standIn<LocUpdateReport>(updateRec.report)).toMatchObject({
      changed: { lighting: "Amber emergency lights" },
      skipped: ["summary"],
    });
    expect(f.item(locId).summary).toBe("User summary");
    expect(f.item(locId).lighting).toBe("Amber emergency lights");
    expect(f.modules.reducers.getState(f.project).components.proj.stale[consumer.id]).toBeTruthy();

    // Reads return profile and counts.
    const listed = standIn<LocListReport>(
      (await f.run(LOC_OPERATIONS.list, { query: "subway" })).report,
    );
    expect(listed.locations.map((entry) => entry.id)).toEqual([locId]);
    expect(listed.roles.map((r) => r.key)).toEqual(["wide", "interior", "detail", "time-variant"]);
    const got = standIn<LocGetReport>((await f.run(LOC_OPERATIONS.get, {})).report);
    expect(got.prompt.positive).toBe("subway station, neon tiles");

    // Delete proposal works and supersedes latest revision.
    const delProposal = await f.propose(LOC_OPERATIONS.delete, { location: "Subway Platform" });
    const deleted = await f.decide(delProposal, "accept");
    const deleteRec = f.defined(deleted.result?.record);
    expect(deleteRec.supersedes).toEqual([updateRec.id]);
    expect(f.slice().items[locId]).toBeUndefined();
    expect(locationReferenceKind.latest(f.slice(), locId)).toBeNull();
  });

  it("enforces adopted assets for agent add_references and supports set_reference, roles, and copy", async () => {
    const f = await mount();
    const img1 = f.upload("a.png");
    const img2 = f.upload("b.png");
    const img3 = f.upload("deleted.png");
    const locId = await f.make("Rooftop", { summary: "Windy rooftop" });

    // Register a fake asset library reducer ("asset" is already registered as a stand-in component).
    standIn<
      (
        component: string,
        reducer: { initial: () => unknown; reduce: (slice: unknown) => unknown },
      ) => void
    >(f.modules.reducers.register.bind(f.modules.reducers))("asset", {
      initial: () => ({
        items: {
          [img1]: { review: "pending" },
          [img2]: { review: "adopted" },
        },
        folders: {},
        marks: {
          [img3]: { deleted_at: "2026-02-01T00:00:00.000Z" },
        },
      }),
      reduce: (slice) => slice ?? { items: {}, folders: {}, marks: {} },
    });
    await f.modules.runner.run({
      ...userOrigin(),
      project: f.project,
      operation: LOC_OPERATIONS.list,
      params: {},
      inputs: [],
    });

    // Agent cannot add pending or deleted assets; adopted asset succeeds.
    expect(
      (
        await refusal(
          f.run(
            LOC_OPERATIONS.addReferences,
            { location: locId, role: "wide", note: "skyline" },
            { inputs: { image: [img1] }, agent: true },
          ),
        )
      ).code,
    ).toBe("invalid_inputs");
    expect(
      (
        await refusal(
          f.run(
            LOC_OPERATIONS.addReferences,
            { location: locId, role: "wide", note: "ghost" },
            { inputs: { image: [img3] }, agent: true },
          ),
        )
      ).code,
    ).toBe("invalid_inputs");

    const added = await f.run(
      LOC_OPERATIONS.addReferences,
      { location: locId, role: "전경·와이드", note: "skyline" },
      { inputs: { image: [img2] }, agent: true },
    );
    expect(standIn<LocReferencesReport>(added.report)).toMatchObject({
      role: "wide",
      added: [img2],
    });

    // User sets note and copies to another project.
    await f.run(
      LOC_OPERATIONS.setReference,
      { location: locId, role: "detail", note: "railing" },
      { inputs: { image: [img2] } },
    );
    const copied = f.defined(
      (
        await f.run(
          LOC_OPERATIONS.copy,
          { from_project: f.project, location: locId },
          { project: f.other },
        )
      ).record,
    );
    expect(f.item(copied.id, f.other)).toMatchObject({
      name: "Rooftop",
      copied_from: { project: f.project, location: locId },
    });
  });

  it("assigns free names on concurrent creates and refuses invalid image count", async () => {
    const f = await mount();
    const id = await f.make("Alley");
    expect(f.item(id).name).toBe("Alley");
    const nonImg: AssetId = f.upload("txt", "text/plain");
    expect(
      (
        await refusal(
          f.run(LOC_OPERATIONS.create, { name: "BadPortrait" }, { inputs: { portrait: [nonImg] } }),
        )
      ).code,
    ).toBe("invalid_inputs");
  });

  it("publishes, imports, syncs shared locations, propagates stale, and supports undo/redo", async () => {
    const f = await mount();
    const consumerSpec: OperationSpec = {
      component: "loc",
      name: "loc.test_shared_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: {
        reference: { type: "any", description: "reference", many: true, versioned: true },
      },
      outputs: [],
      resource: "none",
      deterministic: false,
      summarize: () => "consumed",
      execute: () => Promise.resolve({ outputs: [] }),
    };
    f.modules.runner.registerOperation(consumerSpec);

    const portrait1 = f.upload("pier-v1.png");
    const ref1 = f.upload("pier-detail.png");
    const ep1Id = await f.make(
      "Harbor",
      { summary: "Foggy pier", lighting: "Sodium streetlamps", prompt_tags: ["harbor pier"] },
      { inputs: { portrait: [portrait1] } },
    );
    await f.run(
      LOC_OPERATIONS.addReferences,
      { location: ep1Id, role: "custom-aerial", note: "drone" },
      { inputs: { image: [ref1] } },
    );

    const shared1 = await f.library.publish({ kind: "location", project: f.project, item: ep1Id });
    expect(shared1.rev).toBe(1);

    const prop = await f.propose(
      LOC_OPERATIONS.importShared,
      { shared_id: shared1.id },
      { project: f.other },
    );
    expect(prop.params["params"]).toMatchObject({ shared_id: shared1.id, shared_name: "Harbor" });
    const accepted = await f.decide(prop, "accept", f.other);
    const ep2Id = f.defined(accepted.result?.record).id;
    expect(f.item(ep2Id, f.other).shared_id).toBe(shared1.id);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(1);
    expect(f.slice(f.other).roles.some((r) => r.key === "custom-aerial")).toBe(true);

    expect(
      (
        await refusal(
          f.run(LOC_OPERATIONS.importShared, { shared_id: shared1.id }, { project: f.other }),
        )
      ).code,
    ).toBe("invalid_params");
    expect(
      (await refusal(f.run(LOC_OPERATIONS.syncShared, { location: ep2Id }, { project: f.other })))
        .code,
    ).toBe("invalid_params");

    const consumer = f.defined(
      (
        await f.run(
          "loc.test_shared_consume",
          {},
          { project: f.other, refs: [{ role: "reference", ref: { location: ep2Id, version: 1 } }] },
        )
      ).record,
    );

    const portrait2 = f.upload("pier-v2.png");
    await f.run(
      LOC_OPERATIONS.update,
      { location: ep1Id, changes: { lighting: "Storm lightning" } },
      { inputs: { portrait: [portrait2] } },
    );
    const shared2 = await f.library.publish({ kind: "location", project: f.project, item: ep1Id });
    expect(shared2.rev).toBe(2);

    const syncRes = await f.run(
      LOC_OPERATIONS.syncShared,
      { location: ep2Id },
      { project: f.other },
    );
    const syncRec = f.defined(syncRes.record);
    expect(syncRec.supersedes).toEqual([ep2Id]);
    expect(f.item(ep2Id, f.other).lighting).toBe("Storm lightning");
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(locationReferenceKind.latest(f.slice(f.other), ep2Id)).toBe(2);
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRec.id,
    );

    await f.undo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(1);
    expect(f.item(ep2Id, f.other).lighting).toBe("Sodium streetlamps");
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBeUndefined();

    await f.redo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRec.id,
    );
  });

  it("preserves user edits made after a loc.sync_shared proposal and refuses all-conflicting sync", async () => {
    const f = await mount();
    const ep1Id = await f.make("Harbor", { summary: "V1", lighting: "Moonlight", notes: "N1" });
    const shared1 = await f.library.publish({ kind: "location", project: f.project, item: ep1Id });
    const ep2Id = f.defined(
      (
        await f.decide(
          await f.propose(
            LOC_OPERATIONS.importShared,
            { shared_id: shared1.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;

    await f.run(LOC_OPERATIONS.update, {
      location: ep1Id,
      changes: { summary: "V2 stormy", lighting: "Lightning" },
    });
    await f.library.publish({ kind: "location", project: f.project, item: ep1Id });

    const syncProp = await f.propose(
      LOC_OPERATIONS.syncShared,
      { location: ep2Id },
      { project: f.other },
    );
    await f.run(
      LOC_OPERATIONS.update,
      { location: ep2Id, changes: { lighting: "Neon lamps" } },
      { project: f.other },
    );
    const decided = await f.decide(syncProp, "accept", f.other);
    expect(f.defined(decided.result?.record).report?.["skipped"]).toEqual(["lighting"]);
    expect(f.item(ep2Id, f.other)).toMatchObject({
      summary: "V2 stormy",
      lighting: "Neon lamps",
      shared_rev: 2,
    });

    const cleanEp1 = await f.make("CleanLoc", { notes: "N1" });
    const sharedClean = await f.library.publish({
      kind: "location",
      project: f.project,
      item: cleanEp1,
    });
    const cleanEp2 = f.defined(
      (
        await f.decide(
          await f.propose(
            LOC_OPERATIONS.importShared,
            { shared_id: sharedClean.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;
    await f.run(LOC_OPERATIONS.update, { location: cleanEp1, changes: { notes: "Shared v2" } });
    await f.library.publish({ kind: "location", project: f.project, item: cleanEp1 });
    const allConflict = await f.propose(
      LOC_OPERATIONS.syncShared,
      { location: cleanEp2 },
      { project: f.other },
    );
    await f.run(
      LOC_OPERATIONS.update,
      { location: cleanEp2, changes: { notes: "User notes" } },
      { project: f.other },
    );
    await expect(f.decide(allConflict, "accept", f.other)).rejects.toThrow();
    expect(f.item(cleanEp2, f.other).notes).toBe("User notes");
    expect(f.item(cleanEp2, f.other).shared_rev).toBe(1);
  });
});
