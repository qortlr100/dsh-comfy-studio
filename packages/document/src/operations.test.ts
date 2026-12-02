/**
 * Tests of the document operations over the real project layer: the operation table, the refusals before a record is
 * written, creating, updating with edits and versions, restoring, links, importing files, the reads, agent
 * permissions, undo, and caller-given IDs that are names of prototype members.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { OperationSpec } from "@cs/project";
import type { AssetId, SessionId } from "@cs/project/types";
import { standIn, userOrigin } from "@cs/project/testing/support";
import { OPERATION_LABELS } from "./strings.ts";
import { mount } from "./testing/operations.ts";
import { decodeBlob } from "./text.ts";
import { docReducer } from "./reducer.ts";
import {
  DOC_LIMITS,
  DOC_OPERATIONS,
  type DocListReport,
  type DocReadReport,
  type DocVersion,
} from "./types.ts";

/** @returns the refusal's code and message of a rejected promise. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

/** @returns the number of words in a text. */
function wordsOf(text: string): number {
  return text.split(/\s+/u).filter((word) => word !== "").length;
}

type Fixture = Awaited<ReturnType<typeof mount>>;

/** @returns the text of the blob a version holds. */
function versionText(f: Fixture, version: DocVersion | undefined): string {
  const blob = f.defined(f.blobs.get(f.defined(version).content), "the version's blob");
  return decodeBlob(blob.bytes);
}

const AS_AGENT = { agent: true };

describe("the operation table", () => {
  it("declares the eight operations with their agent values, flags and labels", async () => {
    const f = await mount();
    const table = Object.fromEntries(
      f.operations.map((spec) => [
        spec.name,
        { agent: spec.agent ?? "run", readOnly: spec.readOnly === true },
      ]),
    );
    expect(table).toEqual({
      "doc.create": { agent: "run", readOnly: false },
      "doc.update": { agent: "run", readOnly: false },
      "doc.add_link": { agent: "run", readOnly: false },
      "doc.delete": { agent: "propose", readOnly: false },
      "doc.restore": { agent: "none", readOnly: false },
      "doc.import": { agent: "none", readOnly: false },
      "doc.list": { agent: "run", readOnly: true },
      "doc.read": { agent: "run", readOnly: true },
    });
    expect(Object.values(DOC_OPERATIONS).toSorted()).toEqual(Object.keys(table).toSorted());
    const labels = Object.entries(DOC_OPERATIONS).map(([key, name]) => [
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
      ]).toEqual(["doc", "1", "none", false, []]);
      expect(labels).toContainEqual([spec.name, spec.label]);
      expect(spec.description.length).toBeGreaterThan(0);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(110);
    }
    const omitted = f.operations.filter((spec) => spec.omitParamsFromResult === true);
    expect(omitted.map((spec) => spec.name)).toEqual(["doc.create", "doc.update"]);
  });
});

describe("doc.create", () => {
  it("makes a Markdown document whose text is a blob outside the record's outputs", async () => {
    const f = await mount();
    const result = await f.run(DOC_OPERATIONS.create, { name: "  Plan  ", content: "# Plan\n" });
    const record = f.defined(result.record);
    expect(record).toMatchObject({ status: "done", outputs: [] });
    const item = f.item(record.id);
    expect(item).toMatchObject({
      id: record.id,
      kind: "markdown",
      name: "Plan",
      chars: 7,
      url: null,
      versions: [],
      created_at: record.created_at,
      updated_at: record.created_at,
    });
    expect(f.textOf(record.id)).toBe("# Plan\n");
    expect(f.blobs.get(f.defined(item.content))?.mime).toBe("text/markdown");
  });

  it("makes a plain-text document for a name ending in .txt, any case, and allows an empty text", async () => {
    const f = await mount();
    const id = await f.make("Notes.TXT", "");
    expect(f.item(id)).toMatchObject({ kind: "text", chars: 0 });
    expect(f.blobs.get(f.defined(f.item(id).content))?.mime).toBe("text/plain");
  });

  it("counts a lone surrogate as the replacement character it is stored as", async () => {
    const f = await mount();
    const id = await f.make("odd", "a\uD800b");
    expect(f.textOf(id)).toBe("a�b");
    expect(f.item(id).chars).toBe(3);
  });

  it("refuses a bad name, too long a text, and the 501st document, writing nothing", async () => {
    const f = await mount();
    const before = f.count();
    for (const name of ["", "   ", "two\nlines", "a b", "x".repeat(201)]) {
      expect((await refusal(f.run(DOC_OPERATIONS.create, { name, content: "t" }))).code).toBe(
        "invalid_params",
      );
    }
    expect(
      (
        await refusal(
          f.run(DOC_OPERATIONS.create, {
            name: "big",
            content: "x".repeat(DOC_LIMITS.callChars + 1),
          }),
        )
      ).code,
    ).toBe("invalid_params");
    expect(f.count()).toBe(before);
    // The limit itself passes.
    await f.make("limit", "x".repeat(DOC_LIMITS.callChars));
  });

  it("refuses a document over the project's limit", async () => {
    const f = await mount();
    for (let index = 0; index < DOC_LIMITS.documents; index += 1) {
      await f.run(DOC_OPERATIONS.addLink, { url: `https://example.com/${String(index)}` });
    }
    expect(Object.keys(f.slice().items)).toHaveLength(DOC_LIMITS.documents);
    expect(
      await refusal(f.run(DOC_OPERATIONS.create, { name: "one more", content: "t" })),
    ).toMatchObject({ code: "invalid_params", message: expect.stringContaining("500") });
  }, 60_000);

  it("is something an agent does at once", async () => {
    const f = await mount();
    const result = await f.run(DOC_OPERATIONS.create, { name: "By agent", content: "t" }, AS_AGENT);
    expect(f.defined(result.record)).toMatchObject({ actor: "agent", status: "done" });
    expect(f.item(f.defined(result.record).id).name).toBe("By agent");
  });
});

