import type { ProjectAsset, WireState } from "@cs/api/wire";
import type { CharSlice, CharacterItem } from "@cs/character/types";
import type { LocSlice, LocationItem } from "@cs/location/types";
import type { AssetId, ProjectId, Proposal, RecordId } from "@cs/project/types";
import type { StyleItem, StyleSlice } from "@cs/style/types";
import { describe, expect, it } from "vitest";
import type { ProfileChanges, ProfileDraft, RefItem } from "./contract.ts";
import { KINDS } from "./kinds.ts";
import type { KnownRecords, PendingSave } from "./model.ts";
import {
  NOTE_FIELD,
  addPending as addPendingOf,
  applyChanges as applyChangesOf,
  assetViews,
  availableKinds,
  baseAfterSave as baseAfterSaveOf,
  changesOf as changesOfKind,
  draftErrors as draftErrorsOf,
  draftOf as draftOfKind,
  focusOf,
  foreignFields as foreignFieldsOf,
  foreignItems,
  itemRows,
  libraryItems,
  noteFieldAfter,
  noteToSend,
  pendingShown as pendingShownOf,
  pickerItems,
  projectChoices,
  proposedItems,
  refSliceOf,
  roleGroups,
  stateKnows,
  unseenRoles,
} from "./model.ts";

const C = KINDS.character;
const L = KINDS.location;
const S = KINDS.style;

// The character cases below were written before the view had kinds; these bind the kind.
const draftOf = (item: RefItem): ProfileDraft => draftOfKind(C, item);
const changesOf = (item: RefItem, draft: ProfileDraft): ProfileChanges =>
  changesOfKind(C, item, draft);
const applyChanges = (draft: ProfileDraft, changes: ProfileChanges): ProfileDraft =>
  applyChangesOf(C, draft, changes);
const baseAfterSave = (base: RefItem, sent: ProfileChanges) => baseAfterSaveOf(C, base, sent);
const addPending = (base: RefItem, pending: PendingSave | null, sent: ProfileChanges) =>
  addPendingOf(C, base, pending, sent);
const pendingShown = (item: RefItem, pending: PendingSave): boolean =>
  pendingShownOf(C, item, pending);
const foreignFields = (base: RefItem, item: RefItem, pending: PendingSave | null) =>
  foreignFieldsOf(C, base, item, pending);
const draftErrors = (draft: ProfileDraft, slice: CharSlice | LocSlice, self: string) =>
  draftErrorsOf(C, draft, slice, self);
const charSliceOf = (state: Parameters<typeof refSliceOf>[1]) => refSliceOf(C, state);

/** A draft with some fields set: the name, text fields by key, or a tag list. */
function edited(
  draft: ProfileDraft,
  patch: {
    name?: string;
    text?: Record<string, string>;
    prompt_tags?: string[];
    negative_tags?: string[];
  },
): ProfileDraft {
  return { ...draft, ...patch, text: { ...draft.text, ...patch.text } };
}

// Brands are compile-time only; these guards let the fixtures carry them without a cast.
function isId(value: string): value is AssetId & RecordId & ProjectId {
  return value !== "";
}
function brand(value: string): AssetId & RecordId & ProjectId {
  if (!isId(value)) throw new Error("empty id");
  return value;
}

