import type { Preset, PresetInfo, PresetProposal } from "@cs/preset/types";
import { PRESET_CONTEXT_LIMITS, PRESET_LIMITS } from "@cs/preset/types";
import { describe, expect, it } from "vitest";
import {
  FOLD_CHARS,
  HISTORY_LIMIT,
  NEW_DRAFT,
  NEW_EDIT,
  absorbStored,
  changeOf,
  draftChanges,
  draftAfterSave,
  draftOf,
  draftProblems,
  foldedText,
  isLong,
  pendingByPreset,
  presetRows,
  proposalSections,
  proposalView,
  proposalsOfTurn,
  sameTags,
  toggleTag,
  toolRowOf,
} from "./model.ts";
import { readPresetMeta } from "./guards.ts";
import type { PresetToolMeta } from "./guards.ts";

const T0 = "2026-11-29T10:00:00.000Z";

function info(id: string, name: string, extra: Partial<PresetInfo> = {}): PresetInfo {
  return {
    id,
    name,
    description: "",
    enabled: true,
    inline: false,
    auto_improve: false,
    rev: "00000000",
    created_at: T0,
    updated_at: T0,
    chars: 10,
    ...extra,
  };
}

function preset(extra: Partial<Preset> = {}): Preset {
  return {
    id: "a",
    name: "Fox rules",
    description: "How foxes look",
    content: "Use red fur.",
    enabled: true,
    inline: false,
    auto_improve: false,
    rev: "00000000",
    created_at: T0,
    updated_at: T0,
    ...extra,
  };
}

function proposal(id: string, extra: Partial<PresetProposal> = {}): PresetProposal {
  return {
    id,
    action: "update",
    preset: "a",
    preset_name: "Old name",
    session: "s1",
    turn: "1",
    note: "the user said so",
    edits: [{ old_text: "red", new_text: "orange" }],
    base_rev: "00000000",
    status: "pending",
    created_at: T0,
    told: false,
    ...extra,
  };
}

describe("presetRows", () => {
  it("joins the list with the pending count of each preset", () => {
    const rows = presetRows(
      [info("a", "A", { inline: true }), info("b", "B")],
      [
        proposal("p1"),
        proposal("p2"),
        proposal("p3", { status: "accepted" }),
        proposal("p4", { action: "create", preset: null }),
      ],
    );
    expect(rows.map((row) => [row.id, row.pending, row.inline])).toEqual([
      ["a", 2, true],
      ["b", 0, false],
    ]);
    expect(pendingByPreset([proposal("p1", { preset: null })]).size).toBe(0);
  });
});

describe("proposalView and changeOf", () => {
  it("names the preset as it is now and keeps what the proposal changes", () => {
    const view = proposalView(proposal("p1", { name: "New name" }), [info("a", "Fox rules")]);
    expect(view).toMatchObject({
      id: "p1",
      presetId: "a",
      presetName: "Fox rules",
      status: "pending",
      error: null,
      change: {
        edits: [{ old_text: "red", new_text: "orange" }],
        content: null,
        name: "New name",
        description: null,
        inline: null,
      },
    });
  });

  it("falls back to the recorded name, and says why a proposal failed", () => {
    const view = proposalView(
      proposal("p1", { status: "failed", error: "The preset was deleted." }),
      [],
    );
    expect(view.presetName).toBe("Old name");
    expect(view.error).toBe("The preset was deleted.");
  });

  it("reads a create: the new text, the name, the description and whether it is inline", () => {
    const create = proposal("c1", {
      action: "create",
      preset: null,
      preset_name: "Owl rules",
      name: "Owl rules",
      description: "",
      content: "Owls are round.",
    });
    delete create.edits;
    expect(changeOf(create)).toEqual({
      edits: null,
      content: "Owls are round.",
      name: "Owl rules",
      description: "",
      inline: false,
      tags: [],
    });
    // An accepted create names the preset it made.
    expect(
      proposalView({ ...create, status: "accepted", created_preset: "z" }, [info("z", "Owl")])
        .presetId,
    ).toBe("z");
  });
});

describe("proposalSections", () => {
  it("puts the pending ones first and the latest decisions after, for all or one preset", () => {
    const list = [
      proposal("p1"),
      proposal("d1", { status: "rejected", decided_at: "2026-11-29T10:01:00.000Z" }),
      proposal("d2", { status: "auto", decided_at: "2026-11-29T10:02:00.000Z" }),
      proposal("other", { preset: "b" }),
    ];
    const all = proposalSections(list, []);
    expect(all.pending.map((entry) => entry.id)).toEqual(["p1", "other"]);
    expect(all.decided.map((entry) => entry.id)).toEqual(["d2", "d1"]);
    const onlyA = proposalSections(list, [], "a");
    expect(onlyA.pending.map((entry) => entry.id)).toEqual(["p1"]);
  });

  it("keeps a short history", () => {
    const many = Array.from({ length: HISTORY_LIMIT + 5 }, (_, index) =>
      proposal(`d${String(index)}`, { status: "accepted", decided_at: T0 }),
    );
    expect(proposalSections(many, []).decided).toHaveLength(HISTORY_LIMIT);
  });
});