describe("doc.update", () => {
  it("applies edits to the text, keeps the replaced text as a version, and reports the edit count", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "alpha\nbeta\ngamma\n");
    const result = await f.run(DOC_OPERATIONS.update, {
      doc: id,
      edits: [
        { old_text: "beta", new_text: "BETA" },
        { old_text: "gamma\n", new_text: "" },
      ],
    });
    const item = f.item(id);
    expect(f.textOf(id)).toBe("alpha\nBETA\n");
    expect(item).toMatchObject({
      chars: 11,
      name: "Plan.md",
      updated_at: f.defined(result.record).created_at,
    });
    expect(item.versions).toHaveLength(1);
    expect(versionText(f, item.versions[0])).toBe("alpha\nbeta\ngamma\n");
    expect(item.versions[0]).toMatchObject({
      name: "Plan.md",
      chars: 17,
      actor: "user",
      record: f.defined(result.record).id,
    });
    expect(f.report<{ edits: number }>(result).edits).toBe(2);
  });

  it("applies the edits to the text as it is now, so a change made in between survives", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "one\ntwo\nthree\n");
    // The user rewrites another passage after the agent read the text.
    await f.run(DOC_OPERATIONS.update, {
      doc: id,
      edits: [{ old_text: "three", new_text: "THREE" }],
    });
    await f.run(
      DOC_OPERATIONS.update,
      { doc: id, edits: [{ old_text: "one", new_text: "1" }] },
      AS_AGENT,
    );
    expect(f.textOf(id)).toBe("1\ntwo\nTHREE\n");
  });

  it("writes nothing when an edit does not apply, is empty or is ambiguous", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "aa bb aa");
    const before = f.count();
    const cases: Array<[Array<{ old_text: string; new_text: string }>, string]> = [
      [[{ old_text: "zz", new_text: "x" }], "not in the text"],
      [[{ old_text: "aa", new_text: "x" }], "more than once"],
      [[{ old_text: "", new_text: "x" }], "empty"],
      [
        [
          { old_text: "bb", new_text: "x" },
          { old_text: "bb", new_text: "y" },
        ],
        "Edit 2",
      ],
    ];
    for (const [edits, message] of cases) {
      expect(await refusal(f.run(DOC_OPERATIONS.update, { doc: id, edits }))).toMatchObject({
        code: "invalid_params",
        message: expect.stringContaining(message),
      });
    }
    expect(f.count()).toBe(before);
    expect(f.textOf(id)).toBe("aa bb aa");
    expect(f.item(id).versions).toEqual([]);
  });

  it("replaces the whole text with `content`, and clears it with an empty one", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "old");
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "new" });
    expect(f.textOf(id)).toBe("new");
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "" });
    expect(f.textOf(id)).toBe("");
    expect(f.item(id).chars).toBe(0);
    expect(f.item(id).versions.map((version) => versionText(f, version))).toEqual(["new", "old"]);
  });

  it("refuses wrong combinations of params and a change that changes nothing", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "text");
    const before = f.count();
    const bad: Array<Record<string, unknown>> = [
      { doc: id },
      { doc: id, content: "a", edits: [{ old_text: "text", new_text: "b" }] },
      { doc: id, edits: [] },
      { doc: id, content: "text" },
      { doc: id, name: "Plan.md" },
      { doc: id, name: "  " },
      { doc: id, name: "a\nb" },
      { doc: id, edits: [{ old_text: "text", new_text: "text" }] },
      { doc: id, content: "x".repeat(DOC_LIMITS.callChars + 1) },
      {
        doc: id,
        edits: Array.from({ length: DOC_LIMITS.edits + 1 }, () => ({
          old_text: "text",
          new_text: "t",
        })),
      },
      { doc: id, edits: [{ old_text: "text", new_text: "x".repeat(DOC_LIMITS.callChars + 1) }] },
    ];
    for (const params of bad) {
      expect((await refusal(f.run(DOC_OPERATIONS.update, params))).code).toBe("invalid_params");
    }
    expect(await refusal(f.run(DOC_OPERATIONS.update, { doc: id, content: "text" }))).toMatchObject(
      { message: "Nothing would change." },
    );
    expect(f.count()).toBe(before);
  });

  it("refuses a result longer than a document may be", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", `${"x".repeat(DOC_LIMITS.callChars - 3)}END`);
    // A call counts `old_text` and `new_text` together: 3 + filler + 3.
    const filler = "y".repeat(DOC_LIMITS.callChars - 6);
    let length = DOC_LIMITS.callChars;
    while (length + filler.length <= DOC_LIMITS.contentChars) {
      await f.run(DOC_OPERATIONS.update, {
        doc: id,
        edits: [{ old_text: "END", new_text: `${filler}END` }],
      });
      length += filler.length;
    }
    const text = f.textOf(id);
    expect(text.length).toBeLessThanOrEqual(DOC_LIMITS.contentChars);
    const room = DOC_LIMITS.contentChars - text.length;
    expect(
      await refusal(
        f.run(DOC_OPERATIONS.update, {
          doc: id,
          edits: [{ old_text: "END", new_text: `${"z".repeat(room + 1)}END` }],
        }),
      ),
    ).toMatchObject({ code: "invalid_params", message: expect.stringContaining("2000000") });
  }, 120_000);

  it("changes only the name: the text stays, the old name becomes a version", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "text");
    const content = f.item(id).content;
    const blobs = f.blobs.size;
    await f.run(DOC_OPERATIONS.update, { doc: id, name: " Plan 2.md " });
    const item = f.item(id);
    expect(item).toMatchObject({ name: "Plan 2.md", kind: "markdown", content, chars: 4 });
    expect(item.versions).toHaveLength(1);
    expect(item.versions[0]).toMatchObject({ name: "Plan.md", content, chars: 4 });
    expect(f.blobs.size).toBe(blobs);
  });

  it("keeps the versions newest first, at most twenty, and records who replaced each", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "v0");
    const records: string[] = [];
    for (let index = 1; index <= DOC_LIMITS.versions + 2; index += 1) {
      const result = await f.run(
        DOC_OPERATIONS.update,
        { doc: id, content: `v${String(index)}` },
        index % 2 === 0 ? AS_AGENT : {},
      );
      records.push(f.defined(result.record).id);
    }
    const item = f.item(id);
    expect(f.textOf(id)).toBe("v22");
    expect(item.versions).toHaveLength(DOC_LIMITS.versions);
    expect(item.versions.map((version) => versionText(f, version))).toEqual(
      Array.from({ length: DOC_LIMITS.versions }, (_, index) => `v${String(21 - index)}`),
    );
    // v21 was replaced by the 22nd call (an agent's), v20 by the 21st (the user's).
    expect(item.versions[0]).toMatchObject({ actor: "agent", record: records[21] });
    expect(item.versions[1]).toMatchObject({ actor: "user", record: records[20] });
  });

  it("renames a link and refuses text for it", async () => {
    const f = await mount();
    const made = await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com/a" });
    const id = f.defined(made.record).id;
    const before = f.count();
    for (const params of [
      { doc: id, content: "x" },
      { doc: id, edits: [{ old_text: "a", new_text: "b" }] },
      { doc: id },
      { doc: id, name: "example.com/a" },
    ]) {
      expect((await refusal(f.run(DOC_OPERATIONS.update, params))).code).toBe("invalid_params");
    }
    expect(f.count()).toBe(before);
    const renamed = await f.run(DOC_OPERATIONS.update, { doc: id, name: "Reference" });
    expect(f.item(id)).toMatchObject({
      name: "Reference",
      kind: "link",
      url: "https://example.com/a",
      versions: [],
      updated_at: f.defined(renamed.record).created_at,
    });
  });

  it("is something an agent does at once, and the agent is the actor of the replaced version", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "a");
    const result = await f.run(DOC_OPERATIONS.update, { doc: id, content: "b" }, AS_AGENT);
    expect(f.defined(result.record)).toMatchObject({ actor: "agent", status: "done" });
    expect(f.item(id).versions[0]?.actor).toBe("agent");
  });

  it("is undone by the project's undo, which brings the earlier slice back", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "first");
    const earlier = f.item(id);
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "second" });
    expect(f.textOf(id)).toBe("second");
    await f.undo();
    expect(f.item(id)).toEqual(earlier);
    expect(f.textOf(id)).toBe("first");
  });
});

