import { describe, expect, it } from "vitest";
import { ServerError } from "./errors.ts";
import { ServerRegistry, randomServerId, Serial } from "./registry.ts";
import { memoryCredentials, memoryTable } from "./testing/memory.ts";
import { asError, defined } from "./testing/support.ts";
import { SERVER_ID_PATTERN, type ServerDraft } from "./types.ts";

const LOCAL: ServerDraft = { name: "Desk GPU", kind: "local", base_url: "http://gpu:8188/" };
const CLOUD: ServerDraft = {
  name: "Cloud",
  kind: "cloud",
  base_url: "https://cloud.comfy.org",
  secrets: { key: "cs-test-cloud-key" },
};
const VOLUME = { endpoint: "https://s3api-eu-ro-1.runpod.io", region: "EU-RO-1", bucket: "vol1" };
const RUNPOD_SECRETS = {
  key: "cs-test-runpod-key",
  volume_access_key: "cs-test-access",
  volume_secret_key: "cs-test-secret",
};

function setup(options: { ids?: string[] } = {}) {
  const table = memoryTable();
  const credentials = memoryCredentials();
  const invalid: string[] = [];
  const writeErrors: string[] = [];
  let tick = 0;
  const ids = [...(options.ids ?? [])];
  let counter = 0;
  const registry = new ServerRegistry(table, credentials, {
    now: () => new Date(Date.UTC(2026, 10, 30, 0, 0, tick++)),
    newId: () => ids.shift() ?? `srv${String(counter++).padStart(7, "0")}`,
    onInvalidRecord: (key) => invalid.push(key),
    onWriteError: (message) => writeErrors.push(message),
  });
  let changes = 0;
  registry.onChanged(() => {
    changes += 1;
  });
  return { table, credentials, registry, invalid, writeErrors, changes: () => changes };
}

async function refusal(work: Promise<unknown>): Promise<ServerError> {
  return asError(
    await work.then(
      () => undefined,
      (error: unknown) => error,
    ),
    ServerError,
  );
}

