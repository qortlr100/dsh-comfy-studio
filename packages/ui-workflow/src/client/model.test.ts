// Tests of the workflow view's pure rules: drafts, field edits, the run form and the call it
// builds.

import type { WorkflowParam } from "@cs/comfy/workflow";
import type { AssetId, RecordId } from "@cs/project/types";
import type { WorkflowItem, WorkflowSlice } from "@cs/workflow/types";
import { describe, expect, it } from "vitest";
import type {
  AheadSave,
  AssetView,
  Draft,
  FormState,
  TargetChoice,
  WorkflowEntry,
} from "./contract.ts";
import {
  EMPTY_FORM,
  absorbSaved,
  buildRun,
  cleanForm,
  editDraft,
  effectiveTarget,
  fieldProblem,
  filterWorkflows,
  infoChange,
  isDraftStale,
  keepDraft,
  moveField,
  pendingSaves,
  rebaseDraft,
  removeField,
  sameFields,
  targetChoices,
  targetValue,
  unusablePicks,
  assetViews,
  withNumber,
  withOptions,
  addOption,
  removeOptionAt,
  workflowAhead,
  workflowsOf,
} from "./model.ts";

// Brands are compile-time only; this guard lets the fixtures carry them without a cast.
function isId(value: string): value is AssetId & RecordId {
  return value !== "";
}
function brand(value: string): AssetId & RecordId {
  if (!isId(value)) throw new Error("empty id");
  return value;
}

const T0 = "2026-11-01T00:00:00.000Z";
const T1 = "2026-11-02T00:00:00.000Z";
const T2 = "2026-11-03T00:00:00.000Z";

const text: WorkflowParam = {
  id: "1.text",
  nodeId: "1",
  input: "text",
  label: "Prompt",
  type: "text",
  default: "a fox",
  multiline: true,
};
const steps: WorkflowParam = {
  id: "2.steps",
  nodeId: "2",
  input: "steps",
  label: "Steps",
  type: "integer",
  default: 20,
  min: 1,
  max: 50,
};
const seed: WorkflowParam = {
  id: "2.seed",
  nodeId: "2",
  input: "seed",
  label: "Seed",
  type: "seed",
  default: 7,
};
const image: WorkflowParam = {
  id: "4.image",
  nodeId: "4",
  input: "image",
  label: "Reference",
  type: "image",
  default: "in.png",
};

const entry: WorkflowEntry = {
  id: "w1",
  name: "Fox",
  description: "A fox",
  nodes: 4,
  fields: [text, steps, seed, image],
  parentId: null,
  parentName: null,
  target: null,
  createdAt: T0,
  updatedAt: T0,
};

const place: TargetChoice = {
  value: targetValue({ provider: "fake", target: "one" }),
  key: { provider: "fake", target: "one" },
  label: "Fake server",
  kind: "local",
  problem: null,
};

const views = new Map<string, AssetView>([
  ["a1", { id: "a1", name: "ref.png", kind: "image", thumbUrl: null, durationSec: null }],
  ["a2", { id: "a2", name: "clip.mp4", kind: "video", thumbUrl: null, durationSec: 3 }],
]);

function item(id: string, name: string, parent: string | null, updated: string): WorkflowItem {
  return {
    id: brand(id),
    name,
    description: "",
    graph: brand(`g-${id}`),
    fields: [],
    parent: parent === null ? null : brand(parent),
    target: null,
    nodes: 1,
    created_at: T0,
    updated_at: updated,
  };
}

describe("the list", () => {
  it("names a variant's parent and orders by the last change", () => {
    const items: WorkflowSlice["items"] = {};
    for (const each of [item("a", "Base", null, T1), item("b", "Variant", "a", T2)]) {
      items[each.id] = each;
    }
    const entries = workflowsOf({ items });
    expect(entries.map((each) => [each.id, each.parentName])).toEqual([
      ["b", "Base"],
      ["a", null],
    ]);
  });

  it("searches names and descriptions by every word", () => {
    expect(filterWorkflows([entry], "fox a")).toHaveLength(1);
    expect(filterWorkflows([entry], "fox zebra")).toHaveLength(0);
    expect(filterWorkflows([entry], "  ")).toHaveLength(1);
  });
});