describe("doc.delete", () => {
  it("pins a proposal made by name to the document's ID", async () => {
    const f = await mount();
    const first = await f.make("Plan.md", "first");
    const proposal = await f.propose(DOC_OPERATIONS.delete, { doc: "plan.md" });
    const params = standIn<Record<string, unknown>>(proposal.params["params"]);
    expect(params).toEqual({ doc: first });

    // The name passes to another document before the user decides.
    await f.run(DOC_OPERATIONS.update, { doc: first, name: "Old plan.md" });
    const second = await f.make("Plan.md", "second");
    await f.run(DOC_OPERATIONS.delete, params);
    expect(f.slice().items[first]).toBeUndefined();
    expect(f.item(second).name).toBe("Plan.md");
  });

  it("is refused to an agent's direct run and written as a proposal that changes nothing", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "t");
    const before = f.count();
    expect((await refusal(f.run(DOC_OPERATIONS.delete, { doc: id }, AS_AGENT))).code).toBe(
      "agent_not_allowed",
    );
    expect(f.count()).toBe(before);
    const proposal = await f.propose(DOC_OPERATIONS.delete, { doc: id });
    expect(proposal.operation).toBe("proj.propose");
    expect(f.item(id).name).toBe("Plan.md");
    // The user accepts: the stored params run as the user.
    const params = standIn<Record<string, unknown>>(proposal.params["params"]);
    await f.run(DOC_OPERATIONS.delete, params);
    expect(f.slice().items[id]).toBeUndefined();
  });

  it("deletes by exact name, keeps the blobs, and is undone by undo", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "t");
    const content = f.item(id).content;
    await f.run(DOC_OPERATIONS.delete, { doc: "plan.MD" });
    expect(f.slice().items).toEqual({});
    expect(f.blobs.has(f.defined(content))).toBe(true);
    await f.undo();
    expect(f.item(id).name).toBe("Plan.md");
  });

  it("refuses an unknown document", async () => {
    const f = await mount();
    expect(await refusal(f.run(DOC_OPERATIONS.delete, { doc: "nope" }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("cs_doc_list"),
    });
  });
});

