// Tests of the workflow actions on a hand-made shell face.

import type { ProjectRecord } from "@cs/project/types";
import type { ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createWorkflowActions } from "./actions.ts";
import type { WorkflowShell } from "./actions.ts";
import type { RunRequest, WorkflowEntry } from "./contract.ts";
import { declareErrorSentence } from "./strings.ts";

function isRecordId(value: string): value is ProjectRecord["id"] {
  return value !== "";
}
function recordIdOf(value: string): ProjectRecord["id"] {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

const emptyRecord: ProjectRecord = {
  id: recordIdOf("rec-1"),
  parents: [],
  kind: "operation",
  component: "workflow",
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

interface Fake {
  shell: WorkflowShell;
  runs: RunCall[];
  checks: RunCall[];
  uploads: { path: string; query: Readonly<Record<string, string | undefined>> }[];
  gets: { path: string; query: Readonly<Record<string, string | undefined>> | undefined }[];
  posts: { path: string; body: unknown }[];
  failures: unknown[];
  cites: Array<{ kind: string; id: string; label: string }>;
  opened: Array<{ viewId: string; target?: Readonly<Record<string, unknown>> }>;
  open(projectId: string | null): void;
}

function fakeShell(
  options: {
    fail?: boolean;
    problems?: string[];
    staged?: unknown;
    answer?: unknown;
    /** `get` rejects with this. */
    getFails?: Error;
    /** `post` rejects with this. */
    postFails?: Error;
    /** Switch to this project while the check is out. */
    leaveDuringCheck?: string;
    /** Switch to this project while the upload is out. */
    leaveDuringUpload?: string;
    /** The report of the record `run` answers with. */
    report?: Record<string, unknown>;
  } = {},
): Fake {
  const runs: RunCall[] = [];
  const checks: RunCall[] = [];
  const uploads: Fake["uploads"] = [];
  const gets: Fake["gets"] = [];
  const posts: Fake["posts"] = [];
  const failures: unknown[] = [];
  const cites: Fake["cites"] = [];
  const opened: Fake["opened"] = [];
  let feed: ProjectFeed = {
    projectId: "p",
    sessionId: "s",
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  const shell: WorkflowShell = {
    project: { getSnapshot: () => feed, subscribe: () => () => undefined },
    api: {
      run(call) {
        runs.push(call);
        return options.fail === true
          ? Promise.reject(new Error("refused"))
          : Promise.resolve(
              options.report === undefined
                ? emptyRecord
                : { ...emptyRecord, report: options.report },
            );
      },
      check(call) {
        checks.push(call);
        if (options.leaveDuringCheck !== undefined) {
          feed = { ...feed, projectId: options.leaveDuringCheck };
        }
        return Promise.resolve(options.problems ?? []);
      },
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get(path, query) {
        gets.push({ path, query });
        return options.getFails === undefined
          ? Promise.resolve(options.answer)
          : Promise.reject(options.getFails);
      },
      text: () => Promise.reject(new Error("unused")),
      post(path, body) {
        posts.push({ path, body });
        return options.postFails === undefined
          ? Promise.resolve({ ok: true })
          : Promise.reject(options.postFails);
      },
      upload(path, query) {
        uploads.push({ path, query });
        if (options.leaveDuringUpload !== undefined) {
          feed = { ...feed, projectId: options.leaveDuringUpload };
        }
        return Promise.resolve("staged" in options ? options.staged : { asset: "blob-1" });
      },
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    cite: (citation) => {
      cites.push(citation);
    },
    openView: (viewId, target) => {
      opened.push({ viewId, target });
    },
  };
  return {
    shell,
    runs,
    checks,
    uploads,
    gets,
    posts,
    failures,
    cites,
    opened,
    open: (projectId) => {
      feed = { ...feed, projectId };
    },
  };
}

const entry: WorkflowEntry = {
  id: "w1",
  name: "Fox",
  description: "",
  nodes: 3,
  fields: [],
  parentId: null,
  parentName: null,
  target: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const request: RunRequest = { params: { workflow: "w1", count: 1 }, inputs: [], name: "Fox" };

describe("createWorkflowActions", () => {
  it("stages a file naming the project, then creates the workflow from it", async () => {
    const fake = fakeShell();
    const file = new File(["{}"], "fox.json", { type: "application/json" });
    expect(await createWorkflowActions(fake.shell).importFile(file)).toBe("rec-1");
    expect(fake.uploads).toEqual([
      {
        path: "/api/cs/asset/stage",
        query: { project: "p", session: "s", name: "fox.json", mime: "application/json" },
      },
    ]);
    expect(fake.runs).toEqual([
      {
        operation: "workflow.create",
        params: {},
        inputs: [{ role: "file", ref: "blob-1" }],
        intent: expect.stringContaining("fox.json"),
      },
    ]);
  });

  it("does not create a workflow when the upload answer names no asset", async () => {
    const fake = fakeShell({ staged: {} });
    const file = new File(["{}"], "fox.json");
    expect(await createWorkflowActions(fake.shell).importFile(file)).toBeNull();
    expect(fake.runs).toEqual([]);
    expect(fake.failures).toHaveLength(1);
  });

  it("stops an import when the user left the project during the upload", async () => {
    const fake = fakeShell({ leaveDuringUpload: "other" });
    const file = new File(["{}"], "fox.json");
    expect(await createWorkflowActions(fake.shell).importFile(file)).toBeNull();
    expect(fake.runs).toEqual([]);
  });

  it("sends only what changed in an update", async () => {
    const fake = fakeShell();
    const actions = createWorkflowActions(fake.shell);
    expect(await actions.update(entry, { name: "Fox 2" })).toEqual({
      record: "rec-1",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await actions.update(entry, { target: null });
    await actions.update(entry, { target: { provider: "fake", target: "one" } });
    expect(fake.runs.map((call) => call.params)).toEqual([
      { workflow: "w1", name: "Fox 2" },
      { workflow: "w1", target: null },
      { workflow: "w1", target: { provider: "fake", target: "one" } },
    ]);
  });

  it("reports a failed update and answers null", async () => {
    const fake = fakeShell({ fail: true });
    expect(await createWorkflowActions(fake.shell).update(entry, { name: "x" })).toBeNull();
    expect(fake.failures).toHaveLength(1);
  });

  it("deletes and copies by the operation's params", async () => {
    const fake = fakeShell();
    const actions = createWorkflowActions(fake.shell);
    expect(await actions.remove(entry)).toBe(true);
    expect(await actions.copyFrom("q", "w9", "Other")).toBe("rec-1");
    expect(fake.runs.map((call) => [call.operation, call.params])).toEqual([
      ["workflow.delete", { workflow: "w1" }],
      ["workflow.copy", { project: "q", workflow: "w9" }],
    ]);
  });

  it("lists the other projects and their workflows, guarding the answers", async () => {
    const fake = fakeShell({
      answer: [
        { id: "p", title: "Mine" },
        { id: "q", title: "Other" },
      ],
    });
    expect(await createWorkflowActions(fake.shell).projects()).toEqual([
      { id: "q", title: "Other" },
    ]);
    const bad = fakeShell({ answer: { not: "a list" } });
    expect(await createWorkflowActions(bad.shell).projects()).toBeNull();
    expect(bad.failures).toHaveLength(1);

    const state = fakeShell({
      answer: {
        components: {
          workflow: {
            items: { w9: { id: "w9", name: "B", nodes: 2, fields: [{}], description: "" } },
          },
        },
      },
    });
    expect(await createWorkflowActions(state.shell).workflowsOf("q")).toEqual([
      { id: "w9", name: "B", summary: "노드 2 · 필드 1" },
    ]);
    expect(state.gets).toEqual([{ path: "/api/cs/state", query: { project: "q" } }]);
  });

  it("runs after a check that found nothing", async () => {
    const fake = fakeShell();
    const outcome = await createWorkflowActions(fake.shell).startRun(request);
    expect(outcome).toEqual({ kind: "started", run: { record: "rec-1", name: "Fox" } });
    expect(fake.checks).toHaveLength(1);
    expect(fake.runs).toEqual([
      {
        operation: "gen.run",
        params: { workflow: "w1", count: 1 },
        inputs: [],
        intent: expect.stringContaining("Fox"),
      },
    ]);
  });

  it("sends nothing when the check found problems", async () => {
    const fake = fakeShell({ problems: ["too many"] });
    const outcome = await createWorkflowActions(fake.shell).startRun(request);
    expect(outcome).toEqual({ kind: "refused", problems: ["too many"] });
    expect(fake.runs).toEqual([]);
  });

  it("stops when the user left the project between the check and the run", async () => {
    const fake = fakeShell({ leaveDuringCheck: "other" });
    expect(await createWorkflowActions(fake.shell).startRun(request)).toBeNull();
    expect(fake.runs).toEqual([]);
  });

  it("reads the three lookup routes with the open project and the place, and parses the answers", async () => {
    const readiness = fakeShell({
      answer: {
        target: { provider: "comfy", target: "one" },
        ok: true,
        ready: true,
        missing_nodes: [],
        missing_models: [],
        unverifiable: [],
        warnings: [],
        families: [],
      },
    });
    const read = await createWorkflowActions(readiness.shell).readiness("w1", {
      provider: "comfy",
      target: "one",
    });
    expect(read.ok && "ready" in read.value && read.value.ready).toBe(true);
    expect(readiness.gets).toEqual([
      {
        path: "/api/cs/workflow/readiness",
        query: { project: "p", workflow: "w1", provider: "comfy", target: "one" },
      },
    ]);

    const runs = fakeShell({ answer: { supported: false, target: null, message: "none" } });
    await createWorkflowActions(runs.shell).serverRuns(null);
    expect(runs.gets).toEqual([{ path: "/api/cs/workflow/server-runs", query: { project: "p" } }]);

    const candidates = fakeShell({ answer: { catalog: false, candidates: [] } });
    expect(await createWorkflowActions(candidates.shell).candidates("w1")).toEqual({
      ok: true,
      value: { catalog: false, candidates: [] },
    });
    expect(candidates.gets).toEqual([
      { path: "/api/cs/workflow/candidates", query: { project: "p", workflow: "w1" } },
    ]);
  });

  it("posts a family declaration with the project and the answer's place, and says a refusal in Korean", async () => {
    const fake = fakeShell();
    const actions = createWorkflowActions(fake.shell);
    const declaration = {
      target: { provider: "comfy", target: "one" },
      folder: "checkpoints",
      file: "a.safetensors",
      family: "sdxl",
    };
    expect(await actions.declareFamily(declaration)).toEqual({ kind: "done" });
    expect(fake.posts).toEqual([
      {
        path: "/api/cs/workflow/model-family",
        body: {
          project: "p",
          provider: "comfy",
          target: "one",
          folder: "checkpoints",
          file: "a.safetensors",
          family: "sdxl",
        },
      },
    ]);
    const refused = fakeShell({
      postFails: Object.assign(new Error("english"), { status: 409, code: "not_declarable" }),
    });
    expect(await createWorkflowActions(refused.shell).declareFamily(declaration)).toEqual({
      kind: "failed",
      message: declareErrorSentence("not_declarable"),
    });
    const network = fakeShell({ postFails: new TypeError("Failed to fetch") });
    expect(await createWorkflowActions(network.shell).declareFamily(declaration)).toEqual({
      kind: "failed",
      message: declareErrorSentence(null),
    });
    for (const code of ["invalid_params", "unknown_project", "not_declarable", "declare_failed"]) {
      expect(declareErrorSentence(code)).not.toBe(declareErrorSentence("nope"));
      expect(declareErrorSentence(code)).toMatch(/[가-힣]/);
    }
    expect(refused.failures).toEqual([]);
    fake.open(null);
    expect(await actions.declareFamily(declaration)).toMatchObject({ kind: "failed" });
  });

  it("answers a failed read quietly: no toast, no sentence for a host without the route", async () => {
    const missing = fakeShell({
      getFails: Object.assign(new Error("not found"), { status: 404 }),
    });
    const actions = createWorkflowActions(missing.shell);
    expect(await actions.candidates("w1")).toEqual({ ok: false, message: null });
    const refused = fakeShell({ getFails: Object.assign(new Error("bad"), { status: 400 }) });
    expect(await createWorkflowActions(refused.shell).serverRuns(null)).toEqual({
      ok: false,
      message: "bad",
    });
    const odd = fakeShell({ answer: { surprise: true } });
    expect(await createWorkflowActions(odd.shell).readiness("w1", null)).toEqual({
      ok: false,
      message: null,
    });
    expect(missing.failures).toEqual([]);
    expect(refused.failures).toEqual([]);
    expect(odd.failures).toEqual([]);
  });

  it("imports a server's run as the user through the operation", async () => {
    const fake = fakeShell();
    const params = { target: { provider: "comfy", target: "one" }, run: "abcdef123456" };
    expect(await createWorkflowActions(fake.shell).importRun(params)).toBe("rec-1");
    expect(fake.runs).toEqual([
      {
        operation: "workflow.import_run",
        params,
        intent: expect.stringContaining("abcdef12"),
      },
    ]);
    const failing = fakeShell({ fail: true });
    expect(await createWorkflowActions(failing.shell).importRun({ run: "r" })).toBeNull();
    expect(failing.failures).toHaveLength(1);
  });

  it("imports a saved workflow and hands back its conversion notes", async () => {
    const fake = fakeShell({ report: { path: "a/b.json", notes: ["Filled a seed.", ""] } });
    const params = { target: { provider: "comfy", target: "one" }, path: "a/b.json" };
    expect(await createWorkflowActions(fake.shell).importSaved(params)).toEqual({
      kind: "done",
      id: "rec-1",
      notes: ["Filled a seed."],
    });
    expect(fake.runs).toEqual([
      {
        operation: "workflow.import_saved",
        params,
        intent: expect.stringContaining("b"),
      },
    ]);
    const plain = fakeShell();
    expect(await createWorkflowActions(plain.shell).importSaved({ path: "x.json" })).toEqual({
      kind: "done",
      id: "rec-1",
      notes: [],
    });
  });

  it("answers a refused saved import as a sentence, not a toast", async () => {
    const failing = fakeShell({ fail: true });
    expect(await createWorkflowActions(failing.shell).importSaved({ path: "x.json" })).toEqual({
      kind: "failed",
      message: "refused",
    });
    expect(failing.failures).toEqual([]);
  });

  it("reads the server's saved workflows through the route", async () => {
    const target = { provider: "comfy", target: "one" };
    const fake = fakeShell({
      answer: { supported: true, ok: true, target, total: 1, workflows: [{ path: "a.json" }] },
    });
    const result = await createWorkflowActions(fake.shell).serverSaved(target);
    expect(result).toEqual({
      ok: true,
      value: {
        supported: true,
        ok: true,
        target,
        total: 1,
        workflows: [{ path: "a.json", modified_at: null, bytes: null }],
      },
    });
    expect(fake.gets[0]).toEqual({
      path: "/api/cs/workflow/server-saved",
      query: { project: "p", provider: "comfy", target: "one" },
    });
  });

  it("reports a refused run and answers null", async () => {
    const fake = fakeShell({ fail: true });
    expect(await createWorkflowActions(fake.shell).startRun(request)).toBeNull();
    expect(fake.failures).toHaveLength(1);
  });

  it("cites a workflow and jumps to its started batch", () => {
    const fake = fakeShell();
    const actions = createWorkflowActions(fake.shell);
    actions.cite("w1", "Fox");
    actions.openBatch("rec-1");
    expect(fake.cites).toEqual([{ kind: "workflow", id: "w1", label: "Fox" }]);
    expect(fake.opened).toEqual([{ viewId: "cs-generation", target: { recordId: "rec-1" } }]);
  });
});
