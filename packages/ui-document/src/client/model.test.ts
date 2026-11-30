// Tests of the document view's model: the reading of the state and the checks of typed values.

import type { AssetId, RecordId } from "@cs/project/types";
import type { DocEntry } from "./contract.ts";
import type { KnownRecords } from "./model.ts";
import type { DocItem, DocSlice } from "@cs/document/types";
import { DOC_LIMITS } from "@cs/document/types";
import { describe, expect, it } from "vitest";
import {
  absorbLoaded,
  absorbSaved,
  compactDraft,
  docAhead,
  docsOf,
  editDraft,
  isDraftStale,
  filterDocs,
  nameError,
  pendingSaves,
  rebaseDraft,
  safeHttpUrl,
  stateKnows,
  textError,
  titleError,
  urlError,
} from "./model.ts";

function isAssetId(value: string): value is AssetId {
  return value !== "";
}
function isRecordId(value: string): value is RecordId {
  return value !== "";
}
function asset(value: string): AssetId {
  if (!isAssetId(value)) throw new Error("empty id");
  return value;
}
function record(value: string): RecordId {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

function item(id: string, over: Partial<DocItem> = {}): DocItem {
  return {
    id: record(id),
    kind: "markdown",
    name: id,
    content: asset(`blob-${id}`),
    chars: 5,
    url: null,
    versions: [],
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}

function sliceOf(...items: DocItem[]): DocSlice {
  return { items: Object.fromEntries(items.map((each) => [each.id, each])) };
}

describe("docsOf", () => {
  it("is empty before the first read", () => {
    expect(docsOf(undefined)).toEqual([]);
  });

  it("lists the most recently changed first, the id breaking a tie", () => {
    const docs = docsOf(
      sliceOf(
        item("a", { updated_at: "2026-11-02T00:00:00.000Z" }),
        item("b", { updated_at: "2026-11-03T00:00:00.000Z" }),
        item("c", { updated_at: "2026-11-02T00:00:00.000Z" }),
      ),
    );
    expect(docs.map((doc) => doc.id)).toEqual(["b", "c", "a"]);
  });

  it("keeps a link's address only when it is http or https, and maps the versions", () => {
    const docs = docsOf(
      sliceOf(
        item("good", { kind: "link", content: null, url: "https://example.com/x" }),
        item("bad", { kind: "link", content: null, url: "javascript:alert(1)" }),
        item("v", {
          versions: [
            {
              content: asset("old"),
              name: "v",
              chars: 3,
              record: record("r1"),
              actor: "agent",
              created_at: "2026-11-01T00:00:00.000Z",
            },
          ],
        }),
      ),
    );
    expect(docs.find((doc) => doc.id === "good")?.url).toBe("https://example.com/x");
    expect(docs.find((doc) => doc.id === "bad")?.url).toBeNull();
    expect(docs.find((doc) => doc.id === "v")?.versions).toEqual([
      {
        content: "old",
        name: "v",
        chars: 3,
        record: "r1",
        actor: "agent",
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    ]);
  });
});

describe("filterDocs", () => {
  const docs = docsOf(sliceOf(item("Plan notes"), item("Cast list"), item("Plan B")));

  it("keeps everything for an empty query", () => {
    expect(filterDocs(docs, "  ")).toHaveLength(3);
  });

  it("needs every word, ignoring case", () => {
    expect(
      filterDocs(docs, "plan")
        .map((doc) => doc.name)
        .toSorted(),
    ).toEqual(["Plan B", "Plan notes"]);
    expect(filterDocs(docs, "PLAN notes").map((doc) => doc.name)).toEqual(["Plan notes"]);
    expect(filterDocs(docs, "zzz")).toEqual([]);
  });
});

describe("checks", () => {
  it("refuses empty, multi-line and over-long names", () => {
    expect(nameError("  ")).not.toBeNull();
    expect(nameError("a\nb")).not.toBeNull();
    expect(nameError("a".repeat(DOC_LIMITS.nameChars + 1))).not.toBeNull();
    expect(nameError(" ok ")).toBeNull();
  });

  it("lets a title be empty", () => {
    expect(titleError("")).toBeNull();
    expect(titleError("a\nb")).not.toBeNull();
  });

  it("accepts only plain http and https addresses", () => {
    expect(urlError("https://example.com/a?b=1")).toBeNull();
    expect(urlError("")).not.toBeNull();
    expect(urlError("not a url")).not.toBeNull();
    expect(urlError("ftp://example.com")).not.toBeNull();
    expect(urlError("javascript:alert(1)")).not.toBeNull();
    expect(urlError("https://user:pw@example.com")).not.toBeNull();
    expect(urlError(`https://example.com/${"a".repeat(DOC_LIMITS.urlChars)}`)).not.toBeNull();
  });

  it("checks the text against what one call carries", () => {
    expect(textError("a".repeat(DOC_LIMITS.callChars))).toBeNull();
    expect(textError("a".repeat(DOC_LIMITS.callChars + 1))).not.toBeNull();
  });

  it("only links http and https", () => {
    expect(safeHttpUrl("http://a.test/")).toBe("http://a.test/");
    expect(safeHttpUrl("data:text/html,x")).toBeNull();
    expect(safeHttpUrl("nope")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });

  it("drops an empty draft", () => {
    expect(compactDraft({ ...BASE, name: null, text: null })).toBeNull();
    expect(compactDraft({ ...BASE, name: "x", text: null })).toEqual({ ...BASE, name: "x" });
  });
});

const BASE = { name: null, text: null, baseContent: "blob-a", baseUpdatedAt: "t1" } as const;

function entry(over: Partial<DocEntry> = {}): DocEntry {
  return {
    id: "d1",
    kind: "markdown",
    name: "Plan",
    content: "blob-a",
    chars: 3,
    url: null,
    versions: [],
    createdAt: "t0",
    updatedAt: "t1",
    ...over,
  };
}

describe("editDraft", () => {
  it("begins a draft on what the document is now, and keeps that base while typing", () => {
    const first = editDraft(null, entry(), { text: "hi" }, "old");
    expect(first).toEqual({ ...BASE, text: "hi" });
    // The document moved on; the draft still remembers where it began.
    const later = editDraft(
      first,
      entry({ content: "blob-b", updatedAt: "t2" }),
      { text: "hi!" },
      "new",
    );
    expect(later).toEqual({ ...BASE, text: "hi!" });
  });

  it("leaves no draft when a field is typed back to what is saved", () => {
    expect(editDraft(null, entry(), { text: "old" }, "old")).toBeNull();
    expect(editDraft(null, entry(), { name: "Plan" }, null)).toBeNull();
    const both = editDraft(
      editDraft(null, entry(), { text: "x" }, "old"),
      entry(),
      { name: "N" },
      "old",
    );
    expect(editDraft(both, entry(), { text: "old" }, "old")).toEqual({ ...BASE, name: "N" });
  });

  it("keeps a trailing space while typing a name", () => {
    expect(editDraft(null, entry(), { name: "Plan " }, null)?.name).toBe("Plan ");
  });
});

describe("isDraftStale", () => {
  const draft = { ...BASE, text: "x" };

  it("is false while the document is what the draft began from", () => {
    expect(isDraftStale(draft, entry())).toBe(false);
  });

  it("is true when the text blob changed under the draft", () => {
    expect(isDraftStale(draft, entry({ content: "blob-b", updatedAt: "t2" }))).toBe(true);
  });

  it("is true for an outside rename: the time moved, the blob did not", () => {
    expect(
      isDraftStale({ ...BASE, name: "Mine" }, entry({ name: "Theirs", updatedAt: "t2" })),
    ).toBe(true);
  });
});

describe("isDraftStale and docAhead after a save of ours", () => {
  it("is not stale while the state lags behind our save, and is once the state moves on or back", () => {
    // The draft began from our save (t5); the state has not caught up (t1). The view draws the
    // document as the save left it, so the draft is on that document.
    const draft = { name: null, text: "more", baseContent: "blob-saved", baseUpdatedAt: "t5" };
    const ahead = { record: "r5", name: null, content: "blob-saved", updatedAt: "t5" };
    expect(isDraftStale(draft, docAhead(entry(), ahead))).toBe(false);
    // Our save arrives: still not stale.
    expect(isDraftStale(draft, entry({ content: "blob-saved", updatedAt: "t5" }))).toBe(false);
    // Someone else's change after it is.
    expect(isDraftStale(draft, entry({ content: "blob-c", updatedAt: "t6" }))).toBe(true);
    // So is an undo of our save once the state knew it: the older document is back, and the
    // save is no longer put over it.
    expect(isDraftStale(draft, docAhead(entry(), null))).toBe(true);
  });

  it("is stale for another blob at the same time", () => {
    expect(isDraftStale({ ...BASE, text: "x" }, entry({ content: "blob-b" }))).toBe(true);
  });

  it("draws the document as our save left it until the state shows the save", () => {
    const ahead = { record: "r5", name: "Renamed", content: "blob-saved", updatedAt: "t5" };
    expect(docAhead(entry(), ahead)).toMatchObject({
      name: "Renamed",
      content: "blob-saved",
      updatedAt: "t5",
    });
    // A rename keeps the blob.
    expect(
      docAhead(entry(), { record: "r5", name: "Renamed", content: null, updatedAt: "t5" }).content,
    ).toBe("blob-a");
    // The state has the save, or something newer: the state wins.
    const caught = entry({ content: "blob-saved", updatedAt: "t5" });
    expect(docAhead(caught, ahead)).toBe(caught);
    const newer = entry({ name: "Theirs", content: "blob-c", updatedAt: "t6" });
    expect(docAhead(newer, ahead)).toBe(newer);
    expect(docAhead(entry(), null)).toEqual(entry());
  });

  it("moves a draft begun from before our save onto the save", () => {
    const ahead = { record: "r5", name: null, content: "blob-saved", updatedAt: "t5" };
    // The input handler still held the document before the save.
    const late = editDraft(null, entry(), { text: "saved text and more" }, "old text");
    expect(rebaseDraft(late, ahead)).toMatchObject({
      text: "saved text and more",
      baseContent: "blob-saved",
      baseUpdatedAt: "t5",
    });
    // A rename keeps the draft's blob.
    expect(
      rebaseDraft(late, { record: "r5", name: "N", content: null, updatedAt: "t5" }),
    ).toMatchObject({
      baseContent: "blob-a",
      baseUpdatedAt: "t5",
    });
    // A draft from the save, or from something newer, stays as it is.
    const fresh = { name: null, text: "x", baseContent: "blob-c", baseUpdatedAt: "t6" };
    expect(rebaseDraft(fresh, ahead)).toBe(fresh);
    expect(rebaseDraft(null, ahead)).toBeNull();
    expect(rebaseDraft(late, null)).toBe(late);
  });

  it("begins a draft typed right after a save from the saved document", () => {
    const shown = docAhead(entry(), {
      record: "r5",
      name: null,
      content: "blob-saved",
      updatedAt: "t5",
    });
    const draft = editDraft(null, shown, { text: "saved text and more" }, "saved text");
    expect(draft).toMatchObject({ baseContent: "blob-saved", baseUpdatedAt: "t5" });
    // Our own save arriving on the stream is not a change under the draft.
    expect(draft && isDraftStale(draft, entry({ content: "blob-saved", updatedAt: "t5" }))).toBe(
      false,
    );
  });
});

/** A state whose history line is `records`, standing at `head`, ending at `tip`. */
function stateWith(records: string[], head: string, tip: string): KnownRecords {
  return {
    head,
    tip,
    components: { proj: { records: records.map((id) => ({ id, status: "done" })) } },
  };
}

describe("stateKnows and pendingSaves", () => {
  const save = { record: "r5", name: null, content: "blob-saved", updatedAt: "t5" };

  it("knows a record among the state's records, at its position or at the end of its line", () => {
    expect(stateKnows(null, "r5")).toBe(false);
    expect(stateKnows(stateWith(["r1"], "r1", "r1"), "r5")).toBe(false);
    expect(stateKnows(stateWith(["r1", "r5"], "r5", "r5"), "r5")).toBe(true);
    // Undone: the position is before the record, the line still ends at it.
    expect(stateKnows(stateWith(["r1"], "r1", "r5"), "r5")).toBe(true);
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

  it("keeps a save while the state lags and drops it once the state knows its record", () => {
    const saves = { d1: save };
    expect(pendingSaves(saves, stateWith(["r1"], "r1", "r1"))).toBe(saves);
    expect(pendingSaves(saves, stateWith(["r1", "r5"], "r5", "r5"))).toEqual({});
    // After an undo the state shows the older document, and it is drawn as it is: the save is
    // gone, so `docAhead` has nothing to put over it.
    const undone = pendingSaves(saves, stateWith(["r1"], "r1", "r5"));
    expect(undone).toEqual({});
    expect(docAhead(entry(), undone["d1"] ?? null)).toEqual(entry());
  });
});

describe("absorbLoaded", () => {
  it("keeps a draft text that differs from the text read (a reopened document keeps its draft)", () => {
    const draft = { ...BASE, text: "typed" };
    expect(absorbLoaded(draft, "saved")).toEqual(draft);
  });

  it("drops a draft text equal to the text read, keeping a name draft", () => {
    expect(absorbLoaded({ ...BASE, text: "same" }, "same")).toBeNull();
    expect(absorbLoaded({ ...BASE, name: "N", text: "same" }, "same")).toEqual({
      ...BASE,
      name: "N",
    });
    expect(absorbLoaded(null, "x")).toBeNull();
  });
});

describe("absorbSaved", () => {
  const saved = { record: "r9", content: "blob-new", updatedAt: "t9" };

  it("clears what was sent and nothing else is left", () => {
    expect(
      absorbSaved({ ...BASE, name: " N ", text: "sent" }, { name: "N", text: "sent" }, saved),
    ).toBeNull();
  });

  it("keeps text typed during the save, rebased on the saved result (no notice, nothing lost)", () => {
    const after = absorbSaved({ ...BASE, text: "sent and more" }, { text: "sent" }, saved);
    expect(after).toEqual({
      ...BASE,
      text: "sent and more",
      baseContent: "blob-new",
      baseUpdatedAt: "t9",
    });
    // The document as the stream then shows it is the base of the draft: not stale.
    expect(after && isDraftStale(after, entry({ content: "blob-new", updatedAt: "t9" }))).toBe(
      false,
    );
  });

  it("keeps the old blob as the base after a rename, which makes no new blob", () => {
    const after = absorbSaved(
      { ...BASE, name: "N", text: "typed" },
      { name: "N" },
      { record: "r9", content: null, updatedAt: "t9" },
    );
    expect(after).toEqual({ ...BASE, text: "typed", baseUpdatedAt: "t9" });
  });
});