describe("the catalog's places", () => {
  it("keeps the graph entries and carries a problem", () => {
    const choices = targetChoices([
      {
        primitive: "graph",
        provider: "fake",
        target: "one",
        description: "",
        abilities: [],
        facts: { label: "Fake server", kind: "local", system: {} },
        problem: null,
      },
      {
        primitive: "graph",
        provider: "fake",
        target: "two",
        description: "",
        abilities: [],
        facts: null,
        problem: "no answer",
      },
      {
        primitive: "other",
        provider: "x",
        target: "y",
        description: "",
        abilities: [],
        facts: null,
        problem: null,
      },
    ]);
    expect(choices.map((choice) => [choice.label, choice.problem])).toEqual([
      ["Fake server", null],
      ["fake/two", "no answer"],
    ]);
  });

  it("prefers the form's choice, then the workflow's, then the only place", () => {
    const other: TargetChoice = { ...place, value: "other", key: { provider: "f", target: "2" } };
    const own = { ...entry, target: place.key };
    expect(effectiveTarget(own, { ...EMPTY_FORM, target: "other" }, [place, other])).toBe(other);
    expect(effectiveTarget(own, EMPTY_FORM, [place, other])).toBe(place);
    expect(effectiveTarget(entry, EMPTY_FORM, [place])).toBe(place);
    expect(effectiveTarget(entry, EMPTY_FORM, [place, other])).toBeNull();
    expect(effectiveTarget(own, EMPTY_FORM, [])).toBeNull();
  });
});

describe("field edits", () => {
  it("never changes what binds a field and clears a number", () => {
    const cleared = withNumber(steps, "min", null);
    expect("min" in cleared).toBe(false);
    expect(cleared.id).toBe(steps.id);
    expect(withNumber(steps, "step", 5).step).toBe(5);
    expect("options" in withOptions({ ...text, options: ["a"] }, [])).toBe(false);
    // Choices are exact strings: case, commas and spaces are part of them.
    const choices = ["Model.safetensors", "model.safetensors"];
    expect(removeOptionAt(choices, 0)).toEqual(["model.safetensors"]);
    expect(addOption(choices, "a, b  c ")).toEqual([...choices, "a, b  c "]);
    expect(addOption(choices, "MODEL.safetensors")).toEqual([...choices, "MODEL.safetensors"]);
    expect(addOption(choices, "model.safetensors")).toBeNull();
    expect(addOption(choices, "")).toBeNull();
  });

  it("moves and removes fields", () => {
    const list = [text, steps, seed];
    expect(moveField(list, "2.steps", -1).map((field) => field.id)).toEqual([
      "2.steps",
      "1.text",
      "2.seed",
    ]);
    expect(moveField(list, "1.text", -1)).toBe(list);
    expect(moveField(list, "2.seed", 1)).toBe(list);
    expect(removeField(list, "2.steps").map((field) => field.id)).toEqual(["1.text", "2.seed"]);
  });

  it("finds what the server would refuse", () => {
    expect(fieldProblem(text)).toBeNull();
    expect(fieldProblem({ ...text, label: "  " })).not.toBeNull();
    expect(fieldProblem({ ...steps, min: 60 })).not.toBeNull();
    expect(fieldProblem({ ...steps, default: 99 })).not.toBeNull();
    expect(fieldProblem({ ...steps, default: 2.5 })).not.toBeNull();
    expect(fieldProblem({ ...seed, default: -1 })).not.toBeNull();
    expect(fieldProblem({ ...text, default: "x".repeat(20_001) })).not.toBeNull();
  });

  it("compares lists field by field, not by key order", () => {
    expect(sameFields([steps], [{ ...steps }])).toBe(true);
    expect(sameFields([steps], [{ ...steps, label: "Other" }])).toBe(false);
    expect(sameFields([steps, text], [text, steps])).toBe(false);
  });
});