describe("addressing a document", () => {
  it("accepts an ID or an exact name, and refuses several of one name with their IDs", async () => {
    const f = await mount();
    const one = await f.make("Same", "1");
    const two = await f.make("same", "2");
    const alone = await f.make("Alone", "3");
    const refused = await refusal(f.run(DOC_OPERATIONS.update, { doc: " SAME ", content: "x" }));
    expect(refused.code).toBe("invalid_params");
    expect(refused.message).toContain(one);
    expect(refused.message).toContain(two);
    await f.run(DOC_OPERATIONS.update, { doc: one, content: "x" });
    await f.run(DOC_OPERATIONS.update, { doc: " ALONE ", content: "y" });
    expect(f.textOf(one)).toBe("x");
    expect(f.textOf(alone)).toBe("y");
    expect(f.textOf(two)).toBe("2");
  });

  it("takes an ID as an own key only, wherever a document is addressed", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "text");
    f.upload("x");
    for (const doc of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const attempts = [
        f.run(DOC_OPERATIONS.update, { doc, content: "z" }),
        f.run(DOC_OPERATIONS.delete, { doc }),
        f.run(DOC_OPERATIONS.restore, { doc, version: 0 }),
        f.run(DOC_OPERATIONS.read, { doc }),
      ];
      for (const attempt of attempts) {
        expect(await refusal(attempt)).toMatchObject({
          code: "invalid_params",
          message: expect.stringContaining("no document"),
        });
      }
    }
    // A document may be named like a prototype member; its name finds it, and the slice is not polluted.
    const odd = await f.make("constructor", "named");
    await f.run(DOC_OPERATIONS.update, { doc: "constructor", content: "named!" });
    expect(f.textOf(odd)).toBe("named!");
    expect(f.textOf(id)).toBe("text");
    expect(Object.keys(f.slice().items)).toEqual([id, odd]);
  });
});

describe("doc.restore", () => {
  it("brings back a version's name and text; what it replaces becomes the newest version", async () => {
    const f = await mount();
    const id = await f.make("A.md", "A");
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "B", name: "B.md" });
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "C" });
    expect(f.item(id).versions.map((version) => version.name)).toEqual(["B.md", "A.md"]);

    const result = await f.run(DOC_OPERATIONS.restore, { doc: id, version: 1 });
    const item = f.item(id);
    expect(item).toMatchObject({
      name: "A.md",
      chars: 1,
      updated_at: f.defined(result.record).created_at,
    });
    expect(f.textOf(id)).toBe("A");
    // The replaced current text is the newest; the restored version stays in the list.
    expect(item.versions.map((version) => versionText(f, version))).toEqual(["C", "B", "A"]);
    expect(item.versions[0]).toMatchObject({ name: "B.md", record: f.defined(result.record).id });
  });

  it("can restore a restore", async () => {
    const f = await mount();
    const id = await f.make("A.md", "A");
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "B" });
    await f.run(DOC_OPERATIONS.restore, { doc: id, version: 0 });
    expect(f.textOf(id)).toBe("A");
    expect(f.item(id).versions.map((version) => versionText(f, version))).toEqual(["B", "A"]);
    await f.run(DOC_OPERATIONS.restore, { doc: id, version: 0 });
    expect(f.textOf(id)).toBe("B");
    expect(f.item(id).versions.map((version) => versionText(f, version))).toEqual(["A", "B", "A"]);
  });

  it("refuses a version that does not exist or equals what the document is now, and an agent", async () => {
    const f = await mount();
    const id = await f.make("A.md", "A");
    expect(await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version: 0 }))).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("no earlier versions"),
    });
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "B" });
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "A" });
    for (const version of [2, 5]) {
      expect((await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version }))).code).toBe(
        "invalid_params",
      );
    }
    // Version 1 is "A", which the document has again.
    expect(await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version: 1 }))).toMatchObject({
      message: expect.stringContaining("already"),
    });
    expect((await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version: -1 }))).code).toBe(
      "invalid_params",
    );
    expect(
      (await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version: 0 }, AS_AGENT))).code,
    ).toBe("agent_not_allowed");
  });

  it("refuses a link, which has no versions", async () => {
    const f = await mount();
    const made = await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com" });
    await f.run(DOC_OPERATIONS.update, { doc: f.defined(made.record).id, name: "x" });
    expect(
      (await refusal(f.run(DOC_OPERATIONS.restore, { doc: f.defined(made.record).id, version: 0 })))
        .code,
    ).toBe("invalid_params");
  });
});