describe("ServerRegistry reads", () => {
  it("lists servers oldest first with whether each secret is stored, and no value", async () => {
    const { registry, table } = setup();
    const desk = await registry.save(undefined, LOCAL);
    const cloud = await registry.save(undefined, CLOUD);
    expect(desk).toMatchObject({
      name: "Desk GPU",
      base_url: "http://gpu:8188",
      secrets: { key: false },
    });
    expect(cloud.secrets).toEqual({ key: true });
    expect((await registry.list()).map((server) => server.id)).toEqual([desk.id, cloud.id]);
    expect(JSON.stringify([...table.records.values()])).not.toContain("cs-test");
    expect(JSON.stringify(await registry.list())).not.toContain("cs-test");
    expect(await registry.get(cloud.id)).toEqual(cloud);
    expect(await registry.get("nosuchserv")).toBeUndefined();
  });

  it("skips a record that does not parse and reports only its key", async () => {
    const { registry, table, invalid } = setup();
    const desk = await registry.save(undefined, LOCAL);
    table.records.set("brokenrec1", {
      id: "brokenrec1",
      name: "x",
      kind: "nope",
      secret: "cs-test",
    });
    table.records.set("mismatch01", structuredClone(defined(table.records.get(desk.id))));
    expect((await registry.list()).map((server) => server.id)).toEqual([desk.id]);
    expect(invalid).toEqual(["brokenrec1", "mismatch01"]);
  });

  it("makes IDs of 10 lowercase letters and digits, never one a record has", async () => {
    for (let index = 0; index < 50; index += 1) expect(randomServerId()).toMatch(SERVER_ID_PATTERN);
    const { registry } = setup({ ids: ["aaaaaaaaaa", "aaaaaaaaaa", "bbbbbbbbbb"] });
    expect((await registry.save(undefined, LOCAL)).id).toBe("aaaaaaaaaa");
    expect((await registry.save(undefined, CLOUD)).id).toBe("bbbbbbbbbb");
  });

  it("resolves the connection of a stored server, and names a missing required slot", async () => {
    const { registry, credentials } = setup();
    const cloud = await registry.save(undefined, CLOUD);
    expect(await registry.connection(cloud.id)).toEqual({
      kind: "cloud",
      base_url: "https://cloud.comfy.org",
      secrets: { key: "cs-test-cloud-key" },
    });
    credentials.values.clear();
    const missing = await refusal(registry.connection(cloud.id));
    expect(missing).toMatchObject({ code: "secret_missing", slot: "key" });
    expect((await refusal(registry.connection("nosuchserv"))).code).toBe("unknown_server");
  });

  it("ignores a value the environment gives for a server's reference", async () => {
    const { registry, credentials } = setup({ ids: ["cloud00001", "desk000001"] });
    await registry.save(undefined, CLOUD);
    await registry.save(undefined, LOCAL);
    credentials.values.clear();
    credentials.environment.set("CS_COMFY_CLOUD00001_KEY", "cs-test-env-cloud");
    credentials.environment.set("CS_COMFY_DESK000001_KEY", "cs-test-env-desk");
    // Not stored in a view, refused for a kind that requires it, absent for a local server.
    expect((await registry.get("cloud00001"))?.secrets).toEqual({ key: false });
    expect((await registry.get("desk000001"))?.secrets).toEqual({ key: false });
    expect(await refusal(registry.connection("cloud00001"))).toMatchObject({
      code: "secret_missing",
      slot: "key",
    });
    expect((await registry.connection("desk000001")).secrets).toEqual({});
    // Nor is it kept by a save that leaves the slot out, or used by a draft test.
    expect((await refusal(registry.save("cloud00001", { ...CLOUD, secrets: {} }))).code).toBe(
      "secret_missing",
    );
    expect(
      (await refusal(registry.draftConnection({ ...CLOUD, secrets: {} }, "cloud00001"))).code,
    ).toBe("secret_missing");
    expect(
      (await registry.draftConnection({ ...LOCAL, secrets: {} }, "desk000001")).secrets,
    ).toEqual({});
  });

  it("uses no environment value once a stored key is dropped or removed", async () => {
    const { registry, credentials } = setup({ ids: ["desk000001"] });
    await registry.save(undefined, { ...LOCAL, secrets: { key: "cs-test-stored" } });
    credentials.environment.set("CS_COMFY_DESK000001_KEY", "cs-test-env-desk");
    // Moved to another origin without a new key: the stored key goes, the environment's is ignored.
    const moved = await registry.save("desk000001", { ...LOCAL, base_url: "http://other:8188" });
    expect(moved.secrets).toEqual({ key: false });
    expect((await registry.connection("desk000001")).secrets).toEqual({});
    expect(
      (await registry.draftConnection({ ...LOCAL, base_url: "http://other:8188" }, "desk000001"))
        .secrets,
    ).toEqual({});
    // Stored again, then removed with null: no key either.
    await registry.save("desk000001", { ...LOCAL, secrets: { key: "cs-test-stored" } });
    expect((await registry.connection("desk000001")).secrets).toEqual({ key: "cs-test-stored" });
    const cleared = await registry.save("desk000001", { ...LOCAL, secrets: { key: null } });
    expect(cleared.secrets).toEqual({ key: false });
    expect((await registry.connection("desk000001")).secrets).toEqual({});
  });

  it("tests a draft with a stored secret only for the same kind and origin", async () => {
    const { registry } = setup();
    const cloud = await registry.save(undefined, CLOUD);
    // A path alone is no change: the stored key carries over.
    const path: ServerDraft = { ...CLOUD, base_url: "https://cloud.comfy.org/api/", secrets: {} };
    expect(await registry.draftConnection(path, cloud.id)).toEqual({
      kind: "cloud",
      base_url: "https://cloud.comfy.org/api",
      secrets: { key: "cs-test-cloud-key" },
    });
    // Another origin, or http for https of the same host: as if nothing were stored.
    for (const base_url of [
      "https://other.example/",
      "http://cloud.comfy.org",
      "https://cloud.comfy.org:8443",
    ]) {
      const moved: ServerDraft = { ...CLOUD, base_url, secrets: {} };
      expect(await refusal(registry.draftConnection(moved, cloud.id)), base_url).toMatchObject({
        code: "secret_missing",
        slot: "key",
      });
      expect(
        (await registry.draftConnection({ ...moved, secrets: { key: "cs-test-new" } }, cloud.id))
          .secrets,
      ).toEqual({ key: "cs-test-new" });
    }
    expect(
      (await refusal(registry.draftConnection({ ...path, secrets: { key: null } }, cloud.id))).code,
    ).toBe("secret_missing");
    // A local draft of the cloud server does not take the cloud key.
    expect((await registry.draftConnection({ ...LOCAL, secrets: {} }, cloud.id)).secrets).toEqual(
      {},
    );
    expect((await refusal(registry.draftConnection(path))).code).toBe("secret_missing");
    expect((await refusal(registry.draftConnection({ ...LOCAL, base_url: "ftp://x" }))).code).toBe(
      "invalid_request",
    );
  });

  it("tests a draft with the volume keys only for the volume endpoint's origin", async () => {
    const { registry } = setup();
    const pod = await registry.save(undefined, {
      name: "Pod",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
      secrets: RUNPOD_SECRETS,
    });
    const draft: ServerDraft = {
      name: "Pod",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/other",
      volume: { ...VOLUME, endpoint: `${VOLUME.endpoint}/sub` },
    };
    expect((await registry.draftConnection(draft, pod.id)).secrets).toEqual(RUNPOD_SECRETS);
    const moved: ServerDraft = {
      ...draft,
      volume: { ...VOLUME, endpoint: "https://s3api-us-ks-2.runpod.io" },
    };
    expect(await refusal(registry.draftConnection(moved, pod.id))).toMatchObject({
      code: "secret_missing",
      slot: "volume_access_key",
    });
    const given = { volume_access_key: "cs-test-a2", volume_secret_key: "cs-test-s2" };
    expect((await registry.draftConnection({ ...moved, secrets: given }, pod.id)).secrets).toEqual({
      key: RUNPOD_SECRETS.key,
      ...given,
    });
  });
});