describe("drafts", () => {
  it("begins from the workflow and drops a part typed back to what is saved", () => {
    const first = editDraft(null, entry, { name: "Fox 2" });
    expect(first).toEqual({ name: "Fox 2", description: null, fields: null, baseUpdatedAt: T0 });
    expect(editDraft(first, entry, { name: "Fox" })).toBeNull();
    const edited = editDraft(null, entry, { fields: [{ ...text, label: "Changed" }] });
    expect(edited?.fields).not.toBeNull();
    expect(editDraft(edited, entry, { fields: entry.fields })).toBeNull();
  });

  it("is stale when the workflow is not the one the draft began from", () => {
    const draft = editDraft(null, entry, { name: "Fox 2" });
    if (draft === null) throw new Error("no draft");
    expect(isDraftStale(draft, entry)).toBe(false);
    expect(isDraftStale(draft, { ...entry, updatedAt: T1 })).toBe(true);
    // An undo takes the workflow back to an older time: that is a change too.
    expect(isDraftStale(draft, { ...entry, updatedAt: "2025-01-01T00:00:00.000Z" })).toBe(true);
    const kept = keepDraft(draft, { ...entry, updatedAt: T1 });
    expect(kept !== null && isDraftStale(kept, { ...entry, updatedAt: T1 })).toBe(false);
  });

  it("takes in our own save: what was sent leaves, what was typed since stays", () => {
    const draft: Draft = {
      name: "Fox 2 ",
      description: "typed since",
      fields: null,
      baseUpdatedAt: T0,
    };
    const after = absorbSaved(draft, { name: "Fox 2" }, { record: "r", updatedAt: T1 }, T0);
    expect(after).toEqual({
      name: null,
      description: "typed since",
      fields: null,
      baseUpdatedAt: T1,
    });
    const typedOver = absorbSaved(draft, { name: "Fox 1" }, { record: "r", updatedAt: T1 }, T0);
    expect(typedOver?.name).toBe("Fox 2 ");
  });

  it("sends only the changed, trimmed name and description", () => {
    const draft: Draft = { name: " Fox 2 ", description: "A fox", fields: null, baseUpdatedAt: T0 };
    expect(infoChange(draft, entry)).toEqual({ name: "Fox 2" });
    expect(infoChange(null, entry)).toEqual({});
  });

  it("draws our save until the state knows its record", () => {
    const ahead: AheadSave = {
      record: "r1",
      updatedAt: T1,
      from: T0,
      change: { name: "Saved", target: { provider: "fake", target: "one" } },
    };
    const drawn = workflowAhead(entry, ahead);
    expect(drawn.name).toBe("Saved");
    expect(drawn.target).toEqual({ provider: "fake", target: "one" });
    expect(workflowAhead({ ...entry, updatedAt: T1 }, ahead).name).toBe("Fox");

    const state = {
      head: "r0",
      tip: "r0",
      components: { proj: { records: [{ id: "r0", status: "done" }] } },
    };
    expect(pendingSaves({ w1: ahead }, state)).toEqual({ w1: ahead });
    expect(pendingSaves({ w1: ahead }, { ...state, tip: "r1" })).toEqual({});
    // The save's record is written before it runs: a state that names it while it is still
    // running does not hold the save yet, and the save stays remembered.
    for (const status of ["pending", "running", "done"]) {
      const named = {
        head: "r1",
        tip: "r1",
        components: { proj: { records: [{ id: "r1", status }] } },
      };
      expect(pendingSaves({ w1: ahead }, named)).toEqual(status === "done" ? {} : { w1: ahead });
    }
    const saves = {};
    expect(pendingSaves(saves, state)).toBe(saves);
  });

  it("begins a draft typed in the gap after a save from that save", () => {
    const ahead: AheadSave = { record: "r1", updatedAt: T1, from: T0, change: {} };
    const draft: Draft = { name: "x", description: null, fields: null, baseUpdatedAt: T0 };
    expect(rebaseDraft(draft, ahead)?.baseUpdatedAt).toBe(T1);
    expect(rebaseDraft(draft, null)).toBe(draft);
  });

  it("is never stale through our own save: lagging state, arrival, and a draft begun meanwhile", () => {
    const ahead: AheadSave = {
      record: "r1",
      updatedAt: T1,
      from: T0,
      change: { name: "Saved" },
    };
    // The state still shows T0: the view draws the workflow as the save left it (T1).
    const drawn = workflowAhead(entry, ahead);
    const begun = editDraft(null, drawn, { description: "typed" });
    expect(begun?.baseUpdatedAt).toBe(T1);
    expect(begun !== null && isDraftStale(begun, drawn)).toBe(false);
    // A draft that began before the save answered moves onto the save.
    const before: Draft = { name: null, description: "typed", fields: null, baseUpdatedAt: T0 };
    const absorbed = absorbSaved(before, { name: "Saved" }, ahead, T0);
    expect(absorbed?.baseUpdatedAt).toBe(T1);
    // The state arrives at T1.
    const arrived = { ...entry, name: "Saved", updatedAt: T1 };
    expect(absorbed !== null && isDraftStale(absorbed, arrived)).toBe(false);
    expect(begun !== null && isDraftStale(begun, arrived)).toBe(false);
  });

  it("is stale after an undo that follows the state's acknowledgement of our save", () => {
    // Our save R1 is known to the state (the own-save memory is dropped); a new draft begins on T1.
    const saved = { ...entry, updatedAt: T1 };
    const draft = editDraft(null, saved, { fields: [{ ...text, label: "Changed" }] });
    if (draft === null) throw new Error("no draft");
    expect(isDraftStale(draft, saved)).toBe(false);
    // Undo: the workflow is back at T0.
    expect(isDraftStale(draft, entry)).toBe(true);
  });

  it("is stale after a change from elsewhere, and our save of another part does not hide it", () => {
    const draft: Draft = {
      name: "Mine",
      description: null,
      fields: [{ ...text, label: "Changed" }],
      baseUpdatedAt: T0,
    };
    const foreign = { ...entry, updatedAt: T1 };
    expect(isDraftStale(draft, foreign)).toBe(true);
    // A save built on the foreign state (from T1) must not move a draft that began on T0.
    const ahead: AheadSave = { record: "r2", updatedAt: T2, from: T1, change: { name: "Mine" } };
    expect(rebaseDraft(draft, ahead)).toBe(draft);
    const after = absorbSaved(draft, { name: "Mine" }, ahead, T1);
    expect(after?.baseUpdatedAt).toBe(T0);
    expect(after?.name).toBeNull();
    expect(after !== null && isDraftStale(after, { ...entry, updatedAt: T2 })).toBe(true);
  });
});

