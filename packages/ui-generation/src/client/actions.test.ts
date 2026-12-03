import type { ProjectRecord } from "@cs/project/types";
import type { ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createGenerationActions } from "./actions.ts";
import type { GenerationShell } from "./actions.ts";

function isRecordId(text: string): text is ProjectRecord["id"] {
  return text !== "";
}

function recordIdOf(value: string): ProjectRecord["id"] {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

/** A hand-made shell face that records what the actions call. */
function fakeShell(
  options: {
    problems?: string[];
    fail?: boolean;
    switchDuringCheck?: boolean;
    /** Calls of `run` and `cancelRecord` wait for this promise, so a test resolves them by hand. */
    gate?: Promise<unknown>;
  } = {},
) {
  const runs: RunCall[] = [];
  const checks: RunCall[] = [];
  const cancelled: string[] = [];
  const failures: unknown[] = [];
  const cites: Array<{ kind: string; id: string; label: string }> = [];
  const opened: Array<{ viewId: string; target?: Readonly<Record<string, unknown>> }> = [];
  let projectId: string | null = "p";
  const feed = (): ProjectFeed => ({
    projectId,
    sessionId: null,
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  });
  const answer: ProjectRecord = {
    id: recordIdOf("new"),
    parents: [],
    kind: "operation",
    component: "gen",
    operation: "gen.run",
    operation_version: "1",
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
    status: "pending",
    created_at: "2026-01-01T00:00:00.000Z",
  };
  const shell: GenerationShell = {
    project: { getSnapshot: feed, subscribe: () => () => undefined },
    api: {
      run(call) {
        runs.push(call);
        if (options.gate !== undefined) return options.gate.then(() => answer);
        return options.fail === true
          ? Promise.reject(new Error("refused"))
          : Promise.resolve(answer);
      },
      check(call) {
        checks.push(call);
        // The user opens another project while the check is out.
        if (options.switchDuringCheck === true) projectId = "other";
        return Promise.resolve(options.problems ?? []);
      },
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord(record) {
        cancelled.push(record);
        return options.gate === undefined
          ? Promise.resolve(answer)
          : options.gate.then(() => answer);
      },
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.reject(new Error("unused")),
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
      upload: () => Promise.reject(new Error("unused")),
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
    cancelled,
    failures,
    cites,
    opened,
    /** Make the shell's feed report another open project. */
    open: (id: string | null) => {
      projectId = id;
    },
  };
}

describe("review", () => {
  it("makes one asset.review call for all the assets, and none for no asset", async () => {
    const { shell, runs } = fakeShell();
    const { review } = createGenerationActions(shell);
    expect(await review([], "adopted")).toBe(true);
    expect(runs).toEqual([]);
    expect(await review(["a", "b"], "held")).toBe(true);
    expect(runs).toEqual([
      {
        operation: "asset.review",
        params: { review: "held" },
        inputs: [
          { role: "asset", ref: "a" },
          { role: "asset", ref: "b" },
        ],
        intent: expect.any(String),
      },
    ]);
  });

  it("reports a refusal and resolves false", async () => {
    const { shell, failures } = fakeShell({ fail: true });
    expect(await createGenerationActions(shell).review(["a"], "adopted")).toBe(false);
    expect(failures).toHaveLength(1);
  });
});

describe("cancel", () => {
  it("cancels the record", async () => {
    const { shell, cancelled } = fakeShell();
    expect(await createGenerationActions(shell).cancel("r1")).toBe(true);
    expect(cancelled).toEqual(["r1"]);
  });

  it("sends one stop per record while it is out, and again once it answered", async () => {
    const gate = Promise.withResolvers<void>();
    const { shell, cancelled, failures } = fakeShell({ gate: gate.promise });
    const { cancel } = createGenerationActions(shell);
    const first = cancel("r1");
    expect(await cancel("r1")).toBe(false);
    const other = cancel("r2");
    expect(cancelled).toEqual(["r1", "r2"]);
    gate.resolve();
    expect(await first).toBe(true);
    expect(await other).toBe(true);
    expect(failures).toEqual([]);
    expect(await cancel("r1")).toBe(true);
    expect(cancelled).toEqual(["r1", "r2", "r1"]);
  });
});

describe("review in flight", () => {
  it("drops a review that names an asset already in a review that is out, quietly", async () => {
    const gate = Promise.withResolvers<void>();
    const { shell, runs, failures } = fakeShell({ gate: gate.promise });
    const { review } = createGenerationActions(shell);
    const all = review(["a", "b"], "adopted");
    expect(await review(["a"], "adopted")).toBe(false);
    expect(await review(["b", "c"], "held")).toBe(false);
    const free = review(["c"], "held");
    expect(runs).toHaveLength(2);
    gate.resolve();
    expect(await all).toBe(true);
    expect(await free).toBe(true);
    expect(failures).toEqual([]);
    expect(await review(["a"], "held")).toBe(true);
    expect(runs).toHaveLength(3);
  });

  it("frees the assets when the review is refused, and does not mix projects", async () => {
    const gate = Promise.withResolvers<void>();
    const { shell, runs, open } = fakeShell({ gate: gate.promise });
    const { review } = createGenerationActions(shell);
    const here = review(["a"], "adopted");
    open("other");
    // The same asset id in another project is another asset.
    const there = review(["a"], "adopted");
    expect(runs).toHaveLength(2);
    gate.resolve();
    expect(await here).toBe(true);
    expect(await there).toBe(true);

    const refused = fakeShell({ fail: true });
    const again = createGenerationActions(refused.shell);
    expect(await again.review(["a"], "adopted")).toBe(false);
    expect(await again.review(["a"], "adopted")).toBe(false);
    expect(refused.runs).toHaveLength(2);
  });
});

describe("rerun", () => {
  const call = {
    params: { workflow: "w1", values: { "1.text": "x" }, count: 2 },
    inputs: [{ role: "media", ref: "m1" }],
  };

  it("checks, then runs gen.run with the same params and inputs, and answers the new record", async () => {
    const { shell, runs, checks } = fakeShell();
    const result = await createGenerationActions(shell).rerun(call);
    expect(result).toEqual({ ok: true, record: "new" });
    expect(checks).toHaveLength(1);
    expect(runs).toEqual([
      {
        operation: "gen.run",
        params: call.params,
        inputs: call.inputs,
        intent: expect.any(String),
      },
    ]);
  });

  it("does not run when the check gives problems, and hands them back", async () => {
    const { shell, runs } = fakeShell({ problems: ["The graph has no nodes."] });
    const result = await createGenerationActions(shell).rerun(call);
    expect(result).toEqual({ ok: false, problems: ["The graph has no nodes."] });
    expect(runs).toEqual([]);
  });

  it("does not run in another project than the one the gesture was made in", async () => {
    const { shell, runs } = fakeShell({ switchDuringCheck: true });
    expect(await createGenerationActions(shell).rerun(call)).toEqual({ ok: false, problems: [] });
    expect(runs).toEqual([]);
  });

  it("reports a refused run and answers no problems", async () => {
    const { shell, failures } = fakeShell({ fail: true });
    expect(await createGenerationActions(shell).rerun(call)).toEqual({ ok: false, problems: [] });
    expect(failures).toHaveLength(1);
  });

  it("cites a batch and jumps to gallery outputs or source workflow", () => {
    const { shell, cites, opened } = fakeShell();
    const actions = createGenerationActions(shell);
    actions.cite("b1", "Batch #1");
    actions.openAsset("a1");
    actions.openWorkflow("w1");
    expect(cites).toEqual([{ kind: "record", id: "b1", label: "Batch #1" }]);
    expect(opened).toEqual([
      { viewId: "cs-gallery", target: { assetId: "a1" } },
      { viewId: "cs-workflow", target: { workflowId: "w1" } },
    ]);
  });
});

describe("start", () => {
  it("checks first, then runs speech.synthesize with the params, and resolves with the record", async () => {
    const { shell, checks, runs } = fakeShell();
    const result = await createGenerationActions(shell).start({
      kind: "speech",
      params: { text: "hi", voice: "alloy" },
      inputs: [],
    });
    expect(result).toEqual({ ok: true, record: "new" });
    expect(checks).toHaveLength(1);
    expect(runs).toEqual([
      {
        operation: "speech.synthesize",
        params: { text: "hi", voice: "alloy" },
        inputs: [],
        intent: expect.any(String),
      },
    ]);
  });

  it("runs image.generate with its inputs, and sends nothing when the check refuses", async () => {
    const ok = fakeShell();
    await createGenerationActions(ok.shell).start({
      kind: "image",
      params: { prompt: "a fox" },
      inputs: [{ role: "images", ref: "a1" }],
    });
    expect(ok.runs[0]).toMatchObject({
      operation: "image.generate",
      inputs: [{ role: "images", ref: "a1" }],
    });
    const refused = fakeShell({ problems: ["The prompt is empty."] });
    const result = await createGenerationActions(refused.shell).start({
      kind: "image",
      params: { prompt: "" },
      inputs: [],
    });
    expect(result).toEqual({ ok: false, problems: ["The prompt is empty."] });
    expect(refused.runs).toEqual([]);
  });

  it("reports a failed run and resolves with no sentences", async () => {
    const { shell, failures } = fakeShell({ fail: true });
    const result = await createGenerationActions(shell).start({
      kind: "speech",
      params: { text: "hi", voice: "v" },
      inputs: [],
    });
    expect(result).toEqual({ ok: false, problems: [] });
    expect(failures).toHaveLength(1);
  });
});