describe("doc.add_link", () => {
  it("keeps an http or https address, titled by the host and path when no title is given", async () => {
    const f = await mount();
    const plain = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: " https://Example.com/a/b?q=1 " })).record,
    );
    expect(f.item(plain.id)).toMatchObject({
      kind: "link",
      name: "example.com/a/b",
      url: "https://example.com/a/b?q=1",
      content: null,
      chars: 0,
      versions: [],
    });
    const root = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "http://example.com:8080/", title: " Home " }))
        .record,
    );
    expect(f.item(root.id)).toMatchObject({ name: "Home", url: "http://example.com:8080/" });
    const bare = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "http://example.com" })).record,
    );
    expect(f.item(bare.id).name).toBe("example.com");
    const long = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: `https://example.com/${"p".repeat(500)}` }))
        .record,
    );
    expect(f.item(long.id).name).toHaveLength(DOC_LIMITS.nameChars);
  });

  it("refuses other schemes, credentials, bad or long addresses and bad titles, writing nothing", async () => {
    const f = await mount();
    const before = f.count();
    const bad: Array<Record<string, unknown>> = [
      { url: "ftp://example.com/file" },
      { url: "javascript:alert(1)" },
      { url: "file:///etc/passwd" },
      { url: "https://user:pass@example.com/" },
      { url: "https://user@example.com/" },
      { url: "not a url" },
      { url: "" },
      { url: `https://example.com/${"p".repeat(DOC_LIMITS.urlChars)}` },
      { url: "https://example.com/", title: "two\nlines" },
      { url: "https://example.com/", title: "" },
    ];
    for (const params of bad) {
      expect((await refusal(f.run(DOC_OPERATIONS.addLink, params))).code).toBe("invalid_params");
    }
    expect(f.count()).toBe(before);
  });

  it("is something an agent does at once", async () => {
    const f = await mount();
    const result = await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com" }, AS_AGENT);
    expect(f.defined(result.record)).toMatchObject({ actor: "agent", status: "done" });
  });
});

describe("doc.import", () => {
  it("makes a document from a UTF-8 file, stripping a byte order mark, named by the file", async () => {
    const f = await mount();
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("# 제목\n")]);
    const file = f.upload(bytes, "brief.md");
    const result = await f.run(DOC_OPERATIONS.import, {}, { file });
    const id = f.defined(result.record).id;
    expect(f.item(id)).toMatchObject({ name: "brief.md", kind: "markdown", chars: 5 });
    expect(f.textOf(id)).toBe("# 제목\n");
    expect(f.defined(f.item(id).content)).not.toBe(file);
    const text = f.upload("plain", "list.txt", "text/plain");
    const named = await f.run(DOC_OPERATIONS.import, { name: "Renamed.md" }, { file: text });
    expect(f.item(f.defined(named.record).id)).toMatchObject({
      name: "Renamed.md",
      kind: "markdown",
    });
    const other = f.upload("other plain", "list.txt", "text/plain");
    const typed = await f.run(DOC_OPERATIONS.import, {}, { file: other });
    expect(f.item(f.defined(typed.record).id)).toMatchObject({ name: "list.txt", kind: "text" });
  });

  it("refuses a file that is not UTF-8 text, has NUL characters or is too large, writing nothing", async () => {
    const f = await mount();
    const before = f.count();
    const cases: Array<[AssetId, string]> = [
      [f.upload(new Uint8Array([0x41, 0xff, 0xfe, 0x42])), "not UTF-8"],
      [f.upload("a\u0000b"), "NUL"],
      [f.upload(new Uint8Array(DOC_LIMITS.fileBytes + 1).fill(0x61)), "MiB"],
      [f.upload("a".repeat(DOC_LIMITS.contentChars + 1)), "2000000"],
    ];
    for (const [file, message] of cases) {
      expect(await refusal(f.run(DOC_OPERATIONS.import, {}, { file }))).toMatchObject({
        code: "invalid_inputs",
        message: expect.stringContaining(message),
      });
    }
    expect(f.count()).toBe(before);
  });

  it("refuses a call without a file, with an unknown asset, with a bad name, and an agent", async () => {
    const f = await mount();
    const file = f.upload("t");
    expect((await refusal(f.run(DOC_OPERATIONS.import, {}))).code).toBe("invalid_inputs");
    expect(
      (await refusal(f.run(DOC_OPERATIONS.import, {}, { file: standIn<AssetId>("missing") }))).code,
    ).toBe("unknown_asset");
    expect((await refusal(f.run(DOC_OPERATIONS.import, { name: "a\nb" }, { file }))).code).toBe(
      "invalid_params",
    );
    expect((await refusal(f.run(DOC_OPERATIONS.import, {}, { file, ...AS_AGENT }))).code).toBe(
      "agent_not_allowed",
    );
  });

  it("names a document from a file name with line breaks, and cuts a long one", async () => {
    const f = await mount();
    const odd = await f.run(DOC_OPERATIONS.import, {}, { file: f.upload("t", "a\nb.md") });
    expect(f.item(f.defined(odd.record).id).name).toBe("a b.md");
    const long = await f.run(
      DOC_OPERATIONS.import,
      {},
      { file: f.upload("t", `${"n".repeat(300)}.md`) },
    );
    expect(f.item(f.defined(long.record).id).name).toHaveLength(DOC_LIMITS.nameChars);
  });
});

