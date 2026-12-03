import type { ModelsResult, ServerView, TestResult } from "@cs/comfy-servers/types";
import { describe, expect, it } from "vitest";
import type { Failure, Outcome } from "./contract.ts";
import { runpodView, serverView } from "./fixtures.ts";
import { createServersStore } from "./store.ts";
import type { StoreActions } from "./store.ts";

interface Gate<T> {
  resolve(outcome: Outcome<T>): void;
}

/** One hand-resolved call of the fake actions. */
function gated<T>(): { promise: Promise<Outcome<T>>; gate: Gate<T> } {
  const pending = Promise.withResolvers<Outcome<T>>();
  return { promise: pending.promise, gate: { resolve: pending.resolve } };
}

const ok = <T>(value: T): Outcome<T> => ({ status: "ok", value });
const failed = (code: string): Outcome<never> => ({
  status: "failed",
  failure: { code, message: `fail:${code}`, detail: null } satisfies Failure,
});

/** Fake actions that hand out a gate per call and remember the calls. */
function fakeActions() {
  const lists: Gate<ServerView[]>[] = [];
  const saves: Gate<ServerView>[] = [];
  const removes: Gate<true>[] = [];
  const tests: { id: string; gate: Gate<TestResult> }[] = [];
  const files: { id: string; folder: string; gate: Gate<ModelsResult> }[] = [];
  const folders: Gate<string[]>[] = [];
  const declares: {
    id: string;
    folder: string;
    file: string;
    family: string | null;
    gate: Gate<true>;
  }[] = [];
  const actions: StoreActions = {
    list() {
      const call = gated<ServerView[]>();
      lists.push(call.gate);
      return call.promise;
    },
    save() {
      const call = gated<ServerView>();
      saves.push(call.gate);
      return call.promise;
    },
    remove() {
      const call = gated<true>();
      removes.push(call.gate);
      return call.promise;
    },
    testDraft: () => Promise.resolve(ok({ ok: true, version: null, devices: [] })),
    testStored(id) {
      const call = gated<TestResult>();
      tests.push({ id, gate: call.gate });
      return call.promise;
    },
    folders() {
      const call = gated<string[]>();
      folders.push(call.gate);
      return call.promise;
    },
    models(id, folder) {
      const call = gated<ModelsResult>();
      files.push({ id, folder, gate: call.gate });
      return call.promise;
    },
    declareFamily(id, folder, file, family) {
      const call = gated<true>();
      declares.push({ id, folder, file, family, gate: call.gate });
      return call.promise;
    },
  };
  return { actions, lists, saves, removes, tests, files, folders, declares };
}

