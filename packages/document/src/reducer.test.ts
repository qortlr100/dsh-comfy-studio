/**
 * Tests of the document reducer: each operation's record applied to the slice, malformed and unrelated records, the
 * version limit, the agent summary and the assets the slice mentions.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { AssetId, ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { listReport } from "./read.ts";
import { docReducer, documentReferenceKind, emptySlice } from "./reducer.ts";
import { DOC_LIMITS, DOC_OPERATIONS, type DocSlice, type DocVersion } from "./types.ts";

const rid = (text: string): RecordId => brandString<RecordId>(text);
const aid = (text: string): AssetId => brandString<AssetId>(text);

/** @returns the ISO time `seconds` after a fixed start. */
function at(seconds: number): string {
  return new Date(Date.parse("2026-02-01T00:00:00.000Z") + seconds * 1000).toISOString();
}

/** @returns the record of an operation with a report. */
function record(
  id: string,
  operation: string,
  time: number,
  report: Record<string, unknown> | null,
  status: ProjectRecord["status"] = "done",
): ProjectRecord {
  const base: ProjectRecord = {
    id: rid(id),
    parents: [],
    kind: "operation",
    component: "doc",
    operation,
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "test",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status,
    created_at: at(time),
  };
  return report === null ? base : { ...base, report };
}

/** @returns a made report. */
function made(name: string, content: string, chars = 3): Record<string, unknown> {
  return {
    document: {
      id: "ignored",
      kind: "markdown",
      name,
      content,
      chars,
      url: null,
      versions: [],
      created_at: "ignored",
      updated_at: "ignored",
    },
  };
}

/** @returns a version as a report holds it. */
function version(content: string, name: string, recordId: string, time: number): DocVersion {
  return {
    content: aid(content),
    name,
    chars: 3,
    record: rid(recordId),
    actor: "agent",
    created_at: at(time),
  };
}

/** @returns the slice after the records. */
function run(...records: ProjectRecord[]): DocSlice {
  let slice: DocSlice = emptySlice();
  for (const next of records) slice = docReducer.reduce(slice, next) ?? slice;
  return slice;
}

/** @returns the report of an update or restore that sets the content and replaces a version. */
function changed(content: string, replaced: DocVersion): Record<string, unknown> {
  return { document: "r1", name: "Plan", content, chars: 4, replaced };
}

/** @returns a document with the text `T0`, and the update A (T0 to T1), which was still running when B began. */
function afterA(): DocSlice {
  return run(
    record("r1", DOC_OPERATIONS.create, 1, made("Plan", "T0")),
    record("rA", DOC_OPERATIONS.update, 2, changed("T1", version("T0", "Plan", "rA", 2))),
  );
}

/** @returns the agent summary of a slice. */
function summary(slice: DocSlice) {
  return docReducer.agentSummary?.(
    slice,
    { url: () => "" },
    standIn<ProjectState>({}),
    brandString<SessionId>("s"),
  );
}

