import type { ProjectAsset, WireState } from "@cs/api/wire";
import type { AssetFolder, AssetItem, AssetReview } from "@cs/asset/types";
import type { AssetId, ProjectId, ProjectRecord, RecordId, RecordStatus } from "@cs/project/types";
import { describe, expect, it } from "vitest";
import type { GalleryFilter, GalleryItem } from "./contract.ts";
import { FOLDER_ALL, FOLDER_ROOT } from "./ids.ts";
import {
  DEFAULT_FILTER,
  allTags,
  applyFilter,
  descendantFolders,
  folderNodes,
  folderOptions,
  foldersOf,
  itemsOf,
  pendingGroups,
  progressLineOf,
  referenceTargetsOf,
  reviewCounts,
  runningRecords,
  toggleSelection,
  workflowChoicesForKind,
  type Folders,
} from "./model.ts";

// Brands are compile-time only; these guards let the fixtures carry them without a cast.
function isAssetId(value: string): value is AssetId {
  return value !== "";
}
function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function isProjectId(value: string): value is ProjectId {
  return value !== "";
}
function assetId(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty id");
  return value;
}
function recordId(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}
function projectId(value: string): ProjectId {
  if (!isProjectId(value)) throw new Error("empty id");
  return value;
}

function folder(id: string, name: string, parent: string | null, position = 0): AssetFolder {
  return { id: recordId(id), name, parent: parent === null ? null : recordId(parent), position };
}

function foldersOfList(...list: AssetFolder[]): Folders {
  const out: Folders = {};
  for (const entry of list) out[entry.id] = entry;
  return out;
}

interface Fixture {
  id: string;
  name?: string;
  mime?: string;
  review?: AssetReview;
  folder?: string | null;
  tags?: string[];
  addedAt?: string;
  record?: string;
  origin?: "import" | "output";
  madeBy?: string | null;
}

function entryOf(fixture: Fixture): AssetItem {
  return {
    id: assetId(fixture.id),
    origin: fixture.origin ?? "import",
    record: recordId(fixture.record ?? "r0"),
    added_at: fixture.addedAt ?? "2026-01-01T00:00:00.000Z",
    review: fixture.review ?? "adopted",
    folder:
      fixture.folder === undefined || fixture.folder === null ? null : recordId(fixture.folder),
    tags: fixture.tags ?? [],
  };
}

function fileOf(fixture: Fixture): ProjectAsset {
  return {
    id: assetId(fixture.id),
    mime: fixture.mime ?? "image/png",
    name: fixture.name ?? fixture.id,
    url: `/api/cs/asset?id=${fixture.id}`,
    made_by: fixture.madeBy ?? null,
  };
}

function record(
  id: string,
  status: RecordStatus,
  createdAt: string,
  extra: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: recordId(id),
    parents: [],
    kind: "operation",
    component: "x",
    operation: "x.make",
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status,
    created_at: createdAt,
    ...extra,
  };
}

interface StateOptions {
  assets?: Fixture[];
  /** Fixtures that are in the library but whose file the state does not list. */
  unlisted?: Fixture[];
  folders?: AssetFolder[];
  records?: ProjectRecord[];
  withAsset?: boolean;
  files?: ProjectAsset[];
}

function stateOf(options: StateOptions = {}): WireState {
  const library = options.assets ?? [];
  const items: Record<AssetId, AssetItem> = {};
  for (const fixture of [...library, ...(options.unlisted ?? [])]) {
    items[assetId(fixture.id)] = entryOf(fixture);
  }
  return {
    project: {
      id: projectId("p"),
      title: "P",
      created_at: "2026-01-01T00:00:00.000Z",
      path: "/p",
    },
    head: recordId("r0"),
    tip: recordId("r0"),
    components: {
      proj: {
        records: options.records ?? [],
        stale: {},
        superseded: {},
        created_by: {},
        proposals: {},
      },
      ...(options.withAsset === false
        ? {}
        : {
            asset: {
              items,
              folders: foldersOfList(...(options.folders ?? [])),
              marks: {},
            },
          }),
    },
    progress: {},
    assets: options.files ?? library.map(fileOf),
  };
}