describe("isLong and foldedText", () => {
  it("folds a text by characters or lines", () => {
    expect(isLong("short")).toBe(false);
    expect(isLong("x".repeat(FOLD_CHARS + 1))).toBe(true);
    expect(isLong("a\n".repeat(20))).toBe(true);
    expect(foldedText("a\n".repeat(20)).split("\n")).toHaveLength(12);
    expect(foldedText("x".repeat(FOLD_CHARS * 2))).toHaveLength(FOLD_CHARS);
  });
});

describe("the draft", () => {
  it("sends only what changed, names and descriptions compared trimmed", () => {
    const base = preset();
    expect(draftChanges(base, draftOf(base))).toEqual({});
    expect(draftChanges(base, { ...draftOf(base), name: " Fox rules " })).toEqual({});
    expect(
      draftChanges(base, {
        ...draftOf(base),
        content: "Use orange fur.",
        inline: true,
        autoImprove: true,
      }),
    ).toEqual({ content: "Use orange fur.", inline: true, auto_improve: true });
    expect(draftChanges(base, { ...draftOf(base), description: "", enabled: false })).toEqual({
      description: "",
      enabled: false,
    });
  });

  it("lets an untouched draft follow the stored preset and marks a touched one stale", () => {
    const first = absorbStored(NEW_EDIT, preset());
    expect(first).toEqual({ base: preset(), draft: draftOf(preset()), stale: false });
    const moved = preset({ content: "Use blue fur.", rev: "11111111" });
    expect(absorbStored(first, moved)).toEqual({
      base: moved,
      draft: draftOf(moved),
      stale: false,
    });
    const touched = { ...first, draft: { ...first.draft, name: "Fox notes" } };
    const after = absorbStored(touched, moved);
    expect(after.draft.name).toBe("Fox notes");
    expect(after.draft.content).toBe("Use red fur.");
    expect(after.base).toBe(moved);
    expect(after.stale).toBe(true);
    // The same stored preset read again does not mark it.
    expect(absorbStored(touched, preset()).stale).toBe(false);
  });

  it("checks the route's limits", () => {
    expect(draftProblems(NEW_DRAFT)).toEqual({ name: "required", content: "required" });
    expect(draftProblems({ ...NEW_DRAFT, name: "A", content: "x" })).toEqual({});
    expect(
      draftProblems({
        ...NEW_DRAFT,
        name: "x".repeat(PRESET_LIMITS.nameChars + 1),
        description: "two\nlines",
        content: "x".repeat(PRESET_LIMITS.contentChars + 1),
      }),
    ).toEqual({ name: "tooLong", description: "oneLine", content: "tooLong" });
  });
});

describe("draftAfterSave", () => {
  it("takes the stored value of what was sent and keeps what was typed while the save was out", () => {
    const sent = { ...draftOf(preset()), name: " New name ", content: "sent text" };
    const saved = preset({ name: "New name", content: "sent text" });
    // Nothing typed meanwhile: the draft is the stored preset.
    expect(draftAfterSave(sent, sent, saved)).toEqual(draftOf(saved));
    // Typed on after the save was sent: that text and that switch stay.
    const now = { ...sent, content: "sent text and more", inline: !sent.inline };
    const after = draftAfterSave(sent, now, saved);
    expect(after).toEqual({
      ...draftOf(saved),
      content: "sent text and more",
      inline: !sent.inline,
    });
    // What stayed is a change against the stored preset, so the editor still offers to save it.
    expect(Object.keys(draftChanges(saved, after)).toSorted()).toEqual(["content", "inline"]);
  });
});

describe("readPresetMeta", () => {
  it("reads the meta the preset tools put on their result", () => {
    expect(readPresetMeta({ proposal: "p1", status: "proposed", preset: "a" })).toEqual({
      proposal: "p1",
      status: "proposed",
      preset: "a",
    });
    expect(readPresetMeta({ proposal: "p2", status: "applied", preset: "b", extra: 1 })).toEqual({
      proposal: "p2",
      status: "applied",
      preset: "b",
    });
  });

  it("refuses any other shape", () => {
    expect(readPresetMeta(undefined)).toBeNull();
    expect(readPresetMeta(null)).toBeNull();
    expect(readPresetMeta({})).toBeNull();
    expect(readPresetMeta([])).toBeNull();
    expect(readPresetMeta({ proposal: "", status: "proposed", preset: "a" })).toBeNull();
    expect(readPresetMeta({ proposal: 1, status: "proposed", preset: "a" })).toBeNull();
    expect(readPresetMeta({ proposal: "p", status: "pending", preset: "a" })).toBeNull();
    expect(readPresetMeta({ proposal: "p", status: "proposed" })).toBeNull();
    // The meta of an operation tool (`@cs/ui-chat-cards`) is not ours.
    expect(
      readPresetMeta({ record: "r", tool: "asset.tag", status: "ok", outputs: [] }),
    ).toBeNull();
  });
});