describe("making documents", () => {
  it("takes the ID and the times from the record, not from the report", () => {
    const slice = run(record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")));
    expect(slice.items["r1"]).toEqual({
      id: "r1",
      kind: "markdown",
      name: "Plan",
      content: "b1",
      chars: 3,
      url: null,
      versions: [],
      created_at: at(1),
      updated_at: at(1),
    });
  });

  it("makes a link", () => {
    const report = {
      document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
    };
    expect(run(record("r1", DOC_OPERATIONS.addLink, 1, report)).items["r1"]).toMatchObject({
      kind: "link",
      content: null,
      url: "https://a.b",
    });
  });

  it("skips a record whose report does not parse or whose kind and fields disagree", () => {
    const bad: Array<Record<string, unknown> | null> = [
      null,
      {},
      { document: { kind: "markdown", name: "x", content: null, chars: 0, url: null } },
      { document: { kind: "link", name: "x", content: "b", chars: 0, url: "https://a.b" } },
      { document: { kind: "link", name: "x", content: null, chars: 0, url: null } },
      { document: { kind: "text", name: "x", content: "b", chars: -1, url: null } },
      { document: { kind: "pdf", name: "x", content: "b", chars: 1, url: null } },
    ];
    for (const report of bad) {
      expect(run(record("r1", DOC_OPERATIONS.create, 1, report)).items).toEqual({});
    }
  });
});

describe("changing documents", () => {
  it("sets the name and text and puts the replaced one in front of the versions", () => {
    const slice = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")),
      record("r2", DOC_OPERATIONS.update, 2, changed("b2", version("b1", "Plan", "r2", 2))),
      record("r3", DOC_OPERATIONS.update, 3, changed("b3", version("b2", "Plan", "r3", 3))),
    );
    const item = slice.items["r1"];
    expect(item).toMatchObject({ content: "b3", chars: 4, updated_at: at(3) });
    expect(item?.versions.map((entry) => entry.content)).toEqual(["b2", "b1"]);
    // The version is the item as the slice had it (r2 set 4 characters); the report only stamps who and when.
    expect(item?.versions[0]).toEqual({ ...version("b2", "Plan", "r3", 3), chars: 4 });
  });

  describe("when changes of one document overlap", () => {
    it("keeps the text of A in the versions when B was computed against the text before A", () => {
      const slice = docReducer.reduce(
        afterA(),
        record("rB", DOC_OPERATIONS.update, 3, {
          ...changed("TB", version("T0", "Plan", "rB", 3)),
          chars: 9,
        }),
      );
      const item = slice?.items["r1"];
      expect(item).toMatchObject({ content: "TB", chars: 9, name: "Plan", updated_at: at(3) });
      expect(item?.versions.map((entry) => entry.content)).toEqual(["T1", "T0"]);
      expect(item?.versions[0]).toMatchObject({ chars: 4, record: "rB", created_at: at(3) });
    });

    it("keeps the text of A when B only renames and was computed against the text before A", () => {
      const slice = docReducer.reduce(afterA(), {
        ...record("rB", DOC_OPERATIONS.update, 3, {
          document: "r1",
          name: "Renamed",
          content: "T0",
          chars: 3,
          replaced: version("T0", "Plan", "rB", 3),
        }),
      });
      const item = slice?.items["r1"];
      expect(item).toMatchObject({ content: "T1", chars: 4, name: "Renamed" });
      expect(item?.versions.map((entry) => [entry.content, entry.name])).toEqual([
        ["T1", "Plan"],
        ["T0", "Plan"],
      ]);
    });

    it("does the same for a restore computed before A landed", () => {
      // The restore saw T0 as current and brings back the name and text of an older version "V".
      const slice = docReducer.reduce(
        run(
          record("r1", DOC_OPERATIONS.create, 1, made("Plan", "V")),
          record("rA", DOC_OPERATIONS.update, 2, changed("T0", version("V", "Plan", "rA", 2))),
          record("rB", DOC_OPERATIONS.update, 3, changed("T1", version("T0", "Plan", "rB", 3))),
        ),
        record("rR", DOC_OPERATIONS.restore, 4, {
          document: "r1",
          name: "Plan",
          content: "V",
          chars: 3,
          replaced: version("T0", "Plan", "rR", 4),
        }),
      );
      const item = slice?.items["r1"];
      expect(item).toMatchObject({ content: "V" });
      expect(item?.versions.map((entry) => entry.content)).toEqual(["T1", "T0", "V"]);
    });

    it("does the same for a restore of a name only racing an update", () => {
      const slice = docReducer.reduce(afterA(), {
        ...record("rR", DOC_OPERATIONS.restore, 3, {
          document: "r1",
          name: "Old name",
          content: "T0",
          chars: 3,
          replaced: version("T0", "Plan", "rR", 3),
        }),
      });
      const item = slice?.items["r1"];
      expect(item).toMatchObject({ content: "T1", name: "Old name" });
      expect(item?.versions.map((entry) => entry.content)).toEqual(["T1", "T0"]);
    });

    it("leaves the slice as it is when the change leaves the name and text unchanged", () => {
      const before = afterA();
      const after = docReducer.reduce(
        before,
        record("rB", DOC_OPERATIONS.update, 3, changed("T1", version("T0", "Plan", "rB", 3))),
      );
      expect(after).toBe(before);
    });
  });

  it("lists and summarises more documents than a project may have", () => {
    const records = Array.from({ length: DOC_LIMITS.documents + 1 }, (_, index) =>
      record(`r${String(index)}`, DOC_OPERATIONS.create, index, made(`D${String(index)}`, "b")),
    );
    const slice = run(...records);
    expect(Object.keys(slice.items)).toHaveLength(DOC_LIMITS.documents + 1);
    const list = listReport(slice);
    expect(list.documents).toHaveLength(DOC_LIMITS.listItems);
    expect(list.more).toBe(DOC_LIMITS.documents + 1 - DOC_LIMITS.listItems);
    expect(summary(slice)).toMatchObject({
      documents_more: DOC_LIMITS.documents + 1 - DOC_LIMITS.summaryItems,
    });
  });

  it("keeps the newest twenty versions", () => {
    const records = [record("r1", DOC_OPERATIONS.create, 0, made("Plan", "b0"))];
    for (let index = 1; index <= DOC_LIMITS.versions + 5; index += 1) {
      records.push(
        record(
          `u${String(index)}`,
          DOC_OPERATIONS.update,
          index,
          changed(
            `b${String(index)}`,
            version(`b${String(index - 1)}`, "Plan", `u${String(index)}`, index),
          ),
        ),
      );
    }
    const versions = run(...records).items["r1"]?.versions ?? [];
    expect(versions).toHaveLength(DOC_LIMITS.versions);
    expect(versions[0]?.content).toBe(`b${String(DOC_LIMITS.versions + 4)}`);
    expect(versions.at(-1)?.content).toBe("b5");
  });

  it("applies a restore like an update and renames a link", () => {
    const restored = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")),
      record("r2", DOC_OPERATIONS.restore, 2, changed("b0", version("b1", "Plan", "r2", 2))),
    ).items["r1"];
    expect(restored).toMatchObject({ content: "b0" });
    expect(restored?.versions).toHaveLength(1);

    const link = {
      document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
    };
    const renamed = run(
      record("l1", DOC_OPERATIONS.addLink, 1, link),
      record("l2", DOC_OPERATIONS.update, 2, { document: "l1", name: "New" }),
    ).items["l1"];
    expect(renamed).toMatchObject({ name: "New", updated_at: at(2), versions: [] });
  });

  it("skips changes of an unknown document, of a link with a text, and of a prototype member's ID", () => {
    const link = {
      document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
    };
    const base = [
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")),
      record("l1", DOC_OPERATIONS.addLink, 2, link),
    ];
    const before = run(...base);
    const attempts = [
      record("x1", DOC_OPERATIONS.update, 3, {
        document: "missing",
        name: "n",
        content: "b",
        chars: 1,
        replaced: version("b1", "Plan", "x1", 3),
      }),
      record("x2", DOC_OPERATIONS.update, 3, {
        document: "constructor",
        name: "n",
        content: "b",
        chars: 1,
        replaced: version("b1", "Plan", "x2", 3),
      }),
      record("x3", DOC_OPERATIONS.update, 3, {
        document: "l1",
        name: "n",
        content: "b",
        chars: 1,
        replaced: version("b1", "Plan", "x3", 3),
      }),
      record("x4", DOC_OPERATIONS.update, 3, { document: "r1" }),
      record("x5", DOC_OPERATIONS.update, 3, { document: "__proto__", name: "n" }),
      record("x6", DOC_OPERATIONS.delete, 3, { document: "constructor", name: "n" }),
      record("x7", DOC_OPERATIONS.restore, 3, { document: "r1", name: "n" }),
    ];
    expect(run(...base, ...attempts)).toEqual(before);
  });
});