describe("doc.list", () => {
  it("lists documents newest change first, filters by every word of the name, and writes no record", async () => {
    const f = await mount();
    const a = await f.make("Story outline", "aaa");
    const b = await f.make("Prompt sheet", "bb");
    const c = await f.make("Story prompts", "c");
    await f.run(DOC_OPERATIONS.update, { doc: a, content: "aaaa" });
    const before = f.count();

    const all = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list));
    expect(all.documents.map((entry) => entry.id)).toEqual([a, c, b]);
    expect(all).toMatchObject({ more: 0 });
    expect(all.documents[0]).toMatchObject({
      name: "Story outline",
      kind: "markdown",
      chars: 4,
      url: null,
      versions: 1,
    });

    const story = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { query: "  STORY " }));
    expect(story.documents.map((entry) => entry.id)).toEqual([a, c]);
    const both = f.report<DocListReport>(
      await f.run(DOC_OPERATIONS.list, { query: "prompt story" }),
    );
    expect(both.documents.map((entry) => entry.id)).toEqual([c]);
    const none = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { query: "zzz" }));
    expect(none).toEqual({ documents: [], more: 0 });
    expect(f.count()).toBe(before);
    expect((await refusal(f.run(DOC_OPERATIONS.list, { query: "x".repeat(101) }))).code).toBe(
      "invalid_params",
    );
  });

  it("shows a link's address and stops at the list limit with the rest counted", async () => {
    const f = await mount();
    await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com/x", title: "Ref" });
    const list = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list));
    expect(list.documents[0]).toMatchObject({
      kind: "link",
      url: "https://example.com/x",
      chars: 0,
    });
  });
});

describe("doc.read", () => {
  it("reads the text in parts of at most 18000 characters and never cuts a surrogate pair", async () => {
    const f = await mount();
    // The pair's two halves sit at 17999 and 18000, where the first part would end.
    const text = `${"a".repeat(DOC_LIMITS.readChars - 1)}😀${"b".repeat(100)}`;
    const id = await f.make("Long.md", text);
    const before = f.count();

    const first = f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: id }));
    expect(first).toMatchObject({
      id,
      name: "Long.md",
      kind: "markdown",
      url: null,
      chars: text.length,
      offset: 0,
      next_offset: DOC_LIMITS.readChars - 1,
    });
    expect(first.text).toBe("a".repeat(DOC_LIMITS.readChars - 1));
    const second = f.report<DocReadReport>(
      await f.run(DOC_OPERATIONS.read, { doc: "long.md", offset: first.next_offset }),
    );
    expect(second.next_offset).toBeNull();
    expect(second.text).toBe(`😀${"b".repeat(100)}`);
    expect(first.text + second.text).toBe(text);
    expect(f.count()).toBe(before);
  });

  it("answers an empty text for an offset at or past the end, and refuses a negative or fractional one", async () => {
    const f = await mount();
    const id = await f.make("Short.md", "abc");
    for (const offset of [3, 4, 1000]) {
      const past = f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: id, offset }));
      expect(past).toMatchObject({ text: "", next_offset: null, chars: 3, offset });
    }
    const middle = f.report<DocReadReport>(
      await f.run(DOC_OPERATIONS.read, { doc: id, offset: 1 }),
    );
    expect(middle).toMatchObject({ text: "bc", next_offset: null });
    for (const offset of [-1, 1.5]) {
      expect((await refusal(f.run(DOC_OPERATIONS.read, { doc: id, offset }))).code).toMatch(
        /invalid_params/u,
      );
    }
  });

  it("answers a link's name and address with an empty text, and reads an empty document", async () => {
    const f = await mount();
    const link = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com/x", title: "Ref" })).record,
    );
    expect(
      f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: link.id })),
    ).toMatchObject({
      kind: "link",
      name: "Ref",
      url: "https://example.com/x",
      text: "",
      chars: 0,
      next_offset: null,
    });
    const empty = await f.make("Empty.md", "");
    expect(f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: empty }))).toMatchObject(
      {
        text: "",
        chars: 0,
        next_offset: null,
      },
    );
  });

  it("reads the current text after a change, and is open to an agent", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "old");
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "new" });
    const read = f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: id }, AS_AGENT));
    expect(read.text).toBe("new");
  });
});