describe("toolRowOf", () => {
  const meta: PresetToolMeta = { proposal: "mine", status: "proposed", preset: "a" };

  it("draws the card of the proposal the meta names, and no other", () => {
    // Same session, turn, action and note: only the id tells them apart.
    const list = [proposal("other"), proposal("mine"), proposal("third")];
    const row = toolRowOf(meta, list, false);
    expect(row.kind === "card" ? row.proposal.id : null).toBe("mine");
    expect(toolRowOf({ ...meta, proposal: "other" }, list, true)).toEqual({
      kind: "card",
      proposal: list[0],
    });
  });

  it("waits for a read while the store has not shown the named proposal", () => {
    expect(toolRowOf(meta, null, false)).toEqual({ kind: "finding" });
    expect(toolRowOf(meta, [proposal("other")], false)).toEqual({ kind: "finding" });
  });

  it("draws the plain row with the meta when the id is unknown after a read", () => {
    expect(toolRowOf(meta, [proposal("other")], true)).toEqual({ kind: "plain", meta });
    expect(toolRowOf(meta, null, true)).toEqual({ kind: "plain", meta });
  });

  it("draws the plain row without a meta, whatever the store holds", () => {
    expect(toolRowOf(null, [proposal("mine")], false)).toEqual({ kind: "plain", meta: null });
    expect(toolRowOf(null, null, true)).toEqual({ kind: "plain", meta: null });
  });
});

describe("proposalsOfTurn", () => {
  it("lists the session's proposals of one turn, oldest first", () => {
    const list = [
      proposal("b", { created_at: "2026-11-29T10:00:02.000Z" }),
      proposal("a", { created_at: "2026-11-29T10:00:01.000Z" }),
      proposal("other-turn", { turn: "2" }),
      proposal("other-session", { session: "s2" }),
    ];
    expect(proposalsOfTurn(list, "s1", 1).map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("context tags", () => {
  it("puts the tags of a preset in its row, and an old entry has none", () => {
    const rows = presetRows(
      [
        info("a", "A", { kinds: ["shot"], roles: ["planner", "producer"], families: ["sdxl"] }),
        info("b", "B"),
      ],
      [],
    );
    expect(rows[0]).toMatchObject({
      kinds: ["shot"],
      roles: ["planner", "producer"],
      families: ["sdxl"],
    });
    expect(rows[1]).toMatchObject({ kinds: [], roles: [], families: [] });
  });

  it("sends only the tag fields the draft changes, whole, and an empty list removes", () => {
    const base = preset({ kinds: ["shot"], roles: ["writer", "planner"] });
    const same = { ...draftOf(base), roles: ["planner", "writer"] };
    expect(draftChanges(base, same)).toEqual({});
    expect(
      draftChanges(base, { ...draftOf(base), kinds: [], families: ["sdxl", "flux1"] }),
    ).toEqual({ kinds: [], families: ["sdxl", "flux1"] });
    expect(sameTags(["a", "b"], ["b", "a"])).toBe(true);
    expect(toggleTag(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleTag(["a", "b"], "a")).toEqual(["b"]);
  });

  it("keeps a tag the user changed while a save was out", () => {
    const sent = { ...NEW_DRAFT, kinds: ["shot"] };
    const now = { ...sent, kinds: ["shot", "audio"] };
    expect(draftAfterSave(sent, now, preset({ kinds: ["shot"] })).kinds).toEqual(["shot", "audio"]);
    expect(draftAfterSave(sent, sent, preset({ kinds: ["shot"] })).kinds).toEqual(["shot"]);
  });

  it("refuses more families than the limit", () => {
    const many = Array.from(
      { length: PRESET_CONTEXT_LIMITS.perField + 1 },
      (_, index) => `f${String(index)}`,
    );
    expect(draftProblems({ ...NEW_DRAFT, name: "n", content: "c", families: many })).toEqual({
      families: "tooMany",
    });
  });

  it("shows a proposal's tag change with the list before only while it waits", () => {
    const tagged = proposal("t1", {
      kinds: ["character"],
      roles: [],
    });
    delete tagged.edits;
    const list = [info("a", "A", { kinds: ["shot"], roles: ["writer"] })];
    expect(proposalView(tagged, list).change.tags).toEqual([
      { field: "roles", before: ["writer"], after: [] },
      { field: "kinds", before: ["shot"], after: ["character"] },
    ]);
    expect(proposalView({ ...tagged, status: "accepted" }, list).change.tags[0]?.before).toBeNull();
    const create = proposal("t2", {
      action: "create",
      preset: null,
      roles: ["director"],
      kinds: [],
    });
    expect(changeOf(create).tags).toEqual([{ field: "roles", before: null, after: ["director"] }]);
  });
});
