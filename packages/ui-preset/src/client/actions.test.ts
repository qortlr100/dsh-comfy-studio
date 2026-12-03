import type { Preset, PresetProposal } from "@cs/preset/types";
import { PRESET_ROUTES } from "@cs/preset/types";
import type { ViewApi } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createPresetActions } from "./actions.ts";
import type { PresetShell } from "./actions.ts";

const PRESET: Preset = {
  id: "a",
  name: "Fox rules",
  description: "",
  content: "Use red fur.",
  enabled: true,
  inline: false,
  auto_improve: false,
  rev: "00000000",
  created_at: "2026-11-29T00:00:00.000Z",
  updated_at: "2026-11-29T00:00:00.000Z",
};

const PROPOSAL: PresetProposal = {
  id: "p1",
  action: "update",
  preset: "a",
  preset_name: "Fox rules",
  session: "s",
  turn: "1",
  note: "why",
  edits: [{ old_text: "red", new_text: "orange" }],
  base_rev: "00000000",
  status: "accepted",
  created_at: "2026-11-29T00:00:01.000Z",
  told: false,
};

/** A refusal as the shell's client makes it. */
function refusal(code: string): Error {
  return Object.assign(new Error(`refused: ${code}`), { status: 409, code });
}

const unused = (): Promise<never> => Promise.reject(new Error("unused"));

interface Call {
  method: "get" | "post";
  path: string;
  arg: unknown;
}

/** A hand-made shell face: `answer` decides what each call gets. */
function fakeShell(answer: (call: Call) => Promise<unknown>) {
  const calls: Call[] = [];
  const failures: unknown[] = [];
  let refreshes = 0;
  const api: ViewApi = {
    run: unused,
    check: unused,
    undo: unused,
    redo: unused,
    cancelRecord: unused,
    acceptStale: unused,
    decideProposal: unused,
    history: unused,
    text: unused,
    upload: unused,
    get(path, query) {
      const call: Call = { method: "get", path, arg: query };
      calls.push(call);
      return answer(call);
    },
    post(path, body) {
      const call: Call = { method: "post", path, arg: body };
      calls.push(call);
      return answer(call);
    },
  };
  const shell: PresetShell = {
    api,
    reportFailure: (failure) => {
      failures.push(failure);
    },
  };
  const store = {
    refresh: () => {
      refreshes += 1;
      return Promise.resolve();
    },
  };
  return {
    actions: createPresetActions(shell, store),
    calls,
    failures,
    refreshes: () => refreshes,
  };
}