function itemFor(fixture: Fixture): GalleryItem {
  const [item] = itemsOf(stateOf({ assets: [fixture] }));
  if (item === undefined) throw new Error("no item");
  return item;
}

const filterOf = (patch: Partial<GalleryFilter>): GalleryFilter => ({
  ...DEFAULT_FILTER,
  review: "all",
  ...patch,
});

const ids = (items: readonly { id: string }[]): string[] => items.map((item) => item.id);

describe("itemsOf", () => {
  it("is empty for null state and while the asset slice is absent", () => {
    expect(itemsOf(null)).toEqual([]);
    expect(itemsOf(stateOf({ withAsset: false }))).toEqual([]);
  });

  it("joins the library entry with the file's facts", () => {
    const state = stateOf({
      assets: [
        { id: "a", name: "clip.mp4", mime: "video/mp4", madeBy: "x.make", origin: "output" },
      ],
      files: [
        {
          id: assetId("a"),
          mime: "video/mp4",
          name: "clip.mp4",
          url: "/u/a",
          size_bytes: 10,
          width: 640,
          height: 360,
          duration_sec: 2.5,
          thumb_url: "/t/a",
          made_by: "x.make",
        },
      ],
    });
    expect(itemsOf(state)).toEqual([
      {
        id: "a",
        name: "clip.mp4",
        mime: "video/mp4",
        kind: "video",
        url: "/u/a",
        thumbUrl: "/t/a",
        width: 640,
        height: 360,
        durationSec: 2.5,
        sizeBytes: 10,
        review: "adopted",
        origin: "output",
        folder: null,
        tags: [],
        addedAt: "2026-01-01T00:00:00.000Z",
        record: "r0",
        madeBy: "x.make",
      },
    ]);
  });

  it("turns absent facts into null and skips entries without a file", () => {
    const state = stateOf({ assets: [{ id: "a" }], unlisted: [{ id: "ghost" }] });
    const items = itemsOf(state);
    expect(ids(items)).toEqual(["a"]);
    expect(items[0]).toMatchObject({
      thumbUrl: null,
      width: null,
      height: null,
      durationSec: null,
      sizeBytes: null,
      madeBy: null,
      kind: "image",
    });
    expect(itemFor({ id: "z", mime: "application/zip" }).kind).toBe("file");
  });
});

describe("foldersOf", () => {
  it("reads the slice, or none", () => {
    expect(foldersOf(null)).toEqual({});
    expect(foldersOf(stateOf({ withAsset: false }))).toEqual({});
    expect(Object.keys(foldersOf(stateOf({ folders: [folder("f", "F", null)] })))).toEqual(["f"]);
  });
});

describe("reviewCounts", () => {
  it("counts by state", () => {
    const items = [
      itemFor({ id: "a", review: "adopted" }),
      itemFor({ id: "b", review: "pending" }),
      itemFor({ id: "c", review: "pending" }),
      itemFor({ id: "d", review: "held" }),
    ];
    expect(reviewCounts(items)).toEqual({ adopted: 1, pending: 2, held: 1, all: 4 });
    expect(reviewCounts([])).toEqual({ adopted: 0, pending: 0, held: 0, all: 0 });
  });
});

