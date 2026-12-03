import type { PresetInfo, PresetProposal } from "@cs/preset/types";
import { PRESET_ROUTES } from "@cs/preset/types";
import { describe, expect, it } from "vitest";
import { createPresetStore } from "./store.ts";
import type { PresetReader } from "./store.ts";

function info(id: string, name: string): PresetInfo {
  return {
    id,
    name,
    description: "",
    enabled: true,
    inline: false,
    auto_improve: false,
    rev: "00000000",
    created_at: "2026-11-29T00:00:00.000Z",
    updated_at: "2026-11-29T00:00:00.000Z",
    chars: 10,
  };
}

function proposal(id: string): PresetProposal {
  return {
    id,
    action: "update",
    preset: "a",
    preset_name: "A",
    session: "s",
    turn: "1",
    note: "why",
    edits: [{ old_text: "x", new_text: "y" }],
    base_rev: "00000000",
    status: "pending",
    created_at: "2026-11-29T00:00:01.000Z",
    told: false,
  };
}

interface Pending {
  path: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** A view API whose answers the test hands out one by one. */
function fakeReader() {
  const calls: Pending[] = [];
  const reader: PresetReader = {
    get(path) {
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      calls.push({ path, resolve, reject });
      return promise;
    },
  };
  /** Answer the oldest open call of a path. */
  const answer = (path: string, value: unknown): void => {
    const index = calls.findIndex((call) => call.path === path);
    const [call] = calls.splice(index, 1);
    if (index < 0 || call === undefined) throw new Error(`No open call of ${path}.`);
    call.resolve(value);
  };
  const fail = (path: string, error: unknown): void => {
    const index = calls.findIndex((call) => call.path === path);
    const [call] = calls.splice(index, 1);
    if (index < 0 || call === undefined) throw new Error(`No open call of ${path}.`);
    call.reject(error);
  };
  return { reader, calls, answer, fail };
}

/** Let the store's scheduled read start. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createPresetStore", () => {
  it("reads the list answer with the families the editor offers, and the bare list of an older host", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    const done = store.refresh();
    await tick();
    fake.answer(PRESET_ROUTES.list, {
      presets: [info("a", "A")],
      family_choices: [{ id: "sdxl", name: "SDXL" }, { nope: true }],
    });
    fake.answer(PRESET_ROUTES.proposals, []);
    await done;
    expect(store.getSnapshot().familyChoices).toEqual([{ id: "sdxl", name: "SDXL" }]);
    expect(store.getSnapshot().presets?.map((preset) => preset.id)).toEqual(["a"]);
    const older = createPresetStore(fake.reader);
    const again = older.refresh();
    await tick();
    fake.answer(PRESET_ROUTES.list, [info("b", "B")]);
    fake.answer(PRESET_ROUTES.proposals, []);
    await again;
    expect(older.getSnapshot()).toMatchObject({ phase: "ready", familyChoices: [] });
  });

  it("reads the list and the proposals and tells its listeners", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    expect(store.getSnapshot().phase).toBe("idle");
    let told = 0;
    const unsubscribe = store.subscribe(() => {
      told += 1;
    });
    expect(store.watched()).toBe(true);
    const done = store.refresh();
    await tick();
    expect(store.getSnapshot().phase).toBe("loading");
    expect(fake.calls.map((call) => call.path).toSorted()).toEqual(
      [PRESET_ROUTES.list, PRESET_ROUTES.proposals].toSorted(),
    );
    fake.answer(PRESET_ROUTES.list, [info("a", "A"), { id: "broken" }]);
    fake.answer(PRESET_ROUTES.proposals, [proposal("p1")]);
    await done;
    const snapshot = store.getSnapshot();
    expect(snapshot.phase).toBe("ready");
    expect(snapshot.presets?.map((preset) => preset.id)).toEqual(["a"]);
    expect(snapshot.proposals?.map((entry) => entry.id)).toEqual(["p1"]);
    expect(snapshot.revision).toBe(1);
    expect(told).toBe(2);
    unsubscribe();
    expect(store.watched()).toBe(false);
  });

  it("shares one read among the calls of a tick", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    const first = store.refresh();
    const second = store.refresh();
    expect(second).toBe(first);
    await tick();
    expect(fake.calls).toHaveLength(2);
  });

  it("drops a read that lands after a later one", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    const early = store.refresh();
    await tick();
    const late = store.refresh();
    await tick();
    expect(fake.calls).toHaveLength(4);
    // The later read lands first (its calls are the second of each path).
    const [listEarly, proposalsEarly, listLate, proposalsLate] = fake.calls.splice(0);
    listLate?.resolve([info("b", "B")]);
    proposalsLate?.resolve([]);
    await late;
    listEarly?.resolve([info("a", "A")]);
    proposalsEarly?.resolve([proposal("old")]);
    await early;
    const snapshot = store.getSnapshot();
    expect(snapshot.presets?.map((preset) => preset.id)).toEqual(["b"]);
    expect(snapshot.proposals).toEqual([]);
    expect(snapshot.revision).toBe(1);
  });

  it("keeps the last good lists when a read fails", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    const first = store.refresh();
    await tick();
    fake.answer(PRESET_ROUTES.list, [info("a", "A")]);
    fake.answer(PRESET_ROUTES.proposals, []);
    await first;
    const second = store.refresh();
    await tick();
    fake.fail(PRESET_ROUTES.list, new Error("offline"));
    fake.answer(PRESET_ROUTES.proposals, []);
    await second;
    const snapshot = store.getSnapshot();
    expect(snapshot.phase).toBe("failed");
    expect(snapshot.error).toBe("offline");
    expect(snapshot.presets?.map((preset) => preset.id)).toEqual(["a"]);
    expect(snapshot.revision).toBe(2);
    // The next good read clears the failure.
    const third = store.refresh();
    await tick();
    fake.answer(PRESET_ROUTES.list, []);
    fake.answer(PRESET_ROUTES.proposals, []);
    await third;
    expect(store.getSnapshot()).toMatchObject({ phase: "ready", error: null, presets: [] });
  });

  it("calls an answer that is not a list a failure", async () => {
    const fake = fakeReader();
    const store = createPresetStore(fake.reader);
    const done = store.refresh();
    await tick();
    fake.answer(PRESET_ROUTES.list, { nope: true });
    fake.answer(PRESET_ROUTES.proposals, []);
    await done;
    expect(store.getSnapshot()).toMatchObject({ phase: "failed", presets: null });
  });
});
