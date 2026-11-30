// Tests of the workflow actions on a hand-made shell face.

import type { ProjectRecord } from "@cs/project/types";
import type { ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createWorkflowActions } from "./actions.ts";
import type { WorkflowShell } from "./actions.ts";
import type { RunRequest, WorkflowEntry } from "./contract.ts";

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
  failures: unknown[];
  open(projectId: string | null): void;
}

function fakeShell(
  options: {
    fail?: boolean;
    problems?: string[];
    staged?: unknown;
    answer?: unknown;
    /** Switch to this project while the check is out. */
    leaveDuringCheck?: string;
    /** Switch to this project while the upload is out. */
    leaveDuringUpload?: string;
  } = {},
): Fake {
  const runs: RunCall[] = [];
  const checks: RunCall[] = [];
  const uploads: Fake["uploads"] = [];
  const gets: Fake["gets"] = [];
  const failures: unknown[] = [];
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
          : Promise.resolve(emptyRecord);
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
        return Promise.resolve(options.answer);
      },
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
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
  };
  return {
    shell,
    runs,
    checks,
    uploads,
    gets,
    failures,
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

  it("reports a refused run and answers null", async () => {
    const fake = fakeShell({ fail: true });
    expect(await createWorkflowActions(fake.shell).startRun(request)).toBeNull();
    expect(fake.failures).toHaveLength(1);
  });
});