/** Let the promise callbacks run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("the list", () => {
  it("reads when asked and shows the servers", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    expect(store.servers.getSnapshot().phase).toBe("loading");
    store.control.load();
    fake.lists[0]?.resolve(ok([serverView()]));
    await settle();
    expect(store.servers.getSnapshot()).toMatchObject({ phase: "ready", error: null });
    expect(store.servers.getSnapshot().servers).toEqual([serverView()]);
  });

  it("fails on the first read, retries, and keeps the old list when a later read fails", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.load();
    fake.lists[0]?.resolve(failed("network"));
    await settle();
    expect(store.servers.getSnapshot()).toMatchObject({ phase: "failed", error: "fail:network" });
    store.control.load();
    expect(store.servers.getSnapshot().phase).toBe("loading");
    fake.lists[1]?.resolve(ok([serverView()]));
    await settle();
    expect(store.servers.getSnapshot().phase).toBe("ready");
    store.control.load();
    fake.lists[2]?.resolve(failed("network"));
    await settle();
    expect(store.servers.getSnapshot()).toMatchObject({ phase: "ready", error: "fail:network" });
    expect(store.servers.getSnapshot().servers).toHaveLength(1);
  });

  it("drops a read that lands after a newer one started", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.load();
    store.control.load();
    fake.lists[1]?.resolve(ok([serverView({ name: "new" })]));
    await settle();
    fake.lists[0]?.resolve(ok([serverView({ name: "old" })]));
    await settle();
    expect(store.servers.getSnapshot().servers.map((server) => server.name)).toEqual(["new"]);
  });
});

describe("save and delete", () => {
  it("puts the saved server in the list at once and reads again", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.load();
    fake.lists[0]?.resolve(ok([]));
    await settle();
    const done = store.control.save(null, { name: "A", kind: "local", base_url: "http://h:1" });
    fake.saves[0]?.resolve(ok(serverView({ secrets: { key: true } })));
    expect((await done).status).toBe("ok");
    expect(store.servers.getSnapshot().servers).toHaveLength(1);
    expect(fake.lists).toHaveLength(2);
    // The read that follows replaces the list with what the registry holds.
    fake.lists[1]?.resolve(ok([serverView({ secrets: { key: true }, name: "A" })]));
    await settle();
    expect(store.servers.getSnapshot().servers[0]?.name).toBe("A");
  });

  it("reads the list again after every refused save or delete", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const refused = store.control.save("abcde12345", {
      name: "A",
      kind: "local",
      base_url: "http://h:1",
    });
    fake.saves[0]?.resolve(failed("storage_failed"));
    expect((await refused).status).toBe("failed");
    // Every refusal reads the list again: the registry may hold what the list does not.
    expect(fake.lists).toHaveLength(1);
    const gone = store.control.save("abcde12345", {
      name: "A",
      kind: "local",
      base_url: "http://h:1",
    });
    fake.saves[1]?.resolve(failed("unknown_server"));
    await gone;
    expect(fake.lists).toHaveLength(2);
    const taken = store.control.save(null, { name: "A", kind: "local", base_url: "http://h:1" });
    fake.saves[2]?.resolve(failed("name_taken"));
    await taken;
    expect(fake.lists).toHaveLength(3);
    const removal = store.control.remove("abcde12345");
    fake.removes[0]?.resolve(failed("storage_failed"));
    await removal;
    expect(fake.lists).toHaveLength(4);
  });

  it("removes the server from the list and drops its test result", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.load();
    fake.lists[0]?.resolve(ok([serverView(), serverView({ id: "other00001", name: "B" })]));
    await settle();
    const test = store.control.testStored("abcde12345");
    fake.tests[0]?.gate.resolve(ok({ ok: true, version: "1", devices: [] }));
    await test;
    expect(store.servers.getSnapshot().tests["abcde12345"]?.phase).toBe("done");
    const done = store.control.remove("abcde12345");
    fake.removes[0]?.resolve(ok(true));
    await done;
    expect(store.servers.getSnapshot().servers.map((server) => server.id)).toEqual(["other00001"]);
    expect(store.servers.getSnapshot().tests).toEqual({});
  });
});

describe("connection tests in the list", () => {
  it("shows running and then the result, per server", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const first = store.control.testStored("abcde12345");
    expect(store.servers.getSnapshot().tests["abcde12345"]).toEqual({ phase: "running" });
    // A second click while it runs sends nothing.
    await store.control.testStored("abcde12345");
    expect(fake.tests).toHaveLength(1);
    const other = store.control.testStored("other00001");
    fake.tests[0]?.gate.resolve(ok({ ok: false, message: "down" }));
    fake.tests[1]?.gate.resolve(failed("network"));
    await first;
    await other;
    const tests = store.servers.getSnapshot().tests;
    expect(tests["abcde12345"]).toEqual({ phase: "done", result: { ok: false, message: "down" } });
    expect(tests["other00001"]?.phase).toBe("failed");
  });

  it("drops an answer that lands after its server was saved again", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const test = store.control.testStored("abcde12345");
    const saving = store.control.save("abcde12345", {
      name: "A",
      kind: "local",
      base_url: "http://h:1",
    });
    fake.saves[0]?.resolve(ok(serverView()));
    await saving;
    expect(store.servers.getSnapshot().tests).toEqual({});
    fake.tests[0]?.gate.resolve(ok({ ok: true, version: "1", devices: [] }));
    await test;
    expect(store.servers.getSnapshot().tests).toEqual({});
  });

  it("prunes the results of servers a read no longer lists", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const test = store.control.testStored("gone000001");
    fake.tests[0]?.gate.resolve(ok({ ok: true, version: null, devices: [] }));
    await test;
    store.control.load();
    fake.lists[0]?.resolve(ok([runpodView()]));
    await settle();
    expect(store.servers.getSnapshot().tests).toEqual({});
  });
});

describe("a stored test and its server being saved meanwhile", () => {
  it("lets a new test start after a save, and drops the answer of the old one", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const old = store.control.testStored("abcde12345");
    expect(store.servers.getSnapshot().tests["abcde12345"]).toEqual({ phase: "running" });
    // The user fixes the address and saves while the first test is still out.
    const saving = store.control.save("abcde12345", {
      name: "A",
      kind: "local",
      base_url: "http://fixed:1",
    });
    fake.saves[0]?.resolve(ok(serverView({ base_url: "http://fixed:1" })));
    await saving;
    expect(store.servers.getSnapshot().tests).toEqual({});
    // Back in the list: test again. It goes out; the row shows running, then the new answer.
    const fresh = store.control.testStored("abcde12345");
    expect(fake.tests).toHaveLength(2);
    expect(store.servers.getSnapshot().tests["abcde12345"]).toEqual({ phase: "running" });
    // The old answer lands: dropped, the row is still waiting for the new one.
    fake.tests[0]?.gate.resolve(ok({ ok: false, message: "old address down" }));
    await old;
    expect(store.servers.getSnapshot().tests["abcde12345"]).toEqual({ phase: "running" });
    fake.tests[1]?.gate.resolve(ok({ ok: true, version: "2", devices: [] }));
    await fresh;
    expect(store.servers.getSnapshot().tests["abcde12345"]).toEqual({
      phase: "done",
      result: { ok: true, version: "2", devices: [] },
    });
  });

  it("leaves the row as it was when the action did not send the test", async () => {
    const fake = fakeActions();
    const busy: StoreActions = {
      ...fake.actions,
      testStored: () => Promise.resolve({ status: "busy" }),
    };
    const store = createServersStore(busy);
    await store.control.testStored("abcde12345");
    expect(store.servers.getSnapshot().tests).toEqual({});
  });

  it("reads the list again when a test or a listing says the server is gone", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    const test = store.control.testStored("abcde12345");
    fake.tests[0]?.gate.resolve(failed("unknown_server"));
    await test;
    expect(fake.lists).toHaveLength(1);
    store.control.openModels("abcde12345");
    fake.folders[0]?.resolve(ok(["checkpoints"]));
    await settle();
    fake.files[0]?.gate.resolve(failed("unknown_server"));
    await settle();
    expect(fake.lists).toHaveLength(2);
  });
});

describe("the model view", () => {
  it("reads the folders once, opens checkpoints first and lists its files", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.openModels("abcde12345");
    expect(store.models.getSnapshot()).toMatchObject({ id: "abcde12345", phase: "loading" });
    fake.folders[0]?.resolve(ok(["loras", "checkpoints"]));
    await settle();
    expect(fake.files[0]).toMatchObject({ id: "abcde12345", folder: "checkpoints" });
    fake.files[0]?.gate.resolve(ok({ supported: true, ok: true, files: ["a.ckpt"] }));
    await settle();
    expect(store.models.getSnapshot()).toMatchObject({
      phase: "ready",
      folder: "checkpoints",
      result: { files: ["a.ckpt"] },
    });
    // Another folder; the folders are not read again on a second opening.
    store.control.pickFolder("loras");
    expect(fake.files[1]?.folder).toBe("loras");
    fake.files[1]?.gate.resolve(ok({ supported: false }));
    await settle();
    expect(store.models.getSnapshot()).toMatchObject({
      phase: "ready",
      result: { supported: false },
    });
    store.control.closeModels();
    store.control.openModels("other00001");
    expect(fake.folders).toHaveLength(1);
    expect(fake.files[2]).toMatchObject({ id: "other00001", folder: "checkpoints" });
  });

  it("drops an answer for a folder the user left, and for a view that was closed", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.openModels("abcde12345");
    fake.folders[0]?.resolve(ok(["checkpoints", "loras"]));
    await settle();
    store.control.pickFolder("loras");
    fake.files[0]?.gate.resolve(ok({ supported: true, ok: true, files: ["late.ckpt"] }));
    await settle();
    expect(store.models.getSnapshot()).toMatchObject({
      folder: "loras",
      phase: "loading",
      result: null,
    });
    store.control.closeModels();
    fake.files[1]?.gate.resolve(ok({ supported: true, ok: true, files: ["x"] }));
    await settle();
    expect(store.models.getSnapshot()).toMatchObject({ id: null, phase: "idle", result: null });
  });

  it("says why a listing failed", async () => {
    const fake = fakeActions();
    const store = createServersStore(fake.actions);
    store.control.openModels("abcde12345");
    fake.folders[0]?.resolve(failed("network"));
    await settle();
    expect(store.models.getSnapshot()).toMatchObject({ phase: "failed", error: "fail:network" });
  });
});

const familyListing = (family: string | null): ModelsResult => ({
  supported: true,
  ok: true,
  files: ["a.ckpt"],
  families:
    family === null
      ? [{ file: "a.ckpt", family: null, evidence: "unknown", detected: null }]
      : [{ file: "a.ckpt", family, evidence: "declared", detected: null }],
  choices: [{ id: "flux1", name: "FLUX.1" }],
});

async function opened() {
  const fake = fakeActions();
  const store = createServersStore(fake.actions);
  store.control.openModels("abcde12345");
  fake.folders[0]?.resolve(ok(["checkpoints", "loras"]));
  await settle();
  fake.files[0]?.gate.resolve(ok(familyListing(null)));
  await settle();
  return { fake, store };
}

describe("declaring a family", () => {
  it("locks the row while the request is out, then reads the listing again", async () => {
    const { fake, store } = await opened();
    const done = store.control.declareFamily("a.ckpt", "flux1");
    expect(fake.declares[0]).toMatchObject({
      id: "abcde12345",
      folder: "checkpoints",
      file: "a.ckpt",
      family: "flux1",
    });
    expect(store.models.getSnapshot()).toMatchObject({ declaring: "a.ckpt" });
    // A second request while one is out is not sent.
    await store.control.declareFamily("a.ckpt", null);
    expect(fake.declares).toHaveLength(1);
    fake.declares[0]?.gate.resolve(ok(true));
    await settle();
    expect(fake.files).toHaveLength(2);
    fake.files[1]?.gate.resolve(ok(familyListing("flux1")));
    await done;
    expect(store.models.getSnapshot()).toMatchObject({
      declaring: null,
      declareError: null,
      result: { families: [{ evidence: "declared" }] },
    });
  });

  it("shows the sentence of a refusal and keeps the list", async () => {
    const { fake, store } = await opened();
    const done = store.control.declareFamily("a.ckpt", "flux1");
    fake.declares[0]?.gate.resolve(failed("too_many_families"));
    await done;
    expect(store.models.getSnapshot()).toMatchObject({
      declaring: null,
      declareError: "fail:too_many_families",
      phase: "ready",
      result: { files: ["a.ckpt"] },
    });
    expect(fake.files).toHaveLength(1);
    // The next try clears the sentence.
    void store.control.declareFamily("a.ckpt", null);
    expect(store.models.getSnapshot()).toMatchObject({ declareError: null });
  });

  it("leaves a view that moved on alone when the answer arrives late", async () => {
    const { fake, store } = await opened();
    const done = store.control.declareFamily("a.ckpt", "flux1");
    store.control.pickFolder("loras");
    expect(store.models.getSnapshot()).toMatchObject({ declaring: null, folder: "loras" });
    fake.declares[0]?.gate.resolve(ok(true));
    await done;
    expect(fake.files).toHaveLength(2);
    expect(store.models.getSnapshot()).toMatchObject({ phase: "loading", folder: "loras" });
  });
});
