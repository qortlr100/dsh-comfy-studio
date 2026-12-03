import type { ProjectRecord } from "@cs/project/types";
import type { CitationInput, ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createReferenceActions, type ReferenceShell } from "./actions.ts";
import { KINDS } from "./kinds.ts";
import type { KindDescriptor } from "./kinds.ts";

/** The character actions, as the cases below were first written for. */
function createCharacterActions(shell: ReferenceShell) {
  return createReferenceActions(shell, KINDS.character);
}

function isRecordId(value: string): value is ProjectRecord["id"] {
  return value !== "";
}
function recordIdOf(value: string): ProjectRecord["id"] {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

function recordOf(id: string): ProjectRecord {
  return {
    id: recordIdOf(id),
    parents: [],
    kind: "operation",
    component: "char",
    operation: null,
    operation_version: null,
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status: "done",
    created_at: "2026-01-01T00:00:00.000Z",
  };
}

/** A hand-made shell face that records what the actions call. */
function fakeShell(
  options: { failRun?: (call: RunCall) => unknown; answers?: Record<string, unknown> } = {},
) {
  const runs: RunCall[] = [];
  const gets: { path: string; query: Readonly<Record<string, string | undefined>> | undefined }[] =
    [];
  const cited: CitationInput[] = [];
  const failures: unknown[] = [];
  let feed: ProjectFeed = {
    projectId: "p",
    sessionId: null,
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  /** When set, each accepted run is followed by the user opening this project (null: going home). */
  let openAfterRunId: string | null | undefined;
  const shell: ReferenceShell = {
    project: { getSnapshot: () => feed, subscribe: () => () => undefined },
    api: {
      run(call) {
        runs.push(call);
        const failure = options.failRun?.(call);
        if (failure !== undefined) return Promise.reject(failure);
        if (openAfterRunId !== undefined) feed = { ...feed, projectId: openAfterRunId };
        return Promise.resolve(recordOf(`rec${String(runs.length)}`));
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get(path, query) {
        gets.push({ path, query });
        return Promise.resolve(options.answers?.[path]);
      },
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
      upload: () => Promise.reject(new Error("unused")),
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    cite: (citation) => {
      cited.push(citation);
    },
  };
  const openAfterRun = (projectId: string | null): void => {
    openAfterRunId = projectId;
  };
  return { shell, runs, gets, cited, failures, openAfterRun };
}

describe("profile and portrait", () => {
  it("create sends the name, adds the summary only when there is one, and answers the new id", async () => {
    const { shell, runs } = fakeShell();
    const { create } = createCharacterActions(shell);
    await expect(create("Ann", "")).resolves.toBe("rec1");
    await expect(create("Bob", "a baker")).resolves.toBe("rec2");
    expect(runs.map((call) => call.params)).toEqual([
      { name: "Ann" },
      { name: "Bob", summary: "a baker" },
    ]);
    expect(runs[0]?.operation).toBe("char.create");
  });

  it("saveProfile sends one char.update with the changes only", async () => {
    const { shell, runs } = fakeShell();
    const { saveProfile } = createCharacterActions(shell);
    await expect(saveProfile("c1", "Ann", { notes: "x", prompt_tags: ["a"] })).resolves.toEqual(
      expect.any(String),
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      operation: "char.update",
      params: { character: "c1", changes: { notes: "x", prompt_tags: ["a"] } },
    });
  });

  it("setPortrait names the asset as the portrait input and clearPortrait asks to clear", async () => {
    const { shell, runs } = fakeShell();
    const actions = createCharacterActions(shell);
    await actions.setPortrait("c1", "Ann", "asset1");
    await actions.clearPortrait("c1", "Ann");
    expect(runs[0]).toMatchObject({
      params: { character: "c1" },
      inputs: [{ role: "portrait", ref: "asset1" }],
    });
    expect(runs[1]).toMatchObject({ params: { character: "c1", clear_portrait: true } });
    expect(runs[1]?.inputs).toBeUndefined();
  });
});

describe("references and roles", () => {
  it("addReferences sends the role and the note, 12 images to a call", async () => {
    const { shell, runs } = fakeShell();
    const { addReferences } = createCharacterActions(shell);
    const assets = Array.from({ length: 13 }, (_, index) => `a${String(index)}`);
    await expect(addReferences("c1", "Ann", assets, "face", "")).resolves.toBe(true);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.inputs).toHaveLength(12);
    expect(runs[1]?.inputs).toEqual([{ role: "image", ref: "a12" }]);
    expect(runs[0]?.params).toEqual({ character: "c1", role: "face" });
    await addReferences("c1", "Ann", ["x"], "new role", "a note");
    expect(runs[2]?.params).toEqual({ character: "c1", role: "new role", note: "a note" });
  });

  it("removeReference and setReference name the image input", async () => {
    const { shell, runs } = fakeShell();
    const actions = createCharacterActions(shell);
    await actions.removeReference("c1", "Ann", "a1");
    await actions.setReference("c1", "Ann", "a1", { note: "" });
    await actions.setReference("c1", "Ann", "a1", { role: "body" });
    expect(runs.map((call) => [call.operation, call.params, call.inputs])).toEqual([
      ["char.remove_reference", { character: "c1" }, [{ role: "image", ref: "a1" }]],
      ["char.set_reference", { character: "c1", note: "" }, [{ role: "image", ref: "a1" }]],
      ["char.set_reference", { character: "c1", role: "body" }, [{ role: "image", ref: "a1" }]],
    ]);
  });

  it("setRoles keeps the keys of old roles and leaves new ones to the server", async () => {
    const { shell, runs } = fakeShell();
    const { setRoles } = createCharacterActions(shell);
    await setRoles([
      { key: "face", label: "얼굴" },
      { key: null, label: "옆모습" },
    ]);
    expect(runs[0]).toMatchObject({
      operation: "char.set_roles",
      params: { roles: [{ key: "face", label: "얼굴" }, { label: "옆모습" }] },
    });
  });
});

describe("copy, delete and the reads of other projects", () => {
  it("copy names the source project and character, and the new name only when given", async () => {
    const { shell, runs } = fakeShell();
    const { copy, remove } = createCharacterActions(shell);
    await expect(copy("p2", "c9", null)).resolves.toBe("rec1");
    await copy("p2", "c9", "Copy");
    await remove("c1", "Ann");
    expect(runs.map((call) => [call.operation, call.params])).toEqual([
      ["char.copy", { from_project: "p2", character: "c9" }],
      ["char.copy", { from_project: "p2", character: "c9", name: "Copy" }],
      ["char.delete", { character: "c1" }],
    ]);
  });

  it("projects lists the others and itemsOf reads a state", async () => {
    const { shell, gets } = fakeShell({
      answers: {
        "/api/cs/projects": [
          { id: "p", title: "Open" },
          { id: "p2", title: "Other" },
        ],
        "/api/cs/state": { components: { char: { items: { c1: { id: "c1", name: "Ann" } } } } },
      },
    });
    const actions = createCharacterActions(shell);
    await expect(actions.projects()).resolves.toEqual([{ id: "p2", title: "Other" }]);
    await expect(actions.itemsOf("p2")).resolves.toEqual([{ id: "c1", name: "Ann", summary: "" }]);
    expect(gets[1]).toEqual({ path: "/api/cs/state", query: { project: "p2" } });
  });

  it("reports a read that answers nonsense and resolves null", async () => {
    const { shell, failures } = fakeShell({ answers: { "/api/cs/projects": { nope: 1 } } });
    const actions = createCharacterActions(shell);
    await expect(actions.projects()).resolves.toBeNull();
    await expect(actions.itemsOf("p2")).resolves.toBeNull();
    expect(failures).toHaveLength(2);
  });
});

describe("failures", () => {
  it("a refused call is reported and resolves false or null, never rejects", async () => {
    const { shell, failures } = fakeShell({ failRun: () => new Error("refused") });
    const actions = createCharacterActions(shell);
    await expect(actions.create("Ann", "")).resolves.toBeNull();
    await expect(actions.saveProfile("c1", "Ann", { notes: "x" })).resolves.toBeNull();
    expect(failures).toHaveLength(2);
  });

  it("stops a gesture of several calls when another project is opened between them", async () => {
    const { shell, runs, openAfterRun } = fakeShell();
    openAfterRun("other");
    const { addReferences } = createCharacterActions(shell);
    const assets = Array.from({ length: 13 }, (_, index) => `a${String(index)}`);
    await expect(addReferences("c1", "Ann", assets, "face", "")).resolves.toBe(false);
    expect(runs).toHaveLength(1);
  });

  it("cites a character through the shell", () => {
    const { shell, cited } = fakeShell();
    createCharacterActions(shell).cite("c1", "서연");
    expect(cited).toEqual([{ kind: "character", id: "c1", label: "서연" }]);
  });
});

describe("locations and styles", () => {
  const cases: [KindDescriptor, string, string][] = [
    [KINDS.location, "loc", "location"],
    [KINDS.style, "style", "style"],
  ];

  it.each(cases)(
    "%s: every call names the item by the kind's own parameter",
    async (kind, prefix, param) => {
      const { shell, runs } = fakeShell();
      const actions = createReferenceActions(shell, kind);
      await actions.create("Roof", "");
      await actions.saveProfile("i1", "Roof", { summary: "top" });
      await actions.setPortrait("i1", "Roof", "a1");
      await actions.clearPortrait("i1", "Roof");
      await actions.remove("i1", "Roof");
      await actions.removeReference("i1", "Roof", "a1");
      await actions.setReference("i1", "Roof", "a1", { note: "n" });
      await actions.setRoles([{ key: null, label: "새 역할" }]);
      await actions.copy("p2", "i9", null);
      expect(runs.map((call) => [call.operation, call.params])).toEqual([
        [`${prefix}.create`, { name: "Roof" }],
        [`${prefix}.update`, { [param]: "i1", changes: { summary: "top" } }],
        [`${prefix}.update`, { [param]: "i1" }],
        [`${prefix}.update`, { [param]: "i1", clear_portrait: true }],
        [`${prefix}.delete`, { [param]: "i1" }],
        [`${prefix}.remove_reference`, { [param]: "i1" }],
        [`${prefix}.set_reference`, { [param]: "i1", note: "n" }],
        [`${prefix}.set_roles`, { roles: [{ label: "새 역할" }] }],
        [`${prefix}.copy`, { from_project: "p2", [param]: "i9" }],
      ]);
    },
  );

  it.each(cases)(
    "%s: chunks references by twelve and cites its own kind",
    async (kind, prefix, param) => {
      const { shell, runs, cited } = fakeShell();
      const actions = createReferenceActions(shell, kind);
      const assets = Array.from({ length: 13 }, (_, index) => `a${String(index)}`);
      await expect(actions.addReferences("i1", "Roof", assets, "wide", "")).resolves.toBe(true);
      expect(runs.map((call) => [call.operation, call.params, call.inputs?.length])).toEqual([
        [`${prefix}.add_references`, { [param]: "i1", role: "wide" }, 12],
        [`${prefix}.add_references`, { [param]: "i1", role: "wide" }, 1],
      ]);
      actions.cite("i1", "Roof");
      expect(cited).toEqual([{ kind: kind.citeKind, id: "i1", label: "Roof" }]);
      expect(kind.citeKind).toBe(param);
    },
  );

  it("reads another project's locations from its state", async () => {
    const { shell } = fakeShell({
      answers: {
        "/api/cs/state": {
          components: {
            char: { items: { c1: { id: "c1", name: "Ann" } } },
            loc: { items: { l1: { id: "l1", name: "Roof" } } },
          },
        },
      },
    });
    await expect(createReferenceActions(shell, KINDS.location).itemsOf("p2")).resolves.toEqual([
      { id: "l1", name: "Roof", summary: "" },
    ]);
  });
});