describe("createPresetActions", () => {
  it("creates and updates, then reads the lists again", async () => {
    const fake = fakeShell(() => Promise.resolve(PRESET));
    expect(await fake.actions.create({ name: "Fox rules", content: "x" })).toEqual({
      ok: true,
      preset: PRESET,
    });
    expect(await fake.actions.update({ id: "a", content: "y" })).toEqual({
      ok: true,
      preset: PRESET,
    });
    expect(fake.calls.map((call) => [call.path, call.arg])).toEqual([
      [PRESET_ROUTES.one, { name: "Fox rules", content: "x" }],
      [PRESET_ROUTES.update, { id: "a", content: "y" }],
    ]);
    expect(fake.refreshes()).toBe(2);
    expect(fake.failures).toEqual([]);
  });

  it("leaves a taken name to the editor and sends other refusals to the toast", async () => {
    const taken = fakeShell(() => Promise.reject(refusal("name_taken")));
    expect(await taken.actions.create({ name: "A", content: "x" })).toEqual({
      ok: false,
      nameTaken: true,
    });
    expect(taken.failures).toEqual([]);
    expect(taken.refreshes()).toBe(1);

    const invalid = fakeShell(() => Promise.reject(refusal("invalid_params")));
    expect(await invalid.actions.update({ id: "a", name: "" })).toEqual({
      ok: false,
      nameTaken: false,
    });
    expect(invalid.failures).toHaveLength(1);
  });

  it("calls a malformed answer a failure", async () => {
    const fake = fakeShell(() => Promise.resolve({ nope: true }));
    expect(await fake.actions.restore("a", 2)).toBeNull();
    expect(await fake.actions.loadPreset("a")).toBeNull();
    expect(fake.failures).toHaveLength(2);
  });

  it("reads one preset, its versions and one version", async () => {
    const version = {
      preset: "a",
      seq: 1,
      name: "Fox rules",
      content: "old",
      source: "user",
      created_at: PRESET.created_at,
    };
    const fake = fakeShell((call) => {
      if (call.path === PRESET_ROUTES.one) return Promise.resolve(PRESET);
      const query: unknown = call.arg;
      const seq: unknown =
        typeof query === "object" && query !== null ? Reflect.get(query, "seq") : undefined;
      if (seq === undefined) {
        return Promise.resolve([{ ...version, content: undefined, chars: 3 }, { broken: true }]);
      }
      return Promise.resolve(version);
    });
    expect(await fake.actions.loadPreset("a")).toEqual(PRESET);
    expect((await fake.actions.loadVersions("a"))?.map((entry) => entry.seq)).toEqual([1]);
    expect((await fake.actions.loadVersion("a", 1))?.content).toBe("old");
    expect(fake.calls.map((call) => call.arg)).toEqual([
      { id: "a" },
      { id: "a" },
      { id: "a", seq: "1" },
    ]);
    // Reads do not read the lists again.
    expect(fake.refreshes()).toBe(0);
  });

  it("deletes, restores and adds the templates", async () => {
    const fake = fakeShell((call) => {
      if (call.path === PRESET_ROUTES.delete) return Promise.resolve({ deleted: "a" });
      if (call.path === PRESET_ROUTES.templates) return Promise.resolve([{ ...PRESET, chars: 3 }]);
      return Promise.resolve(PRESET);
    });
    expect(await fake.actions.remove("a")).toBe(true);
    expect(await fake.actions.restore("a", 3)).toEqual(PRESET);
    expect(await fake.actions.addTemplates()).toEqual({ created: ["Fox rules"], skipped: [] });
    expect(fake.calls.map((call) => [call.path, call.arg])).toEqual([
      [PRESET_ROUTES.delete, { id: "a" }],
      [PRESET_ROUTES.restore, { id: "a", seq: 3 }],
      [PRESET_ROUTES.templates, {}],
    ]);
    expect(fake.refreshes()).toBe(3);
  });

  it("reads the templates answer of the host: made and skipped names", async () => {
    const fake = fakeShell(() =>
      Promise.resolve({ presets: [], created: ["A"], skipped: ["B", "C"] }),
    );
    expect(await fake.actions.addTemplates()).toEqual({ created: ["A"], skipped: ["B", "C"] });
    const malformed = fakeShell(() => Promise.resolve({ created: "A" }));
    expect(await malformed.actions.addTemplates()).toBeNull();
  });

  it("decides once at a time per proposal and reads again afterwards", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const fake = fakeShell(() => promise);
    const first = fake.actions.decide("p1", "accept");
    // A second click while the first is out sends nothing.
    expect(await fake.actions.decide("p1", "reject")).toBe(false);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      path: PRESET_ROUTES.decide,
      arg: { id: "p1", decision: "accept" },
    });
    resolve({ proposal: PROPOSAL, preset: null });
    expect(await first).toBe(true);
    expect(fake.refreshes()).toBe(1);
    // Once settled, the proposal can be sent again (the route answers a decided one as it is).
    const again = fakeShell(() => Promise.resolve({ proposal: PROPOSAL, preset: null }));
    expect(await again.actions.decide("p1", "reject")).toBe(true);
  });

  it("sends busy and unknown_proposal to the toast and still reads again", async () => {
    for (const code of ["busy", "unknown_proposal"]) {
      const fake = fakeShell(() => Promise.reject(refusal(code)));
      expect(await fake.actions.decide("p1", "accept")).toBe(false);
      expect(fake.failures).toHaveLength(1);
      expect(fake.refreshes()).toBe(1);
    }
  });
});
