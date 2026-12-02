import { describe, expect, it } from "vitest";
import type { OperationSpec } from "@cs/project";
import type { AssetId } from "@cs/project/types";
import { standIn, userOrigin } from "@cs/project/testing/support";
import { styleReferenceKind } from "./reducer.ts";
import { OPERATION_LABELS } from "./strings.ts";
import { mount } from "./testing/operations.ts";
import {
  STYLE_OPERATIONS,
  type StyleGetReport,
  type StyleListReport,
  type StyleReferencesReport,
  type StyleUpdateReport,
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

describe("style operation table", () => {
  it("declares the ten operations with required agent policies and concise descriptions", async () => {
    const f = await mount();
    const table = Object.fromEntries(
      f.operations.map((spec) => [
        spec.name,
        { agent: spec.agent ?? "run", readOnly: spec.readOnly === true },
      ]),
    );
    expect(table).toEqual({
      "style.create": { agent: "propose", readOnly: false },
      "style.update": { agent: "propose", readOnly: false },
      "style.delete": { agent: "propose", readOnly: false },
      "style.add_references": { agent: "run", readOnly: false },
      "style.remove_reference": { agent: "propose", readOnly: false },
      "style.set_reference": { agent: "none", readOnly: false },
      "style.set_roles": { agent: "none", readOnly: false },
      "style.copy": { agent: "none", readOnly: false },
      "style.import_shared": { agent: "propose", readOnly: false },
      "style.sync_shared": { agent: "propose", readOnly: false },
      "style.list": { agent: "run", readOnly: true },
      "style.get": { agent: "run", readOnly: true },
    });
    expect(Object.values(STYLE_OPERATIONS).toSorted()).toEqual(Object.keys(table).toSorted());
    const labels = Object.entries(STYLE_OPERATIONS).map(([key, name]) => [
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
      ]).toEqual(["style", "1", "none", false, []]);
      expect(labels).toContainEqual([spec.name, spec.label]);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(110);
    }
  });
});