describe("applyFilter", () => {
  const folders = foldersOfList(
    folder("f1", "A", null),
    folder("f2", "B", "f1"),
    folder("f3", "C", "f2"),
    folder("g", "G", null),
  );
  const state = stateOf({
    folders: [
      folder("f1", "A", null),
      folder("f2", "B", "f1"),
      folder("f3", "C", "f2"),
      folder("g", "G", null),
    ],
    assets: [
      { id: "root", name: "Root.png", review: "adopted" },
      { id: "in1", name: "in1.png", folder: "f1", review: "pending", tags: ["hero"] },
      { id: "in3", name: "in3.mp4", mime: "video/mp4", folder: "f3", tags: ["hero", "night sky"] },
      { id: "ing", name: "ing.wav", mime: "audio/wav", folder: "g", review: "held" },
    ],
  });
  const items = itemsOf(state);
  const run = (patch: Partial<GalleryFilter>): string[] =>
    ids(applyFilter(items, filterOf({ sort: "name", ...patch }), folders));

  it("keeps everything for review all and folder all", () => {
    expect(run({})).toEqual(["in1", "in3", "ing", "root"]);
  });

  it("filters by review", () => {
    expect(run({ review: "pending" })).toEqual(["in1"]);
    expect(run({ review: "held" })).toEqual(["ing"]);
    expect(run({ review: "adopted" })).toEqual(["in3", "root"]);
  });

  it("filters by folder: all, root, a folder with its descendants, an unknown one", () => {
    expect(run({ folder: FOLDER_ALL })).toHaveLength(4);
    expect(run({ folder: FOLDER_ROOT })).toEqual(["root"]);
    expect(run({ folder: "f1" })).toEqual(["in1", "in3"]);
    expect(run({ folder: "f3" })).toEqual(["in3"]);
    expect(run({ folder: "nope" })).toEqual([]);
  });

  it("filters by kind and tag", () => {
    expect(run({ kind: "video" })).toEqual(["in3"]);
    expect(run({ kind: "audio" })).toEqual(["ing"]);
    expect(run({ tag: "hero" })).toEqual(["in1", "in3"]);
    expect(run({ tag: "her" })).toEqual([]);
  });

  it("matches every word of the query in the name or a tag, ignoring case", () => {
    expect(run({ query: "ROOT" })).toEqual(["root"]);
    expect(run({ query: "hero in3" })).toEqual(["in3"]);
    expect(run({ query: "  night   hero " })).toEqual(["in3"]);
    expect(run({ query: "hero nothing" })).toEqual([]);
    expect(run({ query: "   " })).toHaveLength(4);
  });

  it("sorts newest and oldest with the id as the tie-breaker", () => {
    const dated = [
      itemFor({ id: "a", addedAt: "2026-01-02T00:00:00.000Z" }),
      itemFor({ id: "b", addedAt: "2026-01-03T00:00:00.000Z" }),
      itemFor({ id: "c", addedAt: "2026-01-02T00:00:00.000Z" }),
    ];
    const sorted = (sort: GalleryFilter["sort"]): string[] =>
      ids(applyFilter(dated, filterOf({ sort }), {}));
    expect(sorted("newest")).toEqual(["b", "c", "a"]);
    expect(sorted("oldest")).toEqual(["a", "c", "b"]);
  });

  it("sorts by name with numbers by value and Korean order, ties newest first", () => {
    const named = [
      itemFor({ id: "1", name: "img10.png" }),
      itemFor({ id: "2", name: "img2.png" }),
      itemFor({ id: "3", name: "나비.png" }),
      itemFor({ id: "4", name: "가방.png" }),
      itemFor({ id: "5", name: "same.png", addedAt: "2026-01-01T00:00:00.000Z" }),
      itemFor({ id: "6", name: "same.png", addedAt: "2026-02-01T00:00:00.000Z" }),
    ];
    const order = ids(applyFilter(named, filterOf({ sort: "name" }), {}));
    const before = (first: string, second: string): boolean =>
      order.indexOf(first) < order.indexOf(second);
    expect(before("2", "1")).toBe(true); // img2 before img10
    expect(before("4", "3")).toBe(true); // 가방 before 나비
    expect(before("6", "5")).toBe(true); // same name: newest first
  });

  it("returns a new array and leaves the input alone", () => {
    const input = [itemFor({ id: "b" }), itemFor({ id: "a" })];
    const out = applyFilter(input, filterOf({ sort: "name" }), {});
    expect(out).not.toBe(input);
    expect(ids(input)).toEqual(["b", "a"]);
  });
});