describe("deleting documents", () => {
  it("removes the document and ignores an unknown one", () => {
    const slice = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")),
      record("r2", DOC_OPERATIONS.create, 2, made("Notes", "b2")),
      record("d1", DOC_OPERATIONS.delete, 3, { document: "r1", name: "Plan" }),
      record("d2", DOC_OPERATIONS.delete, 4, { document: "nope", name: "?" }),
    );
    expect(Object.keys(slice.items)).toEqual(["r2"]);
  });
});

describe("records the reducer does not interpret", () => {
  it("ignores records that are not done, of other operations and of other components", () => {
    const records = [
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1"), "pending"),
      record("r2", DOC_OPERATIONS.create, 2, made("Plan", "b1"), "failed"),
      record("r3", DOC_OPERATIONS.list, 3, { documents: [], more: 0 }),
      record("r4", "other.create", 4, made("Plan", "b1")),
    ];
    expect(run(...records)).toEqual(emptySlice());
  });
});

describe("the agent summary and the mentioned assets", () => {
  it("is empty without documents", () => {
    expect(summary(emptySlice())).toEqual({});
  });

  it("lists up to thirty documents, the newest first, with the length or the address", () => {
    const link = {
      document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
    };
    const records = [
      record("l0", DOC_OPERATIONS.addLink, 100, link),
      ...Array.from({ length: DOC_LIMITS.summaryItems }, (_, index) =>
        record(
          `r${String(index)}`,
          DOC_OPERATIONS.create,
          index,
          made(`Doc ${String(index)}`, `b${String(index)}`, index),
        ),
      ),
    ];
    const result = summary(run(...records));
    const documents = result?.["documents"];
    if (!Array.isArray(documents)) throw new Error("no documents");
    expect(documents).toHaveLength(DOC_LIMITS.summaryItems);
    expect(documents[0]).toEqual({
      id: "l0",
      name: "Ref",
      kind: "link",
      url: "https://a.b",
      updated_at: at(100),
    });
    expect(documents[1]).toEqual({
      id: `r${String(DOC_LIMITS.summaryItems - 1)}`,
      name: `Doc ${String(DOC_LIMITS.summaryItems - 1)}`,
      kind: "markdown",
      chars: DOC_LIMITS.summaryItems - 1,
      updated_at: at(DOC_LIMITS.summaryItems - 1),
    });
    expect(result?.["documents_more"]).toBe(1);
  });

  it("mentions the text of every document and of every kept version, once", () => {
    const slice = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Plan", "b1")),
      record("r2", DOC_OPERATIONS.create, 2, made("Same", "b1")),
      record("r3", DOC_OPERATIONS.update, 3, {
        document: "r1",
        name: "Plan",
        content: "b2",
        chars: 3,
        replaced: version("b1", "Plan", "r3", 3),
      }),
      record("l1", DOC_OPERATIONS.addLink, 4, {
        document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
      }),
    );
    expect(docReducer.mentions?.(slice)?.toSorted()).toEqual(["b1", "b2"]);
    expect(docReducer.mentions?.(emptySlice())).toEqual([]);
  });
});

