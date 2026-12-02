import { describe, expect, it } from "vitest";
import { LibraryError, hashBlobBytes } from "./blobs.ts";
import { LibraryStore, cleanLibraryName } from "./store.ts";
import { createMemoryLibrary, memoryBlobStore, memoryLibraryTable } from "./testing/memory.ts";
import { asError } from "./testing/support.ts";

describe("LibraryStore", () => {
  it("validates names per kind and enforces NFC + single line", () => {
    expect(cleanLibraryName("workflow", "  Base Flux  ")).toBe("Base Flux");
    expect(cleanLibraryName("workflow", "x".repeat(100))).toHaveLength(100);
    expect(() => cleanLibraryName("character", "x".repeat(61))).toThrow(LibraryError);
    expect(() => cleanLibraryName("character", "  ")).toThrow(LibraryError);
    expect(() => cleanLibraryName("location", "line1\nline2")).toThrow(LibraryError);
  });

  it("publishes, updates revision on republish, renames, filters, and garbage-collects unreferenced blobs", async () => {
    let clock = 1000;
    let seq = 0;
    const { blobs, store } = createMemoryLibrary({
      now: () => new Date((clock += 1000)),
      newId: () => `lib-${String(++seq).padStart(10, "0")}`,
    });

    const v1Bytes = new TextEncoder().encode("portrait-v1");
    const v2Bytes = new TextEncoder().encode("portrait-v2");
    let useV2 = false;
    let linkedSharedId: string | undefined;

    store.registerProvider({
      kind: "character",
      extract: (project, item, addBlob) => {
        const bytes = useV2 ? v2Bytes : v1Bytes;
        const sha = addBlob(bytes, { mime: "image/png", name: "hero.png", width: 64, height: 64 });
        return {
          sourceItemId: item,
          name: "Heroine",
          summary: `${project} main character`,
          ...(linkedSharedId === undefined ? {} : { sharedId: linkedSharedId }),
          payload: { portrait: sha, appearance: useV2 ? "v2 look" : "v1 look" },
        };
      },
    });

    const created = await store.publish({ kind: "character", project: "ep01", item: "char_1" });
    expect(created.id).toBe("lib-0000000001");
    expect(created.rev).toBe(1);
    expect(created.blob_count).toBe(1);
    const v1Sha = hashBlobBytes(v1Bytes);
    expect(blobs.blobs.has(v1Sha)).toBe(true);

    // Republishing updates the same item to rev 2 and removes the obsolete v1 blob when unreferenced.
    useV2 = true;
    const updated = await store.publish({ kind: "character", project: "ep01", item: "char_1" });
    expect(updated.id).toBe(created.id);
    expect(updated.rev).toBe(2);
    const v2Sha = hashBlobBytes(v2Bytes);
    expect(blobs.blobs.has(v2Sha)).toBe(true);
    expect(blobs.blobs.has(v1Sha)).toBe(false);

    // Publishing as_new creates a distinct shared item with its own ID; shared blobs survive deletion of one item.
    const cloned = await store.publish({
      kind: "character",
      project: "ep01",
      item: "char_1",
      name: "Heroine Alt",
      asNew: true,
    });
    expect(cloned.id).toBe("lib-0000000002");
    expect(cloned.rev).toBe(1);

    // Renaming bumps rev and preserves case-insensitive uniqueness per kind.
    const renamed = await store.rename(cloned.id, "Heroine Mirror");
    expect(renamed.name).toBe("Heroine Mirror");
    expect(renamed.rev).toBe(2);
    const dupErr = asError(
      await store.rename(cloned.id, "heroine").catch((e: unknown) => e),
      LibraryError,
    );
    expect(dupErr.code).toBe("name_taken");

    // Removing cloned keeps v2Sha because `created` still references it; removing `created` collects v2Sha.
    await store.remove(cloned.id);
    expect(blobs.blobs.has(v2Sha)).toBe(true);
    expect(store.list({ kind: "character", query: "heroine" }).map((item) => item.id)).toEqual([
      created.id,
    ]);

    // Linked sharedId from another project updates the referenced shared item when published.
    linkedSharedId = created.id;
    const syncedBack = await store.publish({ kind: "character", project: "ep02", item: "char_9" });
    expect(syncedBack.id).toBe(created.id);
    expect(syncedBack.rev).toBe(3);

    await store.remove(created.id);
    expect(blobs.blobs.has(v2Sha)).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("refuses missing providers, kind mismatches, and preserves invalid stored records' blobs during GC", async () => {
    const table = memoryLibraryTable();
    const blobs = memoryBlobStore();
    const invalidKeys: string[] = [];
    const store = new LibraryStore(table, blobs, {
      onInvalidRecord: (key) => invalidKeys.push(key),
    });
    const sharedBytes = new TextEncoder().encode("shared-blob");
    const sharedSha = await blobs.put(sharedBytes);
    // Inject a legacy/broken record holding `sharedSha` that fails full `recordSchema` validation.
    table.records.set("lib-broken", {
      id: "lib-broken",
      kind: "invalid-kind",
      blobs: { [sharedSha]: {} },
    });

    store.registerProvider({
      kind: "style",
      extract: (_project, item, addBlob) => {
        addBlob(sharedBytes, { mime: "image/png", name: "style.png" });
        return { sourceItemId: item, name: "Film Noir", summary: "High contrast", payload: {} };
      },
    });
    const style = await store.publish({ kind: "style", project: "p1", item: "s1" });
    expect(invalidKeys).toEqual(["lib-broken"]);
    await store.remove(style.id);
    // `sharedSha` must NOT be deleted because `lib-broken` still references it.
    expect(blobs.blobs.has(sharedSha)).toBe(true);

    const missingKind = asError(
      await store.publish({ kind: "workflow", project: "p1", item: "w1" }).catch((e: unknown) => e),
      LibraryError,
    );
    expect(missingKind.code).toBe("unknown_kind");

    expect(() => store.require("lib-missing")).toThrow(LibraryError);
    const s2 = await store.publish({ kind: "style", project: "p1", item: "s2", name: "Noir 2" });
    const kindErr = asError(
      (() => {
        try {
          store.require(s2.id, "location");
          return null;
        } catch (error) {
          return error;
        }
      })(),
      LibraryError,
    );
    expect(kindErr.code).toBe("kind_mismatch");
  });

  it("collects unreferenced staged blobs when publishing fails mid-write", async () => {
    const table = memoryLibraryTable();
    const blobs = memoryBlobStore();
    const store = new LibraryStore(table, blobs);
    const keepBytes = new TextEncoder().encode("keep-blob");
    const extraBytes = new TextEncoder().encode("orphan-candidate");
    const secondBytes = new TextEncoder().encode("second-blob");
    let keepSha = "";
    let extraSha = "";

    store.registerProvider({
      kind: "character",
      extract: (_project, item, addBlob) => {
        if (item === "keep") {
          keepSha = addBlob(keepBytes, { mime: "image/png", name: "keep.png" });
          return { sourceItemId: item, name: "Keeper", summary: "ok", payload: {} };
        }
        addBlob(keepBytes, { mime: "image/png", name: "keep.png" });
        extraSha = addBlob(extraBytes, { mime: "image/png", name: "extra.png" });
        if (item === "fail-blob") {
          addBlob(secondBytes, { mime: "image/png", name: "boom.png" });
        }
        return { sourceItemId: item, name: "Failing", summary: "fail", payload: {} };
      },
    });

    await store.publish({ kind: "character", project: "p1", item: "keep" });
    expect(blobs.blobs.has(keepSha)).toBe(true);

    // 1. Fail on table.put after staged blobs were written.
    const origPut = table.put.bind(table);
    table.put = () => Promise.reject(new Error("disk full on table"));
    await expect(
      store.publish({ kind: "character", project: "p1", item: "fail-table" }),
    ).rejects.toThrow("disk full on table");
    expect(blobs.blobs.has(extraSha)).toBe(false);
    expect(blobs.blobs.has(keepSha)).toBe(true);
    table.put = origPut;

    // 2. Fail on a subsequent blob write after earlier new blobs succeeded.
    let blobCalls = 0;
    const origBlobPut = blobs.put.bind(blobs);
    blobs.put = async (bytes) => {
      blobCalls += 1;
      if (blobCalls === 3) throw new Error("disk full on blob");
      return origBlobPut(bytes);
    };
    await expect(
      store.publish({ kind: "character", project: "p1", item: "fail-blob" }),
    ).rejects.toThrow("disk full on blob");
    expect(blobs.blobs.has(extraSha)).toBe(false);
    expect(blobs.blobs.has(keepSha)).toBe(true);
  });
});
