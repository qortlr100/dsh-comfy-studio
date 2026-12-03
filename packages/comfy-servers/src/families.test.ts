import { describe, expect, it } from "vitest";
import { ServerError } from "./errors.ts";
import { FAMILY_FILE_CHARS, listedFamilies, ModelFamilyStore } from "./families.ts";
import type { FamiliesRecord } from "./schemas.ts";
import { memoryTable } from "./testing/memory.ts";
import { asError } from "./testing/support.ts";
import { FAMILY_LIMITS } from "./types.ts";

const DESK = "desk000001";
const OTHER = "other00001";

function setup(servers: string[] = [DESK, OTHER]) {
  const table = memoryTable<FamiliesRecord>();
  const known = new Set(servers);
  const invalid: string[] = [];
  const writeErrors: string[] = [];
  const store = new ModelFamilyStore(table, {
    requireServer: (id) => {
      if (!known.has(id)) throw new ServerError("unknown_server", "There is no such server.");
    },
    onInvalidRecord: (key) => invalid.push(key),
    onWriteError: (message) => writeErrors.push(message),
  });
  return { table, known, store, invalid, writeErrors };
}

async function refusal(promise: Promise<unknown>): Promise<ServerError> {
  return asError(
    await promise.then(
      () => undefined,
      (error: unknown) => error,
    ),
    ServerError,
  );
}

