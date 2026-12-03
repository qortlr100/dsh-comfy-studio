import { SERVER_ROUTES } from "@cs/comfy-servers/types";
import type { ServerDraft } from "@cs/comfy-servers/types";
import { describe, expect, it } from "vitest";
import { createServerActions, failureOf } from "./actions.ts";
import type { ServerShell } from "./actions.ts";
import { serverView } from "./fixtures.ts";
import { errorSentence } from "./strings.ts";

interface Call {
  method: "get" | "post";
  path: string;
  payload: unknown;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** A shell whose routes answer when the test says so. */
function gatedShell() {
  const calls: Call[] = [];
  const open = (method: "get" | "post", path: string, payload: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      calls.push({ method, path, payload, resolve, reject });
    });
  const shell: ServerShell = {
    globalApi: {
      get: (path, query) => open("get", path, query),
      post: (path, body) => open("post", path, body),
    },
  };
  return { shell, calls };
}

/** What `ApiFailure` is: an Error with a status and a code. */
function apiFailure(code: string, message: string): Error {
  return Object.assign(new Error(message), { status: 409, code });
}

const DRAFT: ServerDraft = { name: "Desk GPU", kind: "local", base_url: "http://127.0.0.1:8188" };

describe("failureOf", () => {
  it("gives each code its Korean sentence", () => {
    const failure = failureOf(apiFailure("name_taken", "The name is taken."));
    expect(failure).toEqual({
      code: "name_taken",
      message: errorSentence("name_taken"),
      detail: null,
    });
    for (const code of [
      "invalid_request",
      "unknown_server",
      "name_taken",
      "too_many_servers",
      "secret_missing",
      "storage_failed",
    ]) {
      expect(errorSentence(code)).not.toBe(errorSentence("no_such_code"));
      expect(errorSentence(code)).toMatch(/[가-힣]/);
    }
  });

  it("keeps the server's own sentence for invalid_request only, cut", () => {
    const refused = failureOf(apiFailure("invalid_request", "The base_url is empty."));
    expect(refused.detail).toBe("The base_url is empty.");
    expect(failureOf(apiFailure("invalid_request", "x".repeat(900))).detail).toHaveLength(300);
    expect(failureOf(apiFailure("storage_failed", "disk full")).detail).toBeNull();
  });

  it("calls an error without a code a network failure", () => {
    expect(failureOf(new TypeError("Failed to fetch"))).toMatchObject({
      code: "network",
      detail: null,
    });
    expect(failureOf("boom")).toMatchObject({ code: "network" });
  });
});