describe("ServerRegistry saves", () => {
  it("refuses a missing required secret before writing anything", async () => {
    const { registry, table, credentials, changes } = setup();
    const error = await refusal(registry.save(undefined, { ...CLOUD, secrets: {} }));
    expect(error).toMatchObject({ code: "secret_missing", slot: "key" });
    expect(table.records.size).toBe(0);
    expect(credentials.log).toEqual([]);
    expect(changes()).toBe(0);
    const runpod: ServerDraft = {
      name: "Pod",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
      secrets: { key: "k", volume_access_key: "a" },
    };
    expect(await refusal(registry.save(undefined, runpod))).toMatchObject({
      code: "secret_missing",
      slot: "volume_secret_key",
    });
  });

  it("stores each secret under its own reference", async () => {
    const { registry, credentials } = setup({ ids: ["pod0000001"] });
    const pod = await registry.save(undefined, {
      name: "Pod",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
      secrets: RUNPOD_SECRETS,
    });
    expect(pod.secrets).toEqual({ key: true, volume_access_key: true, volume_secret_key: true });
    expect(Object.fromEntries(credentials.values)).toEqual({
      CS_COMFY_POD0000001_KEY: "cs-test-runpod-key",
      CS_COMFY_POD0000001_VOLUME_ACCESS_KEY: "cs-test-access",
      CS_COMFY_POD0000001_VOLUME_SECRET_KEY: "cs-test-secret",
    });
  });

  it("keeps names unique without case, and lets a server keep its own", async () => {
    const { registry } = setup();
    const desk = await registry.save(undefined, LOCAL);
    expect((await refusal(registry.save(undefined, { ...LOCAL, name: " desk gpu " }))).code).toBe(
      "name_taken",
    );
    const renamed = await registry.save(desk.id, { ...LOCAL, name: "DESK GPU" });
    expect(renamed).toMatchObject({ id: desk.id, name: "DESK GPU", created_at: desk.created_at });
    expect(renamed.updated_at > desk.updated_at).toBe(true);
    const cloud = await registry.save(undefined, CLOUD);
    expect((await refusal(registry.save(cloud.id, { ...CLOUD, name: "desk gpu" }))).code).toBe(
      "name_taken",
    );
    expect((await refusal(registry.save("nosuchserv", LOCAL))).code).toBe("unknown_server");
  });

  it("holds at most 50 servers", async () => {
    const { registry } = setup();
    for (let index = 0; index < 50; index += 1)
      await registry.save(undefined, { ...LOCAL, name: `GPU ${index}` });
    expect((await refusal(registry.save(undefined, { ...LOCAL, name: "One more" }))).code).toBe(
      "too_many_servers",
    );
    // A change of an existing server is not a new one.
    const first = defined((await registry.list())[0]);
    await registry.save(first.id, { ...LOCAL, name: "Renamed" });
  });

  it("keeps an absent secret, removes a null one, and replaces a given one", async () => {
    const { registry, credentials } = setup({ ids: ["desk000001"] });
    await registry.save(undefined, { ...LOCAL, secrets: { key: "cs-test-a" } });
    await registry.save("desk000001", { ...LOCAL, base_url: "http://gpu:8188/comfy" });
    expect(credentials.values.get("CS_COMFY_DESK000001_KEY")).toBe("cs-test-a");
    await registry.save("desk000001", { ...LOCAL, secrets: { key: "cs-test-b" } });
    expect(credentials.values.get("CS_COMFY_DESK000001_KEY")).toBe("cs-test-b");
    const cleared = await registry.save("desk000001", { ...LOCAL, secrets: { key: null } });
    expect(cleared.secrets).toEqual({ key: false });
    expect(credentials.values.size).toBe(0);
    // A required one cannot be removed.
    const cloud = await registry.save(undefined, CLOUD);
    expect(
      (await refusal(registry.save(cloud.id, { ...CLOUD, secrets: { key: null } }))).code,
    ).toBe("secret_missing");
    expect((await registry.get(cloud.id))?.secrets).toEqual({ key: true });
  });

  it("drops a stored secret whose address moves to another origin", async () => {
    const { registry, table, credentials, changes } = setup({ ids: ["cloud00001", "desk000001"] });
    await registry.save(undefined, CLOUD);
    credentials.log.length = 0;
    const before = changes();
    // A required key without a new value: refused before anything is written.
    for (const base_url of ["https://other.example", "http://cloud.comfy.org"]) {
      const error = await refusal(registry.save("cloud00001", { ...CLOUD, base_url, secrets: {} }));
      expect(error).toMatchObject({ code: "secret_missing", slot: "key" });
      expect(error.message).toBe("The base_url moved to another origin; type the key again.");
    }
    expect(credentials.log).toEqual([]);
    expect(changes()).toBe(before);
    expect((await registry.get("cloud00001"))?.base_url).toBe("https://cloud.comfy.org");
    // With the new key it goes through, the old value removed first.
    const moved = await registry.save("cloud00001", {
      ...CLOUD,
      base_url: "https://other.example",
      secrets: { key: "cs-test-other" },
    });
    expect(moved.secrets).toEqual({ key: true });
    expect(credentials.log).toEqual([
      "unset CS_COMFY_CLOUD00001_KEY",
      "set CS_COMFY_CLOUD00001_KEY",
    ]);
    expect(credentials.values.get("CS_COMFY_CLOUD00001_KEY")).toBe("cs-test-other");
    // A path alone keeps it.
    await registry.save("cloud00001", {
      ...CLOUD,
      base_url: "https://other.example/api",
      secrets: {},
    });
    expect(credentials.values.get("CS_COMFY_CLOUD00001_KEY")).toBe("cs-test-other");
    // A local key, which is not required, is dropped and the view says so.
    await registry.save(undefined, { ...LOCAL, secrets: { key: "cs-test-desk" } });
    const desk = await registry.save("desk000001", { ...LOCAL, base_url: "https://gpu:8188" });
    expect(desk.secrets).toEqual({ key: false });
    expect(credentials.values.has("CS_COMFY_DESK000001_KEY")).toBe(false);
    expect(table.records.size).toBe(2);
  });

  it("drops the volume keys when the volume endpoint moves to another origin", async () => {
    const { registry, credentials } = setup({ ids: ["pod0000001"] });
    const draft: ServerDraft = {
      name: "Pod",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
    };
    await registry.save(undefined, { ...draft, secrets: RUNPOD_SECRETS });
    // Another endpoint path, another bucket: the same origins, every key kept.
    await registry.save("pod0000001", {
      ...draft,
      base_url: "https://api.runpod.ai/v2/f",
      volume: { ...VOLUME, endpoint: `${VOLUME.endpoint}/x`, bucket: "vol2" },
    });
    expect(credentials.values.size).toBe(3);
    const elsewhere = { ...VOLUME, endpoint: "https://s3api-us-ks-2.runpod.io" };
    const error = await refusal(registry.save("pod0000001", { ...draft, volume: elsewhere }));
    expect(error).toMatchObject({ code: "secret_missing", slot: "volume_access_key" });
    expect(error.message).toBe(
      "The volume endpoint moved to another origin; type the volume_access_key again.",
    );
    expect(credentials.values.size).toBe(3);
    credentials.log.length = 0;
    const given = { volume_access_key: "cs-test-a2", volume_secret_key: "cs-test-s2" };
    await registry.save("pod0000001", { ...draft, volume: elsewhere, secrets: given });
    expect(credentials.log).toEqual([
      "unset CS_COMFY_POD0000001_VOLUME_ACCESS_KEY",
      "unset CS_COMFY_POD0000001_VOLUME_SECRET_KEY",
      "set CS_COMFY_POD0000001_VOLUME_ACCESS_KEY",
      "set CS_COMFY_POD0000001_VOLUME_SECRET_KEY",
    ]);
    expect(credentials.values.get("CS_COMFY_POD0000001_KEY")).toBe(RUNPOD_SECRETS.key);
  });

  it("removes a replaced key before the record moves, so a failed set leaves no old key", async () => {
    const { registry, credentials } = setup({ ids: ["desk000001"] });
    await registry.save(undefined, { ...LOCAL, secrets: { key: "cs-test-k1" } });
    credentials.log.length = 0;
    credentials.failSets(1);
    const error = await refusal(
      registry.save("desk000001", {
        ...LOCAL,
        base_url: "http://other-gpu:8188",
        secrets: { key: "cs-test-k2" },
      }),
    );
    expect(error.code).toBe("storage_failed");
    // The old key went first; the set of the new one failed (a failed write is not logged).
    expect(credentials.log).toEqual(["unset CS_COMFY_DESK000001_KEY"]);
    // The new address landed without any key: K1 never sits next to it.
    expect(await registry.get("desk000001")).toMatchObject({
      base_url: "http://other-gpu:8188",
      secrets: { key: false },
    });
    expect(credentials.values.size).toBe(0);
    // The same at an unchanged address: refused until the save is repeated.
    const cloud = await registry.save(undefined, CLOUD);
    credentials.failSets(1);
    expect(
      (await refusal(registry.save(cloud.id, { ...CLOUD, secrets: { key: "cs-test-k3" } }))).code,
    ).toBe("storage_failed");
    expect((await refusal(registry.connection(cloud.id))).code).toBe("secret_missing");
    await registry.save(cloud.id, { ...CLOUD, secrets: { key: "cs-test-k3" } });
    expect((await registry.connection(cloud.id)).secrets).toEqual({ key: "cs-test-k3" });
  });

  it("changes the kind only with the new kind's secrets, and drops every old one first", async () => {
    const { registry, credentials } = setup({ ids: ["cloud00001"] });
    await registry.save(undefined, CLOUD);
    const runpod: ServerDraft = {
      name: "Cloud",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
    };
    // The cloud key is not the RunPod key: leaving the slot out is not keeping it.
    expect(
      await refusal(
        registry.save("cloud00001", {
          ...runpod,
          secrets: { volume_access_key: "a", volume_secret_key: "s" },
        }),
      ),
    ).toMatchObject({ code: "secret_missing", slot: "key" });
    expect(credentials.values.get("CS_COMFY_CLOUD00001_KEY")).toBe("cs-test-cloud-key");
    credentials.log.length = 0;
    const pod = await registry.save("cloud00001", { ...runpod, secrets: RUNPOD_SECRETS });
    expect(pod.kind).toBe("runpod");
    expect(credentials.log).toEqual([
      "unset CS_COMFY_CLOUD00001_KEY",
      "unset CS_COMFY_CLOUD00001_VOLUME_ACCESS_KEY",
      "unset CS_COMFY_CLOUD00001_VOLUME_SECRET_KEY",
      "set CS_COMFY_CLOUD00001_KEY",
      "set CS_COMFY_CLOUD00001_VOLUME_ACCESS_KEY",
      "set CS_COMFY_CLOUD00001_VOLUME_SECRET_KEY",
    ]);
    // Back to local without a key: the volume keys and the RunPod key go.
    const local = await registry.save("cloud00001", { ...LOCAL, name: "Cloud" });
    expect(local).toMatchObject({ kind: "local", secrets: { key: false } });
    expect(local.volume).toBeUndefined();
    expect(credentials.values.size).toBe(0);
  });

  it("takes a create back when its secret cannot be stored, without the value in any report", async () => {
    const { registry, table, credentials, writeErrors, changes } = setup();
    credentials.failSets(1);
    const error = await refusal(registry.save(undefined, CLOUD));
    expect(error.code).toBe("storage_failed");
    expect(error.message).not.toContain("cs-test");
    expect(table.records.size).toBe(0);
    expect(credentials.values.size).toBe(0);
    expect(writeErrors).toHaveLength(1);
    expect(writeErrors[0]).toContain("[redacted]");
    expect(writeErrors.join("\n")).not.toContain("cs-test-cloud-key");
    expect(changes()).toBe(1);
    // The name is free again, so the same save goes through.
    expect((await registry.save(undefined, CLOUD)).secrets).toEqual({ key: true });
  });

  it("leaves a listed record without its secret when the take-back fails too", async () => {
    const { registry, table, credentials } = setup();
    credentials.failSets(1);
    table.failDeletes(1);
    expect((await refusal(registry.save(undefined, CLOUD))).code).toBe("storage_failed");
    const [left] = await registry.list();
    expect(left).toMatchObject({ name: "Cloud", secrets: { key: false } });
    expect(credentials.values.size).toBe(0);
    // Repaired by saving the key, as the screen would.
    expect((await registry.save(defined(left).id, CLOUD)).secrets).toEqual({ key: true });
  });

  it("leaves no stale key with a kind change that fails midway, and a retry repairs it", async () => {
    const { registry, table, credentials } = setup({ ids: ["cloud00001"] });
    await registry.save(undefined, CLOUD);
    const runpod: ServerDraft = {
      name: "Cloud",
      kind: "runpod",
      base_url: "https://api.runpod.ai/v2/e",
      volume: VOLUME,
      secrets: RUNPOD_SECRETS,
    };
    table.failPuts(1);
    expect((await refusal(registry.save("cloud00001", runpod))).code).toBe("storage_failed");
    // Still a cloud record, and its key is gone rather than replaced by the RunPod one.
    expect((await registry.get("cloud00001"))?.kind).toBe("cloud");
    expect(credentials.values.size).toBe(0);
    expect((await refusal(registry.connection("cloud00001"))).code).toBe("secret_missing");
    // The record lands but a secret does not: a runpod record that is refused until repaired.
    credentials.failSets(1);
    expect((await refusal(registry.save("cloud00001", runpod))).code).toBe("storage_failed");
    expect((await registry.get("cloud00001"))?.kind).toBe("runpod");
    expect((await refusal(registry.connection("cloud00001"))).code).toBe("secret_missing");
    const repaired = await registry.save("cloud00001", runpod);
    expect(repaired.secrets).toEqual({
      key: true,
      volume_access_key: true,
      volume_secret_key: true,
    });
  });

  it("runs one write at a time, so two saves cannot take one name or pass the limit", async () => {
    const { registry } = setup();
    const results = await Promise.allSettled([
      registry.save(undefined, LOCAL),
      registry.save(undefined, { ...LOCAL, name: "desk gpu" }),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    const second = results[1];
    expect(second?.status === "rejected" ? asError(second.reason, ServerError).code : null).toBe(
      "name_taken",
    );
    for (let index = 1; index < 49; index += 1)
      await registry.save(undefined, { ...LOCAL, name: `GPU ${index}` });
    const last = await Promise.allSettled([
      registry.save(undefined, { ...LOCAL, name: "A" }),
      registry.save(undefined, { ...LOCAL, name: "B" }),
    ]);
    expect(last.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  });

  it("keeps the queue going after a failed write", async () => {
    const serial = new Serial();
    const order: string[] = [];
    const first = serial.run(() => Promise.reject(new Error("first")));
    const second = serial.run(() => {
      order.push("second");
      return Promise.resolve(2);
    });
    await expect(first).rejects.toThrow("first");
    expect(await second).toBe(2);
    expect(order).toEqual(["second"]);
  });
});

describe("ServerRegistry deletes", () => {
  it("removes the secrets, then the record; a second delete is unknown_server", async () => {
    const { registry, table, credentials, changes } = setup({ ids: ["cloud00001"] });
    await registry.save(undefined, CLOUD);
    credentials.log.length = 0;
    await registry.remove("cloud00001");
    expect(credentials.log).toEqual([
      "unset CS_COMFY_CLOUD00001_KEY",
      "unset CS_COMFY_CLOUD00001_VOLUME_ACCESS_KEY",
      "unset CS_COMFY_CLOUD00001_VOLUME_SECRET_KEY",
    ]);
    expect(table.records.size).toBe(0);
    expect(credentials.values.size).toBe(0);
    expect(changes()).toBe(2);
    expect((await refusal(registry.remove("cloud00001"))).code).toBe("unknown_server");
  });

  it("keeps the record when it cannot go, and the delete can be repeated", async () => {
    const { registry, table, credentials } = setup({ ids: ["cloud00001"] });
    await registry.save(undefined, CLOUD);
    table.failDeletes(1);
    expect((await refusal(registry.remove("cloud00001"))).code).toBe("storage_failed");
    expect((await registry.get("cloud00001"))?.secrets).toEqual({ key: false });
    expect(credentials.values.size).toBe(0);
    await registry.remove("cloud00001");
    expect(await registry.list()).toEqual([]);
  });

  it("keeps both when a secret cannot go", async () => {
    const { registry, credentials } = setup({ ids: ["cloud00001"] });
    await registry.save(undefined, CLOUD);
    credentials.failUnsets(1);
    expect((await refusal(registry.remove("cloud00001"))).code).toBe("storage_failed");
    expect((await registry.get("cloud00001"))?.secrets).toEqual({ key: true });
  });

  it("deletes a record that no longer parses, with its secrets", async () => {
    const { registry, table, credentials } = setup();
    table.records.set("brokenrec1", { id: "brokenrec1" });
    credentials.values.set("CS_COMFY_BROKENREC1_KEY", "cs-test-left");
    await registry.remove("brokenrec1");
    expect(table.records.size).toBe(0);
    expect(credentials.values.size).toBe(0);
  });
});