describe("descendantFolders", () => {
  it("includes the folder and its subtree", () => {
    const folders = foldersOfList(
      folder("a", "A", null),
      folder("b", "B", "a"),
      folder("c", "C", "b"),
      folder("d", "D", null),
    );
    expect([...descendantFolders(folders, "a")].toSorted()).toEqual(["a", "b", "c"]);
    expect([...descendantFolders(folders, "d")]).toEqual(["d"]);
    expect([...descendantFolders(folders, "unknown")]).toEqual(["unknown"]);
  });

  it("ends on a parent cycle", () => {
    const folders = foldersOfList(folder("a", "A", "b"), folder("b", "B", "a"));
    expect([...descendantFolders(folders, "a")].toSorted()).toEqual(["a", "b"]);
  });
});

describe("folderNodes", () => {
  it("builds the tree with position order and subtree counts", () => {
    const folders = foldersOfList(
      folder("b", "Beta", null, 1),
      folder("a", "Alpha", null, 0),
      folder("a2", "Zed", "a", 1),
      folder("a1", "Yak", "a", 0),
      folder("c", "Same", null, 1),
    );
    const items = [
      itemFor({ id: "1", folder: "a" }),
      itemFor({ id: "2", folder: "a1" }),
      itemFor({ id: "3", folder: "a1" }),
      itemFor({ id: "4", folder: "b" }),
      itemFor({ id: "5" }),
    ];
    expect(folderNodes(folders, items)).toEqual([
      {
        id: "a",
        label: "Alpha",
        count: 3,
        children: [
          { id: "a1", label: "Yak", count: 2 },
          { id: "a2", label: "Zed", count: 0 },
        ],
      },
      { id: "b", label: "Beta", count: 1 },
      { id: "c", label: "Same", count: 0 },
    ]);
  });

  it("is empty without folders", () => {
    expect(folderNodes({}, [])).toEqual([]);
  });

  it("treats a folder with a missing parent as a root", () => {
    const folders = foldersOfList(folder("x", "X", "gone"));
    expect(folderNodes(folders, [])).toEqual([{ id: "x", label: "X", count: 0 }]);
  });

  it("does not loop on a parent cycle", () => {
    const folders = foldersOfList(
      folder("r", "R", null),
      folder("a", "A", "b"),
      folder("b", "B", "a"),
    );
    expect(folderNodes(folders, [])).toEqual([{ id: "r", label: "R", count: 0 }]);
  });
});

describe("folderOptions", () => {
  it("labels with the path, sorted by path", () => {
    const folders = foldersOfList(
      folder("b", "b", null),
      folder("a", "a", null),
      folder("c", "c", "a"),
    );
    expect(folderOptions(folders)).toEqual([
      { value: "a", label: "a" },
      { value: "c", label: "a/c" },
      { value: "b", label: "b" },
    ]);
  });

  it("leaves out a folder on a cycle", () => {
    expect(folderOptions(foldersOfList(folder("a", "A", "b"), folder("b", "B", "a")))).toEqual([]);
  });
});