describe("style operations", () => {
  it("creates, reads, updates with partial conflict skipping, proposes deletion, and propagates stale", async () => {
    const f = await mount();
    const portrait = f.upload("look.png");
    const created = await f.propose(
      STYLE_OPERATIONS.create,
      {
        name: "  Anamorphic Dusk  ",
        summary: "Warm tungsten interior vs cool blue dusk exterior",
        visual_style: "35mm live action",
        color_palette: "Teal dusk and tungsten orange",
        camera_lens: "50mm anamorphic f/2",
        texture_grain: "Subtle 250D film grain",
        lighting_mood: "Practical lamps balanced against twilight",
        prompt_tags: ["35mm film", "anamorphic dusk"],
        negative_tags: ["oversaturated"],
      },
      { inputs: { portrait: [portrait] } },
    );
    const acceptedCreate = await f.decide(created, "accept");
    const styleId = f.defined(acceptedCreate.result?.record).id;

    expect(f.item(styleId)).toMatchObject({
      name: "Anamorphic Dusk",
      summary: "Warm tungsten interior vs cool blue dusk exterior",
      portrait,
    });

    const consumerSpec: OperationSpec = {
      component: "style",
      name: "style.test_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: { ref: { type: "any", description: "style", many: true, versioned: true } },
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
          "style.test_consume",
          {},
          { refs: [{ role: "ref", ref: { style: styleId, version: 1 } }] },
        )
      ).record,
    );

    const updateProposal = await f.propose(STYLE_OPERATIONS.update, {
      style: "anamorphic dusk",
      changes: { summary: "Agent summary", lighting_mood: "Candlelit low key" },
    });
    await f.run(STYLE_OPERATIONS.update, {
      style: styleId,
      changes: { summary: "User summary" },
    });
    const acceptedUpdate = await f.decide(updateProposal, "accept");
    const updateRec = f.defined(acceptedUpdate.result?.record);
    expect(standIn<StyleUpdateReport>(updateRec.report)).toMatchObject({
      changed: { lighting_mood: "Candlelit low key" },
      skipped: ["summary"],
    });
    expect(f.item(styleId).summary).toBe("User summary");
    expect(f.item(styleId).lighting_mood).toBe("Candlelit low key");
    expect(f.modules.reducers.getState(f.project).components.proj.stale[consumer.id]).toBeTruthy();

    const listed = standIn<StyleListReport>(
      (await f.run(STYLE_OPERATIONS.list, { query: "dusk" })).report,
    );
    expect(listed.styles.map((entry) => entry.id)).toEqual([styleId]);
    expect(listed.roles.map((r) => r.key)).toEqual(["look", "palette", "lighting", "texture"]);
    const got = standIn<StyleGetReport>((await f.run(STYLE_OPERATIONS.get, {})).report);
    expect(got.prompt.positive).toBe("35mm film, anamorphic dusk");

    const delProposal = await f.propose(STYLE_OPERATIONS.delete, { style: "Anamorphic Dusk" });
    const deleted = await f.decide(delProposal, "accept");
    const deleteRec = f.defined(deleted.result?.record);
    expect(deleteRec.supersedes).toEqual([updateRec.id]);
    expect(f.slice().items[styleId]).toBeUndefined();
    expect(styleReferenceKind.latest(f.slice(), styleId)).toBeNull();
  });

  it("enforces adopted assets for agent add_references and supports remove_reference, set_reference, roles, and copy", async () => {
    const f = await mount();
    const img1 = f.upload("a.png");
    const img2 = f.upload("b.png");
    const img3 = f.upload("deleted.png");
    const styleId = await f.make("Pastel Ink", { summary: "Muted watercolor ink" });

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
      operation: STYLE_OPERATIONS.list,
      params: {},
      inputs: [],
    });

    expect(
      (
        await refusal(
          f.run(
            STYLE_OPERATIONS.addReferences,
            { style: styleId, role: "look", note: "hero" },
            { inputs: { image: [img1] }, agent: true },
          ),
        )
      ).code,
    ).toBe("invalid_inputs");
    expect(
      (
        await refusal(
          f.run(
            STYLE_OPERATIONS.addReferences,
            { style: styleId, role: "look", note: "ghost" },
            { inputs: { image: [img3] }, agent: true },
          ),
        )
      ).code,
    ).toBe("invalid_inputs");

    const added = await f.run(
      STYLE_OPERATIONS.addReferences,
      { style: styleId, role: "전체 룩", note: "hero" },
      { inputs: { image: [img2] }, agent: true },
    );
    expect(standIn<StyleReferencesReport>(added.report)).toMatchObject({
      role: "look",
      added: [img2],
    });

    await f.run(
      STYLE_OPERATIONS.setReference,
      { style: styleId, role: "palette", note: "swatch" },
      { inputs: { image: [img2] } },
    );
    const copied = f.defined(
      (
        await f.run(
          STYLE_OPERATIONS.copy,
          { from_project: f.project, style: styleId },
          { project: f.other },
        )
      ).record,
    );
    expect(f.item(copied.id, f.other)).toMatchObject({
      name: "Pastel Ink",
      copied_from: { project: f.project, style: styleId },
    });

    const removeProposal = await f.propose(
      STYLE_OPERATIONS.removeReference,
      { style: styleId },
      { inputs: { image: [img2] } },
    );
    await f.decide(removeProposal, "accept");
    expect(f.item(styleId).references).toEqual([]);
  });

  it("refuses invalid non-image portraits", async () => {
    const f = await mount();
    const id = await f.make("Grain");
    expect(f.item(id).name).toBe("Grain");
    const nonImg: AssetId = f.upload("txt", "text/plain");
    expect(
      (
        await refusal(
          f.run(
            STYLE_OPERATIONS.create,
            { name: "BadPortrait" },
            { inputs: { portrait: [nonImg] } },
          ),
        )
      ).code,
    ).toBe("invalid_inputs");
  });

  it("publishes, imports, syncs shared styles, propagates stale, and supports undo/redo", async () => {
    const f = await mount();
    const consumerSpec: OperationSpec = {
      component: "style",
      name: "style.test_shared_consume",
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

    const portrait1 = f.upload("noir-v1.png");
    const ref1 = f.upload("noir-grain.png");
    const ep1Id = await f.make(
      "Film Noir",
      { summary: "Silver shadows", lighting_mood: "Hard tungsten", prompt_tags: ["film noir"] },
      { inputs: { portrait: [portrait1] } },
    );
    await f.run(
      STYLE_OPERATIONS.addReferences,
      { style: ep1Id, role: "custom-grain", note: "halations" },
      { inputs: { image: [ref1] } },
    );

    const shared1 = await f.library.publish({ kind: "style", project: f.project, item: ep1Id });
    expect(shared1.rev).toBe(1);

    const prop = await f.propose(
      STYLE_OPERATIONS.importShared,
      { shared_id: shared1.id },
      { project: f.other },
    );
    expect(prop.params["params"]).toMatchObject({
      shared_id: shared1.id,
      shared_name: "Film Noir",
    });
    const accepted = await f.decide(prop, "accept", f.other);
    const ep2Id = f.defined(accepted.result?.record).id;
    expect(f.item(ep2Id, f.other).shared_id).toBe(shared1.id);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(1);
    expect(f.slice(f.other).roles.some((r) => r.key === "custom-grain")).toBe(true);

    expect(
      (
        await refusal(
          f.run(STYLE_OPERATIONS.importShared, { shared_id: shared1.id }, { project: f.other }),
        )
      ).code,
    ).toBe("invalid_params");
    expect(
      (await refusal(f.run(STYLE_OPERATIONS.syncShared, { style: ep2Id }, { project: f.other })))
        .code,
    ).toBe("invalid_params");

    const consumer = f.defined(
      (
        await f.run(
          "style.test_shared_consume",
          {},
          { project: f.other, refs: [{ role: "reference", ref: { style: ep2Id, version: 1 } }] },
        )
      ).record,
    );

    const portrait2 = f.upload("noir-v2.png");
    await f.run(
      STYLE_OPERATIONS.update,
      { style: ep1Id, changes: { lighting_mood: "Chiaroscuro venetian blinds" } },
      { inputs: { portrait: [portrait2] } },
    );
    const shared2 = await f.library.publish({ kind: "style", project: f.project, item: ep1Id });
    expect(shared2.rev).toBe(2);

    const syncRes = await f.run(
      STYLE_OPERATIONS.syncShared,
      { style: ep2Id },
      { project: f.other },
    );
    const syncRec = f.defined(syncRes.record);
    expect(syncRec.supersedes).toEqual([ep2Id]);
    expect(f.item(ep2Id, f.other).lighting_mood).toBe("Chiaroscuro venetian blinds");
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(styleReferenceKind.latest(f.slice(f.other), ep2Id)).toBe(2);
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRec.id,
    );

    await f.undo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(1);
    expect(f.item(ep2Id, f.other).lighting_mood).toBe("Hard tungsten");
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBeUndefined();

    await f.redo(f.other);
    expect(f.item(ep2Id, f.other).shared_rev).toBe(2);
    expect(f.modules.reducers.getState(f.other).components.proj.stale[consumer.id]).toBe(
      syncRec.id,
    );
  });

  it("preserves user edits made after a style.sync_shared proposal and refuses all-conflicting sync", async () => {
    const f = await mount();
    const ep1Id = await f.make("Noir", {
      summary: "V1",
      lighting_mood: "Hard tungsten",
      notes: "N1",
    });
    const shared1 = await f.library.publish({ kind: "style", project: f.project, item: ep1Id });
    const ep2Id = f.defined(
      (
        await f.decide(
          await f.propose(
            STYLE_OPERATIONS.importShared,
            { shared_id: shared1.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;

    await f.run(STYLE_OPERATIONS.update, {
      style: ep1Id,
      changes: { summary: "V2 contrast", lighting_mood: "Chiaroscuro" },
    });
    await f.library.publish({ kind: "style", project: f.project, item: ep1Id });

    const syncProp = await f.propose(
      STYLE_OPERATIONS.syncShared,
      { style: ep2Id },
      { project: f.other },
    );
    await f.run(
      STYLE_OPERATIONS.update,
      { style: ep2Id, changes: { lighting_mood: "Soft haze" } },
      { project: f.other },
    );
    const decided = await f.decide(syncProp, "accept", f.other);
    expect(f.defined(decided.result?.record).report?.["skipped"]).toEqual(["lighting_mood"]);
    expect(f.item(ep2Id, f.other)).toMatchObject({
      summary: "V2 contrast",
      lighting_mood: "Soft haze",
      shared_rev: 2,
    });

    const cleanEp1 = await f.make("CleanStyle", { notes: "N1" });
    const sharedClean = await f.library.publish({
      kind: "style",
      project: f.project,
      item: cleanEp1,
    });
    const cleanEp2 = f.defined(
      (
        await f.decide(
          await f.propose(
            STYLE_OPERATIONS.importShared,
            { shared_id: sharedClean.id },
            { project: f.other },
          ),
          "accept",
          f.other,
        )
      ).result?.record,
    ).id;
    await f.run(STYLE_OPERATIONS.update, { style: cleanEp1, changes: { notes: "Shared v2" } });
    await f.library.publish({ kind: "style", project: f.project, item: cleanEp1 });
    const allConflict = await f.propose(
      STYLE_OPERATIONS.syncShared,
      { style: cleanEp2 },
      { project: f.other },
    );
    await f.run(
      STYLE_OPERATIONS.update,
      { style: cleanEp2, changes: { notes: "User notes" } },
      { project: f.other },
    );
    await expect(f.decide(allConflict, "accept", f.other)).rejects.toThrow();
    expect(f.item(cleanEp2, f.other).notes).toBe("User notes");
    expect(f.item(cleanEp2, f.other).shared_rev).toBe(1);
  });
});