describe("createServerActions", () => {
  it("reads the list and checks its shape", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const done = actions.list();
    expect(calls[0]).toMatchObject({ method: "get", path: SERVER_ROUTES.list });
    calls[0]?.resolve({ servers: [serverView()] });
    expect(await done).toEqual({ status: "ok", value: [serverView()] });

    const bad = actions.list();
    calls[1]?.resolve({ servers: [{ id: 1 }] });
    expect(await bad).toMatchObject({ status: "failed", failure: { code: "malformed" } });
  });

  it("sends the draft in the request body, with the id only when editing", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const secretDraft: ServerDraft = { ...DRAFT, secrets: { key: "cs-test-secret-1" } };
    const made = actions.save(null, secretDraft);
    expect(calls[0]).toMatchObject({ method: "post", path: SERVER_ROUTES.save });
    expect(calls[0]?.payload).toEqual({ draft: secretDraft });
    calls[0]?.resolve({ server: serverView({ secrets: { key: true } }) });
    expect(await made).toMatchObject({ status: "ok", value: { id: "abcde12345" } });
    const edited = actions.save("abcde12345", DRAFT);
    expect(calls[1]?.payload).toEqual({ id: "abcde12345", draft: DRAFT });
    calls[1]?.resolve({ server: serverView() });
    await edited;
  });

  it("holds the write lock while a save is out: a second save or delete is not sent", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const first = actions.save(null, DRAFT);
    expect(actions.busy.getSnapshot()).toEqual({ op: "save", draftTest: false });
    expect(await actions.save(null, DRAFT)).toEqual({ status: "busy" });
    expect(await actions.remove("abcde12345")).toEqual({ status: "busy" });
    expect(calls).toHaveLength(1);
    calls[0]?.resolve({ server: serverView() });
    await first;
    expect(actions.busy.getSnapshot()).toEqual({ op: null, draftTest: false });
    // The lock is released: the next one goes out.
    void actions.remove("abcde12345");
    expect(actions.busy.getSnapshot().op).toBe("delete");
    expect(calls).toHaveLength(2);
    calls[1]?.resolve({ ok: true });
  });

  it("releases the lock when the request fails, and turns the failure into a sentence", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const done = actions.save(null, DRAFT);
    calls[0]?.reject(apiFailure("secret_missing", "The key is missing."));
    expect(await done).toMatchObject({
      status: "failed",
      failure: { code: "secret_missing", message: errorSentence("secret_missing") },
    });
    expect(actions.busy.getSnapshot()).toEqual({ op: null, draftTest: false });
  });

  it("lets a draft test block only another draft test", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const seen: boolean[] = [];
    const off = actions.busy.subscribe(() => seen.push(actions.busy.getSnapshot().draftTest));
    const first = actions.testDraft("abcde12345", DRAFT);
    expect(calls[0]?.payload).toEqual({ id: "abcde12345", draft: DRAFT });
    expect(actions.busy.getSnapshot()).toEqual({ op: null, draftTest: true });
    expect(await actions.testDraft(null, DRAFT)).toEqual({ status: "busy" });
    // A save, a delete and a stored test are not held back by it.
    void actions.save(null, DRAFT);
    void actions.testStored("bbbbbbbbbb");
    expect(calls).toHaveLength(3);
    expect(actions.busy.getSnapshot()).toEqual({ op: "save", draftTest: true });
    calls[0]?.resolve({ ok: true, version: "1", devices: [] });
    await first;
    off();
    expect(seen).toEqual([true, true, false]);
    calls[1]?.resolve({ server: serverView() });
    calls[2]?.resolve({ ok: true, version: null, devices: [] });
  });

  it("does not hold a stored test: the store owns that lock", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const first = actions.testStored("aaaaaaaaaa");
    const again = actions.testStored("aaaaaaaaaa");
    expect(calls).toHaveLength(2);
    expect(actions.busy.getSnapshot()).toEqual({ op: null, draftTest: false });
    calls[0]?.resolve({ ok: false, message: "unreachable" });
    expect(await first).toEqual({ status: "ok", value: { ok: false, message: "unreachable" } });
    calls[1]?.resolve({ ok: true, version: null, devices: ["gpu"] });
    await again;
  });

  it("asks the model route with the id and the folder, and checks every answer", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const done = actions.models("abcde12345", "loras");
    expect(calls[0]).toMatchObject({
      path: SERVER_ROUTES.models,
      payload: { id: "abcde12345", folder: "loras" },
    });
    calls[0]?.resolve({ supported: true, ok: true, files: ["a.safetensors"] });
    expect(await done).toMatchObject({ status: "ok", value: { files: ["a.safetensors"] } });
    const unsupported = actions.models("abcde12345", "loras");
    calls[1]?.resolve({ supported: false });
    expect(await unsupported).toEqual({ status: "ok", value: { supported: false } });
    const bad = actions.models("abcde12345", "loras");
    calls[2]?.resolve({ supported: true, ok: true, files: [1] });
    expect(await bad).toMatchObject({ status: "failed", failure: { code: "malformed" } });
    const withFamilies = actions.models("abcde12345", "loras");
    calls[3]?.resolve({
      supported: true,
      ok: true,
      files: ["a.safetensors"],
      families: [{ file: "a.safetensors", family: null, evidence: "unknown", detected: null }],
      choices: [{ id: "flux1", name: "FLUX.1" }],
    });
    expect(await withFamilies).toMatchObject({ status: "ok" });
    const badFamilies = actions.models("abcde12345", "loras");
    calls[4]?.resolve({ supported: true, ok: true, files: ["a"], families: [{ file: "a" }] });
    expect(await badFamilies).toMatchObject({ status: "failed", failure: { code: "malformed" } });
    const folders = actions.folders();
    calls[5]?.resolve({ folders: ["checkpoints", "loras"] });
    expect(await folders).toEqual({ status: "ok", value: ["checkpoints", "loras"] });
  });

  it("posts a family declaration and checks the answer", async () => {
    const { shell, calls } = gatedShell();
    const actions = createServerActions(shell);
    const done = actions.declareFamily("abcde12345", "loras", "a.safetensors", "flux1");
    expect(calls[0]).toMatchObject({
      method: "post",
      path: SERVER_ROUTES.family,
      payload: { id: "abcde12345", folder: "loras", file: "a.safetensors", family: "flux1" },
    });
    calls[0]?.resolve({ ok: true });
    expect(await done).toEqual({ status: "ok", value: true });
    const cleared = actions.declareFamily("abcde12345", "loras", "a.safetensors", null);
    expect(calls[1]).toMatchObject({ payload: { family: null } });
    calls[1]?.resolve({});
    expect(await cleared).toMatchObject({ status: "failed", failure: { code: "malformed" } });
    const refused = actions.declareFamily("abcde12345", "loras", "a.safetensors", "flux1");
    calls[2]?.reject(apiFailure("too_many_families", "limit"));
    expect(await refused).toMatchObject({
      status: "failed",
      failure: { code: "too_many_families", message: errorSentence("too_many_families") },
    });
    expect(errorSentence("too_many_families")).not.toBe(errorSentence("no_such_code"));
  });
});