describe("pendingGroups", () => {
  it("groups pending items by record, newest first, with the record's facts", () => {
    const items = [
      itemFor({ id: "a", review: "pending", record: "r1", addedAt: "2026-01-01T00:00:01.000Z" }),
      itemFor({ id: "b", review: "pending", record: "r1", addedAt: "2026-01-01T00:00:02.000Z" }),
      itemFor({ id: "c", review: "pending", record: "r2", addedAt: "2026-01-01T00:00:03.000Z" }),
      itemFor({ id: "d", review: "adopted", record: "r2" }),
    ];
    const records = [
      record("r1", "done", "2026-01-01T00:00:00.000Z", {
        operation: "blender.render",
        params: { label: "Test shots" },
      }),
      record("r2", "done", "2026-01-02T00:00:00.000Z", { params: { label: "" } }),
    ];
    const groups = pendingGroups(items, records);
    expect(groups.map((group) => group.record)).toEqual(["r2", "r1"]);
    expect(groups[0]).toMatchObject({
      operation: "x.make",
      label: null,
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    expect(groups[1]).toMatchObject({
      operation: "blender.render",
      label: "Test shots",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(ids(groups[1]?.items ?? [])).toEqual(["b", "a"]);
  });

  it("falls back for a record that is not in the state", () => {
    const items = [
      itemFor({ id: "a", review: "pending", record: "gone", addedAt: "2026-03-01T00:00:00.000Z" }),
      itemFor({ id: "b", review: "pending", record: "gone", addedAt: "2026-03-05T00:00:00.000Z" }),
    ];
    expect(pendingGroups(items, [])).toEqual([
      {
        record: "gone",
        operation: null,
        label: null,
        createdAt: "2026-03-05T00:00:00.000Z",
        items: [items[1], items[0]],
      },
    ]);
  });

  it("is empty with nothing pending", () => {
    expect(pendingGroups([itemFor({ id: "a" })], [])).toEqual([]);
  });
});

describe("progressLineOf", () => {
  it("shows nothing for a record that reported nothing or only a single run's queueing", () => {
    expect(progressLineOf(undefined)).toBeNull();
    expect(progressLineOf({ label: null, step: null, part: { index: 1, count: 1 } })).toBeNull();
  });

  it("keeps the label, the step with its fraction, and the run number of a batch of several", () => {
    expect(
      progressLineOf({
        label: "KSampler",
        step: { value: 1, max: 4 },
        part: { index: 2, count: 3 },
      }),
    ).toEqual({
      label: "KSampler",
      step: { value: 1, max: 4, fraction: 0.25 },
      part: { index: 2, count: 3 },
    });
    expect(progressLineOf({ label: null, step: null, part: { index: 1, count: 2 } })).toEqual({
      label: null,
      step: null,
      part: { index: 1, count: 2 },
    });
  });

  it("has no fraction for a step without a size and clamps one that overshoots", () => {
    expect(progressLineOf({ label: null, step: { value: 0, max: 0 }, part: null })?.step).toEqual({
      value: 0,
      max: 0,
      fraction: null,
    });
    expect(progressLineOf({ label: null, step: { value: 9, max: 4 }, part: null })?.step).toEqual({
      value: 9,
      max: 4,
      fraction: 1,
    });
  });
});

describe("runningRecords", () => {
  it("lists unfinished records oldest first", () => {
    const state = stateOf({
      records: [
        record("r3", "running", "2026-01-03T00:00:00.000Z", {
          started_at: "2026-01-03T00:00:05.000Z",
          params: { label: "Batch" },
        }),
        record("r1", "done", "2026-01-01T00:00:00.000Z"),
        record("r2", "pending", "2026-01-02T00:00:00.000Z", { operation: null }),
        record("r4", "failed", "2026-01-04T00:00:00.000Z"),
        record("r5", "cancelled", "2026-01-05T00:00:00.000Z"),
      ],
    });
    expect(runningRecords(state)).toEqual([
      {
        id: "r2",
        operation: null,
        status: "pending",
        label: null,
        createdAt: "2026-01-02T00:00:00.000Z",
        startedAt: null,
      },
      {
        id: "r3",
        operation: "x.make",
        status: "running",
        label: "Batch",
        createdAt: "2026-01-03T00:00:00.000Z",
        startedAt: "2026-01-03T00:00:05.000Z",
      },
    ]);
  });

  it("is empty for null state and empty history", () => {
    expect(runningRecords(null)).toEqual([]);
    expect(runningRecords(stateOf())).toEqual([]);
  });
});

describe("allTags", () => {
  it("lists each tag once, sorted", () => {
    const items = [
      itemFor({ id: "a", tags: ["b", "a"] }),
      itemFor({ id: "b", tags: ["a", "c"] }),
      itemFor({ id: "c" }),
    ];
    expect(allTags(items)).toEqual(["a", "b", "c"]);
    expect(allTags([])).toEqual([]);
  });
});

describe("toggleSelection", () => {
  const ordered = ["a", "b", "c", "d", "e"];

  it("single selects one, and clears when it was the only one", () => {
    expect(toggleSelection([], "a", "single", ordered)).toEqual(["a"]);
    expect(toggleSelection(["a"], "a", "single", ordered)).toEqual([]);
    expect(toggleSelection(["a", "b"], "a", "single", ordered)).toEqual(["a"]);
    expect(toggleSelection(["b"], "a", "single", ordered)).toEqual(["a"]);
  });

  it("toggle adds and removes", () => {
    expect(toggleSelection(["a"], "c", "toggle", ordered)).toEqual(["a", "c"]);
    expect(toggleSelection(["a", "c"], "a", "toggle", ordered)).toEqual(["c"]);
  });

  it("range runs from the last selected, either direction, unioned", () => {
    expect(toggleSelection(["b"], "d", "range", ordered)).toEqual(["b", "c", "d"]);
    expect(toggleSelection(["d"], "b", "range", ordered)).toEqual(["d", "b", "c"]);
    expect(toggleSelection(["a", "d"], "e", "range", ordered)).toEqual(["a", "d", "e"]);
  });

  it("range falls back to adding the id", () => {
    expect(toggleSelection([], "c", "range", ordered)).toEqual(["c"]);
    expect(toggleSelection(["x"], "c", "range", ordered)).toEqual(["x", "c"]);
    expect(toggleSelection(["a"], "zz", "range", ordered)).toEqual(["a", "zz"]);
    expect(toggleSelection(["a", "c"], "c", "range", ordered)).toEqual(["a", "c"]);
  });

  it("does not change its input", () => {
    const selected = ["a"];
    toggleSelection(selected, "b", "toggle", ordered);
    expect(selected).toEqual(["a"]);
  });
});

const isWireState = (value: unknown): value is WireState =>
  typeof value === "object" && value !== null && "components" in value;

describe("workflowChoicesForKind and referenceTargetsOf", () => {
  it("extracts compatible workflows for a media kind and reference targets across components", () => {
    const wire: unknown = {
      ...stateOf(),
      components: {
        ...stateOf().components,
        workflow: {
          items: {
            w1: {
              id: recordId("w1"),
              name: "Portrait",
              fields: [
                { id: "1.image", label: "Face image", type: "image" },
                { id: "2.prompt", label: "Prompt", type: "text" },
              ],
            },
            w2: {
              id: recordId("w2"),
              name: "Audio only",
              fields: [{ id: "1.audio", label: "Voice", type: "audio" }],
            },
          },
        },
        char: {
          items: { c1: { id: recordId("c1"), name: "Mina" } },
          roles: [{ key: "closeup", label: "클로즈업" }],
        },
        loc: {
          items: { l1: { id: recordId("l1"), name: "Alley" } },
          roles: [{ key: "wide", label: "광각" }],
        },
        style: {
          items: {},
          roles: [{ key: "look", label: "색감" }],
        },
      },
    };
    if (!isWireState(wire)) throw new Error("unreachable");
    expect(workflowChoicesForKind(wire, "image")).toEqual([
      { id: "w1", name: "Portrait", fields: [{ id: "1.image", label: "Face image" }] },
    ]);
    expect(workflowChoicesForKind(wire, "file")).toEqual([]);
    expect(referenceTargetsOf(wire)).toEqual({
      character: {
        items: [{ id: "c1", name: "Mina" }],
        roles: [{ key: "closeup", label: "클로즈업" }],
      },
      location: {
        items: [{ id: "l1", name: "Alley" }],
        roles: [{ key: "wide", label: "광각" }],
      },
      style: {
        items: [],
        roles: [{ key: "look", label: "색감" }],
      },
    });
  });
});