function character(id: string, name: string, extra: Partial<CharacterItem> = {}): CharacterItem {
  return {
    id: brand(id),
    name,
    summary: "",
    appearance: "",
    personality: "",
    background: "",
    speech_style: "",
    voice_hint: "",
    restrictions: "",
    notes: "",
    prompt_tags: [],
    negative_tags: [],
    portrait: null,
    references: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function sliceOf(items: CharacterItem[], roles = [{ key: "face", label: "얼굴" }]): CharSlice {
  const byId: CharSlice["items"] = {};
  for (const item of items) byId[item.id] = item;
  return { items: byId, roles };
}

function file(id: string, mime = "image/png", thumb?: string): ProjectAsset {
  return {
    id: brand(id),
    mime,
    name: `${id}.png`,
    url: `/api/cs/asset?id=${id}`,
    ...(thumb === undefined ? {} : { thumb_url: thumb }),
    made_by: null,
  };
}

function proposal(id: string, operation: string, params: Record<string, unknown>): Proposal {
  return {
    id: brand(id),
    operation,
    operation_version: "1",
    params,
    inputs: [],
    based_on: null,
    supersedes: [],
    intent: "",
    session: null,
    turn: null,
    tool_call: null,
    created_at: "2026-01-01T00:00:00.000Z",
    status: "pending",
  };
}

function stateOf(
  slice: CharSlice | null,
  options: {
    assets?: ProjectAsset[];
    proposals?: Proposal[];
    library?: Record<string, "adopted" | "pending" | "held">;
    loc?: LocSlice;
    style?: StyleSlice;
  } = {},
): WireState {
  const proposals: Record<RecordId, Proposal> = {};
  for (const entry of options.proposals ?? []) proposals[entry.id] = entry;
  const assetItems: NonNullable<WireState["components"]["asset"]>["items"] = {};
  for (const [id, review] of Object.entries(options.library ?? {})) {
    assetItems[brand(id)] = {
      id: brand(id),
      origin: "import",
      record: brand("r0"),
      added_at: `2026-01-0${id.length}T00:00:00.000Z`,
      review,
      folder: null,
      tags: [],
    };
  }
  const base = {
    proj: { records: [], stale: {}, superseded: {}, created_by: {}, proposals },
    asset: { items: assetItems, folders: {}, marks: {} },
  };
  return {
    project: { id: brand("p"), title: "P", created_at: "2026-01-01T00:00:00.000Z", path: "/p" },
    head: brand("r0"),
    tip: brand("r0"),
    components: Object.assign(
      base,
      slice === null ? {} : { char: slice },
      options.loc === undefined ? {} : { loc: options.loc },
      options.style === undefined ? {} : { style: options.style },
    ),
    progress: {},
    assets: options.assets ?? [],
  };
}

describe("charSliceOf", () => {
  it("reads the slice and refuses a state without one or with a broken one", () => {
    const slice = sliceOf([character("c1", "Ann")]);
    expect(charSliceOf(stateOf(slice))).toBe(slice);
    expect(charSliceOf(stateOf(null))).toBeNull();
    expect(charSliceOf(null)).toBeNull();
    const broken = stateOf(null);
    Object.assign(broken.components, { char: { items: [], roles: "x" } });
    expect(charSliceOf(broken)).toBeNull();
  });
});

describe("assetViews and pickerItems", () => {
  it("draws images with their preview, or the file itself, and lists library images but not held ones", () => {
    const state = stateOf(sliceOf([]), {
      assets: [file("a", "image/png", "/t/a"), file("bb", "image/png"), file("cc", "video/mp4")],
      library: { a: "adopted", bb: "pending", cc: "adopted", dd: "held" },
    });
    const views = assetViews(state);
    expect(views.get("a")?.thumbUrl).toBe("/t/a");
    expect(views.get("bb")?.thumbUrl).toBe("/api/cs/asset?id=bb");
    expect(views.get("cc")?.thumbUrl).toBeNull();
    // Newest first (the fixture dates by id length), images only, no held, no unlisted file.
    expect(pickerItems(state, views).map((item) => item.id)).toEqual(["bb", "a"]);
  });
});

describe("itemRows", () => {
  const slice = sliceOf([
    character("c1", "Zed", { summary: "a knight", prompt_tags: ["armor"] }),
    character("c2", "Ann", { summary: "a baker" }),
  ]);
  it("sorts by name and marks the characters with a proposal", () => {
    const rows = itemRows(slice, new Map(), new Set(["c2"]), "");
    expect(rows.map((row) => [row.name, row.proposal])).toEqual([
      ["Ann", true],
      ["Zed", false],
    ]);
  });
  it("matches every word against the name, the summary and the tags, ignoring case", () => {
    expect(itemRows(slice, new Map(), new Set(), "KNIGHT armor").map((row) => row.id)).toEqual([
      "c1",
    ]);
    expect(itemRows(slice, new Map(), new Set(), "baker zed")).toEqual([]);
  });
});

describe("proposedItems", () => {
  it("finds pending char.update proposals by id or name, and the only character when unnamed", () => {
    const slice = sliceOf([character("c1", "Ann"), character("c2", "Bob")]);
    const state = stateOf(slice, {
      proposals: [
        proposal("p1", "char.update", { character: "c1" }),
        proposal("p2", "char.update", { character: " bob " }),
        proposal("p3", "char.delete", { character: "c1" }),
      ],
    });
    expect([...proposedItems(C, state, slice)].toSorted()).toEqual(["c1", "c2"]);
    const alone = sliceOf([character("c1", "Ann")]);
    const unnamed = stateOf(alone, { proposals: [proposal("p4", "char.update", {})] });
    expect([...proposedItems(C, unnamed, alone)]).toEqual(["c1"]);
    const decided = proposal("p5", "char.update", { character: "c1" });
    decided.status = "accepted";
    expect(proposedItems(C, stateOf(alone, { proposals: [decided] }), alone).size).toBe(0);
  });
});

describe("the profile draft", () => {
  const item = character("c1", "Ann", { summary: "baker", prompt_tags: ["a", "b"] });

  it("has no changes when nothing was edited, or only white space around a value", () => {
    expect(changesOf(item, draftOf(item))).toEqual({});
    expect(changesOf(item, edited(draftOf(item), { text: { summary: "  baker " } }))).toEqual({});
    expect(changesOf(item, { ...draftOf(item), prompt_tags: [" a", "b", "a", ""] })).toEqual({});
  });

  it("lists only the fields that changed, in the form the server keeps", () => {
    const draft = edited(draftOf(item), {
      name: " Anna ",
      text: { notes: "x" },
      negative_tags: ["bad", "bad"],
    });
    expect(changesOf(item, draft)).toEqual({ name: "Anna", notes: "x", negative_tags: ["bad"] });
  });

  it("applies changes onto a draft without touching the other fields", () => {
    const draft = applyChanges(draftOf(item), { name: "Anna", notes: "n", negative_tags: ["x"] });
    expect(draft).toEqual(
      edited(draftOf(item), { name: "Anna", text: { notes: "n" }, negative_tags: ["x"] }),
    );
  });

  it("names the fields that break a rule", () => {
    const slice = sliceOf([item, character("c2", "Bob")]);
    expect(draftErrors(draftOf(item), slice, "c1")).toEqual({});
    const draft = edited(draftOf(item), {
      name: " bob ",
      text: { summary: "x".repeat(201) },
      prompt_tags: ["y".repeat(61)],
      negative_tags: Array.from({ length: 61 }, (_, index) => `t${String(index)}`),
    });
    expect(Object.keys(draftErrors(draft, slice, "c1")).toSorted()).toEqual([
      "name",
      "negative_tags",
      "prompt_tags",
      "summary",
    ]);
    expect(Object.keys(draftErrors(edited(draftOf(item), { name: " " }), slice, "c1"))).toEqual([
      "name",
    ]);
    // Counted in code points, like the server: 200 emoji are 200 characters, not 400.
    expect(
      draftErrors(edited(draftOf(item), { text: { summary: "😀".repeat(200) } }), slice, "c1"),
    ).toEqual({});
  });
});

describe("own saves and changes from outside", () => {
  const before = character("c1", "Ann", { summary: "a", notes: "n" });

  it("moves the base to what was saved", () => {
    const base = baseAfterSave(before, { summary: "b", prompt_tags: ["t"] });
    expect(base.summary).toBe("b");
    expect(base.prompt_tags).toEqual(["t"]);
    expect(base.notes).toBe("n");
    expect(base.updated_at).toBe(before.updated_at);
  });

  it("does not count the draft's own save, before or after it arrives", () => {
    const sent = { summary: "b" };
    const base = baseAfterSave(before, sent);
    const pending = { sent, before };
    // Not arrived: the character still has the old value.
    expect(foreignFields(base, before, pending)).toEqual([]);
    // Arrived: equal to the base.
    expect(foreignFields(base, { ...before, summary: "b" }, pending)).toEqual([]);
  });

  it("keeps each field's old value across two saves of the same field", () => {
    const first = { summary: "b" };
    const afterFirst = baseAfterSave(before, first);
    const pendingFirst = addPending(before, null, first);
    // The first save arrived; the second one is sent (summary b -> c) and has not.
    const arrived = { ...before, summary: "b" };
    const second = { summary: "c" };
    const afterSecond = baseAfterSave(afterFirst, second);
    const pending = addPending(afterFirst, pendingFirst, second);
    expect(foreignFields(afterSecond, arrived, pending)).toEqual([]);
    expect(foreignFields(afterSecond, { ...before, summary: "c" }, pending)).toEqual([]);
    // Someone else writes another value in between.
    expect(foreignFields(afterSecond, { ...before, summary: "z" }, pending)).toEqual(["summary"]);
  });

  it("counts a change from outside, also to a field that was saved", () => {
    const sent = { summary: "b" };
    const base = baseAfterSave(before, sent);
    const pending = { sent, before };
    expect(foreignFields(base, { ...before, notes: "x" }, pending)).toEqual(["notes"]);
    expect(foreignFields(base, { ...before, summary: "other" }, pending)).toEqual(["summary"]);
    expect(foreignFields(before, { ...before, notes: "x" }, null)).toEqual(["notes"]);
  });
});

/** A state whose history line is `records`, standing at `head`, ending at `tip`. */
function lineState(records: string[], head: string, tip: string): KnownRecords {
  return {
    head,
    tip,
    components: { proj: { records: records.map((id) => ({ id, status: "done" })) } },
  };
}

describe("pendingShown and stateKnows", () => {
  it("says a save has arrived when the character holds every value it sent", () => {
    const before = character("c1", "Ann", { summary: "old", notes: "n" });
    const pending = addPending(before, null, { summary: "new" });
    expect(pendingShown(before, pending)).toBe(false);
    expect(pendingShown(character("c1", "Ann", { summary: "new", notes: "n" }), pending)).toBe(
      true,
    );
    // Another field moving does not hide the arrival.
    expect(pendingShown(character("c1", "Ann", { summary: "new", notes: "theirs" }), pending)).toBe(
      true,
    );
  });

  it("sees an undo after an arrived save as a change of the character", () => {
    const before = character("c1", "Ann", { summary: "old" });
    const sent = { summary: "new" };
    const base = baseAfterSave(before, sent);
    // While the save is pending, the character still holding the old value is not a change.
    expect(foreignFields(base, before, addPending(before, null, sent))).toEqual([]);
    // Once it arrived the pending save is dropped: the old value coming back is a change.
    expect(foreignFields(base, before, null)).toEqual(["summary"]);
  });

  it("knows a record among the state's records, at its position or at the end of its line", () => {
    expect(stateKnows(null, "r5")).toBe(false);
    expect(stateKnows(lineState(["r1"], "r1", "r1"), "r5")).toBe(false);
    expect(stateKnows(lineState(["r1", "r5"], "r5", "r5"), "r5")).toBe(true);
    // Undone: the position is before the record, the line still ends at it.
    expect(stateKnows(lineState(["r1"], "r1", "r5"), "r5")).toBe(true);
    // Written and not finished: the state names the record before it holds its change.
    for (const status of ["pending", "running"]) {
      const early = {
        head: "r5",
        tip: "r5",
        components: { proj: { records: [{ id: "r5", status }] } },
      };
      expect(stateKnows(early, "r5")).toBe(false);
    }
  });
});

describe("the reference note field", () => {
  it("sends a text that differs from the note last sent, or from the stored note", () => {
    expect(noteToSend(NOTE_FIELD, "old")).toBeNull();
    expect(noteToSend({ draft: " old ", sent: null }, "old")).toBeNull();
    expect(noteToSend({ draft: " new ", sent: null }, "old")).toBe("new");
    // The stored note lags behind our save: typing the earlier text back is a change.
    expect(noteToSend({ draft: "old", sent: "new" }, "old")).toBe("old");
    expect(noteToSend({ draft: "new", sent: "new" }, "old")).toBeNull();
  });

  it("follows our save when it arrives, keeping what was typed after it was sent", () => {
    expect(noteFieldAfter({ draft: "new", sent: "new" }, "old", "new")).toEqual(NOTE_FIELD);
    expect(noteFieldAfter({ draft: "new, more", sent: "new" }, "old", "new")).toEqual({
      draft: "new, more",
      sent: null,
    });
  });

  it("waits for our save while a state from before it arrives", () => {
    const field = { draft: "third", sent: "third" };
    expect(noteFieldAfter(field, "first", "second")).toBe(field);
    expect(noteFieldAfter(field, "second", "third")).toEqual(NOTE_FIELD);
  });

  it("follows a change made elsewhere unless something was typed", () => {
    expect(noteFieldAfter(NOTE_FIELD, "old", "theirs")).toEqual(NOTE_FIELD);
    expect(noteFieldAfter({ draft: "old", sent: null }, "old", "theirs")).toEqual(NOTE_FIELD);
    expect(noteFieldAfter({ draft: "mine", sent: null }, "old", "theirs")).toEqual({
      draft: "mine",
      sent: null,
    });
  });
});

describe("unseenRoles", () => {
  const roles = [
    { key: "a", label: "A" },
    { key: "b", label: "B" },
    { key: "c", label: "C" },
  ];
  it("lists the roles the editor has not seen, in the project's order", () => {
    expect(unseenRoles(roles, ["a"])).toEqual([roles[1], roles[2]]);
    expect(unseenRoles(roles, ["a", "b", "c", "gone"])).toEqual([]);
  });
  it("keeps a role the user removed in the editor removed: it was seen at open", () => {
    // The editor opened with a and b, the user removed b; c arrives later.
    expect(unseenRoles(roles, ["a", "b"]).map((role) => role.key)).toEqual(["c"]);
  });
});

describe("roleGroups", () => {
  it("groups by role in the project's order and puts unknown roles last", () => {
    const roles = [
      { key: "face", label: "얼굴" },
      { key: "body", label: "전신" },
    ];
    const item = character("c1", "Ann", {
      references: [
        { asset: brand("a"), role: "body", note: "n" },
        { asset: brand("b"), role: "gone", note: "" },
        { asset: brand("c"), role: "face", note: "" },
        { asset: brand("d"), role: "body", note: "" },
      ],
    });
    const views = assetViews(stateOf(sliceOf([]), { assets: [file("a")] }));
    const groups = roleGroups(item, roles, views);
    expect(groups.map((group) => [group.key, group.known, group.references.length])).toEqual([
      ["face", true, 1],
      ["body", true, 2],
      ["gone", false, 1],
    ]);
    expect(groups[1]?.references[0]?.view?.id).toBe("a");
    expect(groups[1]?.references[1]?.view).toBeNull();
  });
});

describe("the other projects' answers", () => {
  it("reads the project list without the open project and refuses a wrong shape", () => {
    const answer = [
      { id: "p1", title: "One", path: "/x" },
      { id: "p2", title: "Two" },
    ];
    expect(projectChoices(answer, "p1")).toEqual([{ id: "p2", title: "Two" }]);
    expect(projectChoices({ projects: [] }, null)).toBeNull();
    expect(projectChoices([{ id: 1, title: "x" }], null)).toBeNull();
  });

  it("reads a state's characters by name, none without the component, null for a wrong shape", () => {
    const answer = {
      components: {
        char: {
          items: {
            c2: { id: "c2", name: "Zed", summary: "s" },
            c1: { id: "c1", name: "Ann" },
            bad: { id: 3 },
          },
          roles: [],
        },
      },
    };
    expect(foreignItems(C, answer)).toEqual([
      { id: "c1", name: "Ann", summary: "" },
      { id: "c2", name: "Zed", summary: "s" },
    ]);
    expect(foreignItems(C, { components: {} })).toEqual([]);
    expect(foreignItems(C, { components: { char: 3 } })).toBeNull();
    expect(foreignItems(C, "x")).toBeNull();
  });
});

function location(id: string, name: string, extra: Partial<LocationItem> = {}): LocationItem {
  return {
    id: brand(id),
    name,
    summary: "",
    space: "",
    era_time: "",
    lighting: "",
    props: "",
    atmosphere: "",
    restrictions: "",
    notes: "",
    prompt_tags: [],
    negative_tags: [],
    portrait: null,
    references: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function style(id: string, name: string, extra: Partial<StyleItem> = {}): StyleItem {
  return {
    id: brand(id),
    name,
    summary: "",
    visual_style: "",
    color_palette: "",
    camera_lens: "",
    texture_grain: "",
    lighting_mood: "",
    restrictions: "",
    notes: "",
    prompt_tags: [],
    negative_tags: [],
    portrait: null,
    references: [],
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function locSliceOf(items: LocationItem[]): LocSlice {
  const byId: LocSlice["items"] = {};
  for (const item of items) byId[item.id] = item;
  return { items: byId, roles: [{ key: "wide", label: "전경·와이드" }] };
}

function styleSliceOf(items: StyleItem[]): StyleSlice {
  const byId: StyleSlice["items"] = {};
  for (const item of items) byId[item.id] = item;
  return { items: byId, roles: [{ key: "look", label: "전체 룩" }] };
}

describe("the kinds", () => {
  it("lists the sub-tabs of the components the project has, in their order", () => {
    expect(availableKinds(null)).toEqual([]);
    expect(availableKinds(stateOf(sliceOf([])))).toEqual(["character"]);
    const all = stateOf(sliceOf([]), { loc: locSliceOf([]), style: styleSliceOf([]) });
    expect(availableKinds(all)).toEqual(["character", "location", "style"]);
    expect(availableKinds(stateOf(null, { style: styleSliceOf([]) }))).toEqual(["style"]);
  });

  it("reads each kind's own slice", () => {
    const loc = locSliceOf([location("l1", "Roof")]);
    const state = stateOf(sliceOf([character("c1", "Ann")]), { loc });
    expect(refSliceOf(L, state)).toBe(loc);
    expect(refSliceOf(S, state)).toBeNull();
    expect(Object.keys(refSliceOf(C, state)?.items ?? {})).toEqual(["c1"]);
  });

  it("reads a focus request: an item of a kind, or a sub-tab", () => {
    expect(focusOf({ characterId: "c1" })).toEqual({ kind: "character", id: "c1" });
    expect(focusOf({ locationId: "l1" })).toEqual({ kind: "location", id: "l1" });
    expect(focusOf({ styleId: "s1" })).toEqual({ kind: "style", id: "s1" });
    expect(focusOf({ ref: "style" })).toEqual({ kind: "style", id: null });
    expect(focusOf({ locationId: "" })).toBeNull();
    expect(focusOf({ ref: "nope" })).toBeNull();
    expect(focusOf({})).toBeNull();
  });
});

describe("locations and styles", () => {
  it("finds pending loc.update and style.update proposals by their own parameter only", () => {
    const loc = locSliceOf([location("l1", "Roof"), location("l2", "Cafe")]);
    const sty = styleSliceOf([style("s1", "Noir")]);
    const state = stateOf(sliceOf([character("l1", "Same id")]), {
      loc,
      style: sty,
      proposals: [
        proposal("p1", "loc.update", { location: " cafe " }),
        proposal("p2", "char.update", { character: "l1" }),
        proposal("p3", "style.update", { style: "s1" }),
        proposal("p4", "loc.delete", { location: "l1" }),
      ],
    });
    expect([...proposedItems(L, state, loc)]).toEqual(["l2"]);
    expect([...proposedItems(S, state, sty)]).toEqual(["s1"]);
  });

  it("drafts, diffs and checks the kind's own text fields", () => {
    const item = location("l1", "Roof", { space: "flat", summary: "top" });
    const draft = draftOfKind(L, item);
    expect(Object.keys(draft.text)).toEqual([
      "summary",
      "space",
      "era_time",
      "lighting",
      "props",
      "atmosphere",
      "restrictions",
      "notes",
    ]);
    expect(changesOfKind(L, item, draft)).toEqual({});
    const next = edited(draft, { text: { space: " wide flat ", atmosphere: "calm" } });
    expect(changesOfKind(L, item, next)).toEqual({ space: "wide flat", atmosphere: "calm" });
    const slice = locSliceOf([item, location("l2", "Cafe")]);
    const errors = draftErrorsOf(
      L,
      edited(draft, { name: "CAFE", text: { atmosphere: "x".repeat(4001) } }),
      slice,
      "l1",
    );
    expect(errors).toEqual({
      name: "같은 이름의 장소가 이미 있습니다.",
      atmosphere: "4000자를 넘을 수 없습니다.",
    });
  });

  it("keeps a style's own save apart from a change made elsewhere", () => {
    const before = style("s1", "Noir", { color_palette: "grey" });
    const sent = { color_palette: "teal" };
    const base = baseAfterSaveOf(S, before, sent);
    expect(Reflect.get(base, "color_palette")).toBe("teal");
    const pending = addPendingOf(S, before, null, sent);
    expect(foreignFieldsOf(S, base, before, pending)).toEqual([]);
    expect(pendingShownOf(S, style("s1", "Noir", { color_palette: "teal" }), pending)).toBe(true);
    const theirs = style("s1", "Noir", { color_palette: "grey", lighting_mood: "hard" });
    expect(foreignFieldsOf(S, base, theirs, pending)).toEqual(["lighting_mood"]);
  });

  it("reads another project's items of the kind, and none without the component", () => {
    const answer = {
      components: {
        char: { items: { c1: { id: "c1", name: "Ann" } }, roles: [] },
        loc: { items: { l1: { id: "l1", name: "Roof", summary: "top" } }, roles: [] },
      },
    };
    expect(foreignItems(L, answer)).toEqual([{ id: "l1", name: "Roof", summary: "top" }]);
    expect(foreignItems(S, answer)).toEqual([]);
  });

  it("lists the items for the shared library dialog with their link", () => {
    const slice = locSliceOf([
      location("l2", "Roof", { shared_id: "sh1", shared_rev: 3 }),
      location("l1", "Cafe"),
    ]);
    expect(libraryItems(slice)).toEqual([
      { id: "l1", name: "Cafe", sharedId: null, sharedRev: null },
      { id: "l2", name: "Roof", sharedId: "sh1", sharedRev: 3 },
    ]);
  });
});