describe("the run form", () => {
  it("drops only the values that no longer fit the saved fields", () => {
    const form: FormState = {
      ...EMPTY_FORM,
      values: { "1.text": "a cat", "2.steps": 30, "2.seed": 5, gone: "x" },
      media: { "4.image": "a1", gone: "a1" },
    };
    expect(cleanForm(form, entry.fields)).toEqual({
      ...EMPTY_FORM,
      values: { "1.text": "a cat", "2.steps": 30, "2.seed": 5 },
      media: { "4.image": "a1" },
    });
    // The range shrank under the value, and the text field became a number.
    const changed = [
      { ...steps, max: 10 },
      { ...text, type: "integer" as const, default: 1 },
      seed,
    ];
    expect(cleanForm(form, changed).values).toEqual({ "2.seed": 5 });
    expect(cleanForm(EMPTY_FORM, entry.fields)).toBe(EMPTY_FORM);
  });

  it("names every value, the defaults too, and no seed while it is random", () => {
    const form: FormState = {
      ...EMPTY_FORM,
      values: { "1.text": "a fox", "2.steps": 30 },
    };
    const call = buildRun(entry, form, place.key, views);
    expect(call.params).toEqual({
      workflow: "w1",
      values: { "1.text": "a fox", "2.steps": 30 },
      count: 1,
      target: { provider: "fake", target: "one" },
    });
    expect(call.inputs).toEqual([]);
    expect(call.name).toBe("Fox");
    // An untouched form names the defaults: the batch then says what it ran with, whatever the
    // workflow's defaults become later.
    expect(buildRun(entry, EMPTY_FORM, place.key, views).params["values"]).toEqual({
      "1.text": "a fox",
      "2.steps": 20,
    });
  });

  it("sends a fixed seed even when it equals the default", () => {
    const call = buildRun(entry, { ...EMPTY_FORM, values: { "2.seed": 7 } }, null, views);
    expect(call.params["values"]).toEqual({ "1.text": "a fox", "2.steps": 20, "2.seed": 7 });
    expect("target" in call.params).toBe(false);
  });

  it("pairs the media inputs with their fields and leaves out an asset that is gone or of another kind", () => {
    const withImage = buildRun(entry, { ...EMPTY_FORM, media: { "4.image": "a1" } }, null, views);
    expect(withImage.inputs).toEqual([{ role: "media", ref: "a1" }]);
    expect(withImage.params["media_fields"]).toEqual(["4.image"]);
    const wrongKind = buildRun(entry, { ...EMPTY_FORM, media: { "4.image": "a2" } }, null, views);
    expect(wrongKind.inputs).toEqual([]);
    expect("media_fields" in wrongKind.params).toBe(false);
    const gone = buildRun(entry, { ...EMPTY_FORM, media: { "4.image": "zz" } }, null, views);
    expect(gone.inputs).toEqual([]);
  });

  it("finds a pick that can no longer be used", () => {
    const form: FormState = { ...EMPTY_FORM, media: { "4.image": "a2" } };
    expect(unusablePicks(entry, form, views).map((field) => field.id)).toEqual(["4.image"]);
    expect(unusablePicks(entry, { ...EMPTY_FORM, media: { "4.image": "zz" } }, views)).toHaveLength(
      1,
    );
    expect(unusablePicks(entry, { ...EMPTY_FORM, media: { "4.image": "a1" } }, views)).toEqual([]);
    expect(unusablePicks(entry, EMPTY_FORM, views)).toEqual([]);
  });

  it("names the batch by its label and trims it", () => {
    const call = buildRun(entry, { ...EMPTY_FORM, count: 3, label: "  foxes " }, null, views);
    expect(call.params["label"]).toBe("foxes");
    expect(call.params["count"]).toBe(3);
    expect(call.name).toBe("foxes");
  });
});

function file(id: string) {
  return {
    id,
    mime: "image/png",
    name: `${id}.png`,
    url: `/a/${id}`,
    made_by: null,
  };
}

describe("the usable assets", () => {
  it("leaves out an asset the library no longer holds or has set aside", () => {
    const state = {
      assets: [file("kept"), file("deleted"), file("held")],
      components: {
        asset: {
          items: {
            kept: { review: "adopted" },
            held: { review: "held" },
          },
        },
      },
    };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fixture holding only what `assetViews` reads
    const usable = assetViews(state as never);
    expect([...usable.keys()]).toEqual(["kept"]);
    expect(assetViews(null).size).toBe(0);
  });
});

describe("the limits the server counts in UTF-16 units", () => {
  it("refuses a field label of astral characters over the limit", () => {
    // 60 astral characters are 60 code points but 120 UTF-16 units.
    expect(fieldProblem({ ...text, label: "😀".repeat(60) })).not.toBeNull();
    expect(fieldProblem({ ...text, label: "😀".repeat(50) })).toBeNull();
  });
});