describe("the declared model families", () => {
  it("declares, replaces and clears one file's family, per server and folder", async () => {
    const { store, table } = setup();
    expect(store.declared(DESK, "loras", "a.safetensors")).toBeNull();
    await store.declare(DESK, "loras", "a.safetensors", "sdxl");
    await store.declare(DESK, "checkpoints", "a.safetensors", "flux1");
    expect(store.declared(DESK, "loras", "a.safetensors")).toBe("sdxl");
    expect(store.declared(DESK, "checkpoints", "a.safetensors")).toBe("flux1");
    expect(store.declared(OTHER, "loras", "a.safetensors")).toBeNull();
    await store.declare(DESK, "loras", "a.safetensors", "sd15");
    expect(store.declared(DESK, "loras", "a.safetensors")).toBe("sd15");
    expect([...store.declarations(DESK, "loras")]).toEqual([["a.safetensors", "sd15"]]);
    expect(table.records.get(DESK)).toEqual({
      declared: [
        { folder: "checkpoints", file: "a.safetensors", family: "flux1" },
        { folder: "loras", file: "a.safetensors", family: "sd15" },
      ],
    });
    await store.declare(DESK, "loras", "a.safetensors", null);
    expect(store.declared(DESK, "loras", "a.safetensors")).toBeNull();
    // Clearing what is not declared is no error; the last clear removes the record.
    await store.declare(DESK, "loras", "never.safetensors", null);
    await store.declare(DESK, "checkpoints", "a.safetensors", null);
    expect(table.records.has(DESK)).toBe(false);
  });

  it("refuses a bad folder, family or file name, and an unknown server", async () => {
    const { store, table } = setup();
    const codeOf = async (folder: string, file: string, family: string | null, id = DESK) =>
      (await refusal(store.declare(id, folder, file, family))).code;
    expect(await codeOf("vae", "a.safetensors", "sdxl")).toBe("invalid_request");
    expect(await codeOf("../loras", "a.safetensors", "sdxl")).toBe("invalid_request");
    expect(await codeOf("loras", "a.safetensors", "pony")).toBe("invalid_request");
    expect(await codeOf("loras", "a.safetensors", "")).toBe("invalid_request");
    expect(await codeOf("loras", "", "sdxl")).toBe("invalid_request");
    expect(await codeOf("loras", "a\nb", "sdxl")).toBe("invalid_request");
    expect(await codeOf("loras", "a\u0000b", "sdxl")).toBe("invalid_request");
    expect(await codeOf("loras", "a b", "sdxl")).toBe("invalid_request");
    expect(await codeOf("loras", "가".repeat(FAMILY_FILE_CHARS + 1), "sdxl")).toBe(
      "invalid_request",
    );
    expect(await codeOf("loras", "a.safetensors", "sdxl", "nosuchserv")).toBe("unknown_server");
    expect(table.records.size).toBe(0);
    // The longest name, counted in characters (code points), is taken.
    await store.declare(DESK, "loras", "😀".repeat(FAMILY_FILE_CHARS), "sdxl");
    expect(store.declared(DESK, "loras", "😀".repeat(FAMILY_FILE_CHARS))).toBe("sdxl");
  });

  it("holds at most the limit per server, and a replace or clear still works at the limit", async () => {
    const { store, table } = setup();
    table.records.set(DESK, {
      declared: Array.from({ length: FAMILY_LIMITS.perServer }, (_, index) => ({
        folder: "loras",
        file: `f${String(index)}.safetensors`,
        family: "sdxl",
      })),
    });
    const refused = await refusal(store.declare(DESK, "loras", "new.safetensors", "sdxl"));
    expect(refused.code).toBe("too_many_families");
    await store.declare(DESK, "loras", "f0.safetensors", "flux1");
    expect(store.declared(DESK, "loras", "f0.safetensors")).toBe("flux1");
    await store.declare(DESK, "loras", "f1.safetensors", null);
    await store.declare(DESK, "loras", "new.safetensors", "sdxl");
    expect(store.declarations(DESK, "loras").size).toBe(FAMILY_LIMITS.perServer);
    // Another server has its own limit.
    await store.declare(OTHER, "loras", "new.safetensors", "sdxl");
  });

  it("keeps every declaration when two are written at once", async () => {
    const { store } = setup();
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.declare(DESK, "loras", `f${String(index)}.safetensors`, "sdxl"),
      ),
    );
    expect(store.declarations(DESK, "loras").size).toBe(20);
  });

  it("reads a record that does not parse as empty, reports it once, and overwrites it", async () => {
    const { store, table, invalid } = setup();
    table.records.set(DESK, { declared: "broken" });
    expect(store.declared(DESK, "loras", "a.safetensors")).toBeNull();
    expect(store.declarations(DESK, "loras").size).toBe(0);
    expect(invalid).toEqual([DESK]);
    await store.declare(DESK, "loras", "a.safetensors", "sdxl");
    expect(table.records.get(DESK)).toEqual({
      declared: [{ folder: "loras", file: "a.safetensors", family: "sdxl" }],
    });
  });

  it("skips a declaration whose family or folder is no longer known, and drops it on write", async () => {
    const { store, table } = setup();
    table.records.set(DESK, {
      declared: [
        { folder: "loras", file: "gone.safetensors", family: "retired-family" },
        { folder: "vae", file: "v.safetensors", family: "sdxl" },
        { folder: "loras", file: "kept.safetensors", family: "sdxl" },
      ],
    });
    expect(store.declared(DESK, "loras", "gone.safetensors")).toBeNull();
    expect([...store.declarations(DESK, "loras")]).toEqual([["kept.safetensors", "sdxl"]]);
    await store.declare(DESK, "loras", "new.safetensors", "sd15");
    expect(table.records.get(DESK)).toEqual({
      declared: [
        { folder: "loras", file: "kept.safetensors", family: "sdxl" },
        { folder: "loras", file: "new.safetensors", family: "sd15" },
      ],
    });
  });

  it("answers storage_failed when the table fails, and reports the failure", async () => {
    const { store, table, writeErrors } = setup();
    table.failPuts(1);
    expect((await refusal(store.declare(DESK, "loras", "a.safetensors", "sdxl"))).code).toBe(
      "storage_failed",
    );
    expect(writeErrors).toEqual(["Error: memory table: write failed"]);
    // The queue goes on after a failure.
    await store.declare(DESK, "loras", "a.safetensors", "sdxl");
    expect(store.declared(DESK, "loras", "a.safetensors")).toBe("sdxl");
  });

  it("forgets a deleted server's declarations, and prunes the records of servers that are gone", async () => {
    const { store, table, known, writeErrors } = setup();
    await store.declare(DESK, "loras", "a.safetensors", "sdxl");
    await store.declare(OTHER, "loras", "a.safetensors", "sdxl");
    await store.forget(DESK);
    expect(table.records.has(DESK)).toBe(false);
    // A failed removal is reported, never thrown; the next start prunes the record.
    table.failDeletes(1);
    await store.forget(OTHER);
    expect(writeErrors).toEqual(["Error: memory table: delete failed"]);
    expect(table.records.has(OTHER)).toBe(true);
    known.delete(OTHER);
    await store.prune((id) => known.has(id));
    expect(table.records.size).toBe(0);
  });
});

describe("listedFamilies", () => {
  it("tells each file by its declaration, else its name, and always says what the name tells", () => {
    expect(
      listedFamilies(
        ["juggernaut_sdxl.safetensors", "flux1-dev.safetensors", "plain.safetensors"],
        new Map([["flux1-dev.safetensors", "chroma"]]),
      ),
    ).toEqual([
      {
        file: "juggernaut_sdxl.safetensors",
        family: "sdxl",
        evidence: "filename",
        detected: "sdxl",
      },
      {
        file: "flux1-dev.safetensors",
        family: "chroma",
        evidence: "declared",
        detected: "flux1",
      },
      { file: "plain.safetensors", family: null, evidence: "unknown", detected: null },
    ]);
  });

  it("says conflict for a name two families claim, with nothing detected", () => {
    const [item] = listedFamilies(["sdxl-flux1-merge.safetensors"], new Map());
    expect(item).toEqual({
      file: "sdxl-flux1-merge.safetensors",
      family: null,
      evidence: "conflict",
      detected: null,
    });
  });
});
