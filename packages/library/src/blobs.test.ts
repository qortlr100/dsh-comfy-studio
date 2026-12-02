import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileBlobStore, LibraryError, hashBlobBytes } from "./blobs.ts";
import { asError } from "./testing/support.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-lib-blobs-"));
  tempDirs.push(dir);
  return dir;
}

describe("FileBlobStore", () => {
  it("writes content-addressed blobs atomically, deduplicates, verifies digest, and removes cleanly", async () => {
    const dir = makeDir();
    const store = new FileBlobStore(join(dir, "blobs"));
    const bytes = new TextEncoder().encode('{"1":{"class_type":"KSampler"}}');
    const sha = await store.put(bytes);
    expect(sha).toBe(hashBlobBytes(bytes));
    expect(store.has(sha)).toBe(true);
    expect(new TextDecoder().decode(store.read(sha))).toBe('{"1":{"class_type":"KSampler"}}');
    // Putting identical bytes does not leave temp files or duplicate files.
    const second = await store.put(bytes);
    expect(second).toBe(sha);
    expect(readdirSync(join(dir, "blobs"))).toEqual([sha]);

    // Corrupted bytes on disk fail digest verification on read, and `put` heals the blob.
    writeFileSync(join(dir, "blobs", sha), Buffer.from("corrupted"));
    const corruptErr = asError(
      (() => {
        try {
          store.read(sha);
          return null;
        } catch (error) {
          return error;
        }
      })(),
      LibraryError,
    );
    expect(corruptErr.code).toBe("missing_blob");

    await store.put(bytes);
    expect(new TextDecoder().decode(store.read(sha))).toBe('{"1":{"class_type":"KSampler"}}');

    await store.remove(sha);
    expect(store.has(sha)).toBe(false);
  });

  it("refuses malformed digests cleanly", () => {
    const store = new FileBlobStore(makeDir());
    expect(store.has("../etc/passwd")).toBe(false);
    expect(store.has("not-a-sha")).toBe(false);
    const err = asError(
      (() => {
        try {
          store.read("../etc/passwd");
          return null;
        } catch (error) {
          return error;
        }
      })(),
      LibraryError,
    );
    expect(err.code).toBe("missing_blob");
  });
});