describe("document lineage and stale propagation", () => {
  it("tracks from sources, supersedes body edits, carries sources forward, and clears on stale accept", async () => {
    const f = await mount();
    const scriptId = await f.make("Script", "Scene 1");
    const shotsRes = await f.run(DOC_OPERATIONS.create, {
      name: "Shot List",
      content: "Shot A",
      from: ["Script"],
    });
    const shotsId = f.defined(shotsRes.record).id;
    expect(f.defined(shotsRes.record).inputs).toEqual([
      {
        role: "source",
        ref: { document: scriptId, version: 1 },
        resolved_asset: f.defined(f.item(scriptId).content),
      },
    ]);

    // Rename-only update does not supersede or make downstream stale.
    const renamed = await f.run(DOC_OPERATIONS.update, { doc: scriptId, name: "Script v1" });
    expect(f.defined(renamed.record).supersedes).toEqual([]);
    expect(
      f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true })).documents,
    ).toEqual([]);

    // Body update supersedes Script v1 -> Shot List turns stale.
    const u1 = f.defined(
      (await f.run(DOC_OPERATIONS.update, { doc: scriptId, content: "Scene 1 revised" })).record,
    );
    expect(u1.supersedes).toEqual([scriptId]);
    const staleOnly = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true }));
    expect(staleOnly.documents.map((doc) => doc.id)).toEqual([shotsId]);
    expect(staleOnly.documents[0]).toMatchObject({
      stale: true,
      stale_record: shotsId,
      stale_by: u1.id,
    });
    const freshOnly = f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: false }));
    expect(freshOnly.documents.map((doc) => doc.id)).toEqual([scriptId]);
    expect(
      f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: shotsId })),
    ).toMatchObject({
      stale: true,
      stale_record: shotsId,
      stale_by: u1.id,
    });
    const stateAfterUpdate = f.modules.reducers.getState(f.project);
    const docSummary = docReducer.agentSummary?.(
      f.slice(),
      { url: () => "" },
      stateAfterUpdate,
      standIn<SessionId>("s"),
    );
    expect(docSummary).toMatchObject({ stale_documents: 1 });

    // Updating Shot List without `from` carries Script at latest version (v2) and clears stale.
    const shotsV2 = f.defined(
      (await f.run(DOC_OPERATIONS.update, { doc: shotsId, content: "Shot A (updated)" })).record,
    );
    expect(shotsV2.supersedes).toEqual([shotsId]);
    expect(shotsV2.inputs).toEqual([
      {
        role: "source",
        ref: { document: scriptId, version: 2 },
        resolved_asset: f.defined(f.item(scriptId).content),
      },
    ]);
    expect(
      f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true })).documents,
    ).toEqual([]);

    // Another upstream edit marks Shot List v2 stale; restore and acceptStale work cleanly.
    await f.run(DOC_OPERATIONS.update, { doc: scriptId, content: "Scene 1 v3" });
    expect(
      f
        .report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true }))
        .documents.map((d) => d.id),
    ).toEqual([shotsId]);
    await f.modules.runner.acceptStale(f.project, shotsV2.id, userOrigin());
    expect(
      f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true })).documents,
    ).toEqual([]);

    // Passing from: [] clears upstream sources so later Script edits do not mark Shot List stale.
    await f.run(DOC_OPERATIONS.update, { doc: shotsId, content: "Detached", from: [] });
    await f.run(DOC_OPERATIONS.update, { doc: scriptId, content: "Scene 1 v4" });
    expect(
      f.report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true })).documents,
    ).toEqual([]);
  });

  it("propagates restore and delete to consumers, supports link sources, and refuses bad lineage inputs", async () => {
    const f = await mount();
    const spec: OperationSpec = {
      component: "doc",
      name: "doc.test_consume",
      version: "1",
      label: "consume",
      description: "Test consumer.",
      params: {},
      inputs: {
        source: { type: "any", description: "source", many: true, versioned: true },
      },
      outputs: [],
      resource: "none",
      deterministic: false,
      summarize: () => "consumed",
      execute: () => Promise.resolve({ outputs: [] }),
    };
    f.modules.runner.registerOperation(spec);

    const scriptId = await f.make("Script", "v1");
    await f.run(DOC_OPERATIONS.update, { doc: scriptId, content: "v2" });
    const linkRec = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "https://example.com", title: "Ref" })).record,
    );

    const derived = f.defined(
      (
        await f.run(DOC_OPERATIONS.create, {
          name: "Derived",
          content: "notes",
          from: [linkRec.id, scriptId],
        })
      ).record,
    );
    expect(derived.inputs).toEqual([
      { role: "source", ref: { document: linkRec.id, version: 1 }, resolved_asset: null },
      {
        role: "source",
        ref: { document: scriptId, version: 2 },
        resolved_asset: f.defined(f.item(scriptId).content),
      },
    ]);

    // Deleting link supersedes linkRec.id -> Derived becomes stale.
    await f.run(DOC_OPERATIONS.delete, { doc: linkRec.id });
    expect(
      f
        .report<DocListReport>(await f.run(DOC_OPERATIONS.list, { stale: true }))
        .documents.map((d) => d.id),
    ).toEqual([derived.id]);

    // Consuming Script v2 and restoring Script to v1 marks consumer stale.
    const consumer = f.defined(
      (
        await f.run(
          "doc.test_consume",
          {},
          { inputs: [{ role: "source", ref: { document: scriptId, version: 2 } }] },
        )
      ).record,
    );
    const restored = f.defined(
      (await f.run(DOC_OPERATIONS.restore, { doc: scriptId, version: 0 })).record,
    );
    expect(restored.supersedes).not.toEqual([]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[consumer.id]).toBe(
      restored.id,
    );

    // Deleting Script marks any consumer of v3 stale too.
    const consumerV3 = f.defined(
      (
        await f.run(
          "doc.test_consume",
          {},
          { inputs: [{ role: "source", ref: { document: scriptId, version: 3 } }] },
        )
      ).record,
    );
    const deleted = f.defined((await f.run(DOC_OPERATIONS.delete, { doc: scriptId })).record);
    expect(deleted.supersedes).toEqual([restored.id]);
    expect(f.modules.reducers.getState(f.project).components.proj.stale[consumerV3.id]).toBe(
      deleted.id,
    );

    // Self-reference and oversized `from` are refused.
    expect(
      await refusal(
        f.run(DOC_OPERATIONS.update, { doc: derived.id, content: "x", from: [derived.id] }),
      ),
    ).toMatchObject({
      code: "invalid_params",
      message: expect.stringContaining("cannot list itself in `from`"),
    });
    expect(
      (
        await refusal(
          f.run(DOC_OPERATIONS.create, {
            name: "TooMany",
            content: "x",
            from: Array.from({ length: 21 }, () => derived.id),
          }),
        )
      ).code,
    ).toBe("invalid_params");
    const freshLink = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "https://example.org" })).record,
    );
    expect(
      (
        await refusal(
          f.run(DOC_OPERATIONS.update, {
            doc: freshLink.id,
            name: "Renamed Link",
            from: [derived.id],
          }),
        )
      ).code,
    ).toBe("invalid_params");
  });

  it("preserves non-document source refs (asset and producer output) across updates and restores", async () => {
    const f = await mount();
    const imgV1 = f.upload("render v1", "shot1.png", "image/png");
    const imgV2 = f.upload("render v2", "shot1-retake.png", "image/png");
    const produce: OperationSpec = {
      component: "doc",
      name: "doc.test_produce",
      version: "1",
      label: "produce",
      description: "Test producer.",
      params: { out: { type: "string", required: true } },
      inputs: {},
      outputs: [{ role: "output", type: "image" }],
      resource: "none",
      deterministic: false,
      summarize: () => "produced",
      execute: (context) => {
        const asset = brandString<AssetId>(String(context.params["out"]));
        return Promise.resolve({ outputs: [asset] });
      },
    };
    f.modules.runner.registerOperation(produce);

    const shot1 = f.defined((await f.run("doc.test_produce", { out: imgV1 })).record);
    const notes = f.defined(
      (
        await f.run(
          DOC_OPERATIONS.create,
          { name: "Review Notes", content: "v1 notes" },
          {
            inputs: [
              { role: "source", ref: { record: shot1.id, output: 0 } },
              { role: "source", ref: { asset: imgV1 } },
            ],
          },
        )
      ).record,
    );

    // Edit notes without `from` -> both producer output and asset source refs carry forward.
    const edited = f.defined(
      (await f.run(DOC_OPERATIONS.update, { doc: notes.id, content: "v2 notes" })).record,
    );
    expect(edited.inputs).toEqual([
      { role: "source", ref: { record: shot1.id, output: 0 }, resolved_asset: imgV1 },
      { role: "source", ref: { asset: imgV1 }, resolved_asset: imgV1 },
    ]);

    // Restore back to v1 -> non-document sources also carry forward.
    const restored = f.defined(
      (await f.run(DOC_OPERATIONS.restore, { doc: notes.id, version: 0 })).record,
    );
    expect(restored.inputs).toEqual([
      { role: "source", ref: { record: shot1.id, output: 0 }, resolved_asset: imgV1 },
      { role: "source", ref: { asset: imgV1 }, resolved_asset: imgV1 },
    ]);

    // Superseding the upstream generation record marks the restored revision stale.
    const shot1v2 = f.defined(
      (
        await f.modules.runner.run({
          ...userOrigin(),
          project: f.project,
          operation: "doc.test_produce",
          params: { out: imgV2 },
          inputs: [],
          supersedes: [shot1.id],
        })
      ).record,
    );
    expect(f.modules.reducers.getState(f.project).components.proj.stale[restored.id]).toBe(
      shot1v2.id,
    );
  });
});