describe("documentReferenceKind and stale summary", () => {
  it("tracks body versions while ignoring rename-only edits and keeping deleted creators", () => {
    const link = {
      document: { kind: "link", name: "Ref", content: null, chars: 0, url: "https://a.b" },
    };
    const beforeDelete = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Script", "b1")),
      record("l1", DOC_OPERATIONS.addLink, 2, link),
      record("n1", DOC_OPERATIONS.update, 3, { document: "r1", name: "Script 2" }),
      record("u1", DOC_OPERATIONS.update, 4, changed("b2", version("b1", "Script 2", "u1", 4))),
    );
    expect(documentReferenceKind.assetsOf(beforeDelete, "l1", 1)).toEqual([]);

    const slice = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Script", "b1")),
      record("l1", DOC_OPERATIONS.addLink, 2, link),
      record("n1", DOC_OPERATIONS.update, 3, { document: "r1", name: "Script 2" }),
      record("u1", DOC_OPERATIONS.update, 4, changed("b2", version("b1", "Script 2", "u1", 4))),
      record("d1", DOC_OPERATIONS.delete, 5, { document: "l1", name: "Ref" }),
    );
    expect(documentReferenceKind.assetsOf(slice, "r1", 1)).toEqual([aid("b1")]);
    expect(documentReferenceKind.assetsOf(slice, "r1", 2)).toEqual([aid("b2")]);
    expect(documentReferenceKind.assetsOf(slice, "r1", 3)).toBeNull();
    expect(documentReferenceKind.latest(slice, "r1")).toBe(2);
    expect(documentReferenceKind.createdBy(slice, "r1", 1)).toBe(rid("r1"));
    expect(documentReferenceKind.createdBy(slice, "r1", 2)).toBe(rid("u1"));

    expect(documentReferenceKind.assetsOf(slice, "l1", 1)).toBeNull();
    expect(documentReferenceKind.createdBy(slice, "l1", 1)).toBe(rid("l1"));
    expect(documentReferenceKind.latest(slice, "l1")).toBeNull();
  });

  it("reports stale documents in agentSummary only when proj.stale marks their current body", () => {
    const slice = run(
      record("r1", DOC_OPERATIONS.create, 1, made("Script", "b1")),
      record("r2", DOC_OPERATIONS.create, 2, made("Shot List", "s1")),
      record("u1", DOC_OPERATIONS.update, 3, changed("b2", version("b1", "Script", "u1", 3))),
    );
    const staleState = standIn<ProjectState>({
      components: { proj: { stale: { r2: "u1" } } },
    });
    const out = docReducer.agentSummary?.(
      slice,
      { url: () => "" },
      staleState,
      brandString<SessionId>("s"),
    );
    expect(out?.["stale_documents"]).toBe(1);
    const docs = standIn<Array<Record<string, unknown>>>(out?.["documents"]);
    expect(docs.find((entry) => entry["id"] === "r2")).toMatchObject({
      stale: true,
      stale_record: "r2",
      stale_by: "u1",
    });
    expect(docs.find((entry) => entry["id"] === "r1")?.["stale"]).toBeUndefined();
  });
});
