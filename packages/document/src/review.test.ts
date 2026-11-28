/**
 * Tests of the review fixes of the document operations: restoring by a version's record, a text the asset store lost,
 * what one call carries, reading inside a surrogate pair, and hidden characters in addresses and names.
 */
import { describe, expect, it } from "vitest";
import { mount } from "./testing/operations.ts";
import { DOC_LIMITS, DOC_OPERATIONS, type DocReadReport } from "./types.ts";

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

describe("doc.restore by record", () => {
  it("brings back the version a record names even after another change shifted the indexes", async () => {
    const f = await mount();
    const id = await f.make("A.md", "A");
    const toB = await f.run(DOC_OPERATIONS.update, { doc: id, content: "B" });
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "C" });
    // The user looked at the list when "A" was version 1; a change lands before the click.
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "D" });
    const record = f.defined(toB.record).id;
    expect(f.item(id).versions.findIndex((version) => version.record === record)).toBe(2);

    await f.run(DOC_OPERATIONS.restore, { doc: id, record });
    expect(f.textOf(id)).toBe("A");
  });

  it("refuses both `record` and `version`, neither, and an unknown record", async () => {
    const f = await mount();
    const id = await f.make("A.md", "A");
    const result = await f.run(DOC_OPERATIONS.update, { doc: id, content: "B" });
    const record = f.defined(result.record).id;
    const before = f.count();
    for (const params of [
      { doc: id, record, version: 0 },
      { doc: id },
      { doc: id, record: "no-such-record" },
    ]) {
      expect((await refusal(f.run(DOC_OPERATIONS.restore, params))).code).toBe("invalid_params");
    }
    expect(f.count()).toBe(before);
    expect(f.textOf(id)).toBe("B");
  });
});

/** @returns a document whose current blob is lost, and the blob. */
async function lostDocument() {
  const f = await mount();
  const id = await f.make("Plan.md", "old text");
  const blob = f.defined(f.item(id).content);
  f.lost.add(blob);
  return { f, id, blob };
}

describe("changes of one document made at the same time", () => {
  it("apply one after another, so the edits of both are in the text", async () => {
    const f = await mount();
    const id = await f.make("A.md", "alpha beta");
    // Neither call waits for the other; the project layer executes them in the order they were recorded, and each
    // computes its text from the one before.
    await Promise.all([
      f.run(DOC_OPERATIONS.update, {
        doc: id,
        edits: [{ old_text: "alpha", new_text: "ALPHA" }],
      }),
      f.run(DOC_OPERATIONS.update, { doc: id, edits: [{ old_text: "beta", new_text: "BETA" }] }),
      f.run(DOC_OPERATIONS.update, { doc: id, name: "B.md" }),
    ]);
    expect(f.textOf(id)).toBe("ALPHA BETA");
    expect(f.item(id).name).toBe("B.md");
    expect(f.item(id).versions).toHaveLength(3);
  });
});

describe("a text the asset store lost", () => {
  it("is refused by doc.read and by doc.update with edits as unknown_asset", async () => {
    const { f, id } = await lostDocument();
    const before = f.count();
    for (const [operation, params] of [
      [DOC_OPERATIONS.read, { doc: id }],
      [DOC_OPERATIONS.update, { doc: id, edits: [{ old_text: "old", new_text: "new" }] }],
    ] as const) {
      expect(await refusal(f.run(operation, params))).toMatchObject({
        code: "unknown_asset",
        message: "The text of document 'Plan.md' is missing from the asset store.",
      });
    }
    expect(f.count()).toBe(before);
  });

  it("can be repaired by doc.update with the whole content, which keeps the lost blob as a version", async () => {
    const { f, id, blob } = await lostDocument();
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "new text" });
    expect(f.textOf(id)).toBe("new text");
    expect(f.item(id).versions.map((version) => version.content)).toEqual([blob]);
    expect(f.item(id).content).not.toBe(blob);
  });

  it("is refused by doc.restore when the version's text cannot be read", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "one");
    const old = f.defined(f.item(id).content);
    await f.run(DOC_OPERATIONS.update, { doc: id, content: "two" });
    f.lost.add(old);
    const before = f.count();
    expect(await refusal(f.run(DOC_OPERATIONS.restore, { doc: id, version: 0 }))).toMatchObject({
      code: "unknown_asset",
      message: expect.stringContaining("missing from the asset store"),
    });
    expect(f.count()).toBe(before);
  });
});

describe("what one call carries", () => {
  it("counts the old_text of the edits too", async () => {
    const f = await mount();
    const id = await f.make("Plan.md", "x".repeat(DOC_LIMITS.callChars));
    const before = f.count();
    expect(
      await refusal(
        f.run(DOC_OPERATIONS.update, {
          doc: id,
          edits: [{ old_text: "x".repeat(DOC_LIMITS.callChars), new_text: "y" }],
        }),
      ),
    ).toMatchObject({ code: "invalid_params", message: expect.stringContaining("100000") });
    expect(f.count()).toBe(before);
  });
});

describe("doc.read at an offset inside a surrogate pair", () => {
  it("starts one unit later and reports the offset it used", async () => {
    const f = await mount();
    const id = await f.make("Pair.md", "ab😀cd");
    const read = f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: id, offset: 3 }));
    expect(read).toMatchObject({ offset: 4, text: "cd", next_offset: null });
    const whole = f.report<DocReadReport>(await f.run(DOC_OPERATIONS.read, { doc: id, offset: 2 }));
    expect(whole).toMatchObject({ offset: 2, text: "😀cd" });
  });
});

describe("addresses and names with hidden characters", () => {
  it("stores the normalised address and refuses a text-direction override in an address, a title and a name", async () => {
    const f = await mount();
    const made = f.defined(
      (await f.run(DOC_OPERATIONS.addLink, { url: "http:example.com" })).record,
    );
    expect(f.item(made.id).url).toBe("http://example.com/");
    const override = String.fromCodePoint(0x202e);
    const before = f.count();
    for (const [operation, params] of [
      [DOC_OPERATIONS.addLink, { url: `https://example.com/${override}x` }],
      [DOC_OPERATIONS.addLink, { url: "https://example.com/", title: `a${override}b` }],
      [DOC_OPERATIONS.create, { name: `a${override}b.md`, content: "x" }],
    ] as const) {
      expect((await refusal(f.run(operation, params))).code).toBe("invalid_params");
    }
    expect(f.count()).toBe(before);
  });
});
