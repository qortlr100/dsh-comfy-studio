import type { ProjectRecord } from "@cs/project/types";
import type { RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createLibraryActions } from "./actions.ts";
import type { LibraryShell } from "./actions.ts";
import { strings } from "./strings.ts";

function isRecordId(value: string): value is ProjectRecord["id"] {
  return value !== "";
}

function recordOf(id: string): ProjectRecord {
  if (!isRecordId(id)) throw new Error("empty id");
  return {
    id,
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
}

const INFO = {
  id: "s1",
  kind: "workflow",
  name: "Shared",
  summary: "",
  rev: 2,
  blob_count: 0,
  created_at: "",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function fakeShell(
  options: {
    gets?: Record<string, unknown>;
    posts?: Record<string, unknown>;
    failRun?: unknown;
  } = {},
) {
  const runs: RunCall[] = [];
  const gets: { path: string; query: unknown }[] = [];
  const posts: { path: string; body: unknown }[] = [];
  const notices: string[] = [];
  const failures: unknown[] = [];
  const shell: LibraryShell = {
    project: {
      getSnapshot: () => ({
        projectId: "p",
        sessionId: null,
        phase: "ready",
        state: null,
        error: null,
        revision: 1,
      }),
      subscribe: () => () => undefined,
    },
    api: {
      run(call) {
        runs.push(call);
        return options.failRun === undefined
          ? Promise.resolve(recordOf("rec1"))
          : Promise.reject(options.failRun);
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.reject(new Error("unused")),
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
      upload: () => Promise.reject(new Error("unused")),
    },
    globalApi: {
      get(path, query) {
        gets.push({ path, query });
        const answer = options.gets?.[path];
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      post(path, body) {
        posts.push({ path, body });
        const answer = options.posts?.[path];
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    reportNotice: (message) => {
      notices.push(message);
    },
  };
  return { shell, runs, gets, posts, notices, failures };
}

describe("routes", () => {
  it("list asks for the kind and parses the answer", async () => {
    const { shell, gets } = fakeShell({ gets: { "/api/cs/library": { items: [INFO] } } });
    const result = await createLibraryActions(shell).list("workflow");
    expect(gets[0]).toEqual({ path: "/api/cs/library", query: { kind: "workflow" } });
    expect(result.ok && result.value.map((item) => item.id)).toEqual(["s1"]);
  });

  it("list answers a sentence when the route refuses or answers nonsense", async () => {
    const refusal = Object.assign(new Error("English"), { code: "invalid_params" });
    const first = fakeShell({ gets: { "/api/cs/library": refusal } });
    await expect(createLibraryActions(first.shell).list("style")).resolves.toEqual({
      ok: false,
      message: strings.failures.codes.invalid_params,
    });
    const second = fakeShell({ gets: { "/api/cs/library": 5 } });
    await expect(createLibraryActions(second.shell).list("style")).resolves.toEqual({
      ok: false,
      message: strings.failures.unreadable,
    });
  });

  it("publish sends the project and item, adds the shared id for an update, and tells the user", async () => {
    const { shell, posts, notices } = fakeShell({
      posts: { "/api/cs/library/publish": { item: INFO } },
    });
    const { publish } = createLibraryActions(shell);
    const item = { id: "w1", name: "W", sharedId: null, sharedRev: null };
    await publish("workflow", "p", item);
    await publish("workflow", "p", item, { sharedId: "s1" });
    expect(posts.map((call) => call.body)).toEqual([
      { kind: "workflow", project: "p", item: "w1" },
      { kind: "workflow", project: "p", item: "w1", id: "s1" },
    ]);
    expect(notices).toEqual([
      strings.notices.published("Shared"),
      strings.notices.updated("Shared"),
    ]);
  });

  it("rename and remove post their bodies", async () => {
    const { shell, posts } = fakeShell({ posts: { "/api/cs/library/rename": { item: INFO } } });
    const actions = createLibraryActions(shell);
    await actions.rename("s1", "New");
    await actions.remove("s1", "Shared");
    expect(posts).toEqual([
      { path: "/api/cs/library/rename", body: { id: "s1", name: "New" } },
      { path: "/api/cs/library/delete", body: { id: "s1" } },
    ]);
  });
});

describe("operations", () => {
  const info = { ...INFO, kind: "workflow" as const };

  it("importShared runs the kind's operation and answers the new id", async () => {
    const { shell, runs } = fakeShell();
    await expect(createLibraryActions(shell).importShared("character", info)).resolves.toBe("rec1");
    expect(runs[0]).toMatchObject({ operation: "char.import_shared", params: { shared_id: "s1" } });
  });

  it("syncShared names the project item under the kind's param", async () => {
    const { shell, runs } = fakeShell();
    const item = { id: "w1", name: "W", sharedId: "s1", sharedRev: 1 };
    await expect(createLibraryActions(shell).syncShared("workflow", item, info)).resolves.toBe(
      true,
    );
    expect(runs[0]).toMatchObject({
      operation: "workflow.sync_shared",
      params: { workflow: "w1" },
    });
  });

  it("a refused run goes to the toast and answers null or false", async () => {
    const failure = new Error("refused");
    const { shell, failures } = fakeShell({ failRun: failure });
    const actions = createLibraryActions(shell);
    await expect(actions.importShared("workflow", info)).resolves.toBeNull();
    await expect(
      actions.syncShared("workflow", { id: "w1", name: "W", sharedId: "s1", sharedRev: 1 }, info),
    ).resolves.toBe(false);
    expect(failures).toEqual([failure, failure]);
  });
});
