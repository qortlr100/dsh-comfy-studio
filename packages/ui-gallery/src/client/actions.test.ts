import type { ProjectFeed, RunCall } from "@cs/ui-shell/service";
import type { ProjectRecord } from "@cs/project/types";
import { describe, expect, it, vi } from "vitest";
import { MAX_PARALLEL_UPLOADS, createGalleryActions, type GalleryShell } from "./actions.ts";

interface Deferred {
  resolve(): void;
  reject(error: unknown): void;
  readonly promise: Promise<unknown>;
}

function deferred(): Deferred {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  return {
    promise,
    reject,
    resolve: () => {
      resolve({});
    },
  };
}

interface UploadCall {
  path: string;
  query: Readonly<Record<string, string | undefined>>;
  body: Blob;
  settle: Deferred;
}

/** A hand-made shell face that records what the actions call. */
function fakeShell(options: { failRun?: (call: RunCall) => unknown } = {}) {
  const runs: RunCall[] = [];
  const uploads: UploadCall[] = [];
  const cancelled: string[] = [];
  const failures: unknown[] = [];
  const notices: string[] = [];
  const cites: Array<{ kind: string; id: string; label: string }> = [];
  const opened: Array<{ viewId: string; target?: Readonly<Record<string, unknown>> }> = [];
  let feed: ProjectFeed = {
    projectId: "p",
    sessionId: null,
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  const showChat = vi.fn<() => void>();
  const shell: GalleryShell = {
    project: { getSnapshot: () => feed, subscribe: () => () => undefined },
    api: {
      run(call) {
        runs.push(call);
        const failure = options.failRun?.(call);
        if (failure !== undefined) return Promise.reject(failure);
        // The actions never read the record the call answers.
        return Promise.resolve(emptyRecord);
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord(record) {
        cancelled.push(record);
        if (record === "bad") return Promise.reject(new Error("cannot cancel"));
        return Promise.resolve(emptyRecord);
      },
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.reject(new Error("unused")),
      text: () => Promise.reject(new Error("unused")),
      post: () => Promise.reject(new Error("unused")),
      upload(path, query, body) {
        const settle = deferred();
        uploads.push({ path, query, body, settle });
        return settle.promise;
      },
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    reportNotice: (message) => {
      notices.push(message);
    },
    cite: (citation) => {
      cites.push(citation);
    },
    openView: (viewId, target) => {
      opened.push({ viewId, target });
    },
    showChat,
  };
  /** Make the shell's feed report another open project (or none). */
  const open = (projectId: string | null, sessionId: string | null = null): void => {
    feed = { ...feed, projectId, sessionId };
  };
  return { shell, runs, uploads, cancelled, failures, notices, cites, opened, showChat, open };
}

const emptyRecord: ProjectRecord = {
  id: recordIdOf("r"),
  parents: [],
  kind: "operation",
  component: "asset",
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

function recordIdOf(value: string): ProjectRecord["id"] {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

function isRecordId(value: string): value is ProjectRecord["id"] {
  return value !== "";
}

const file = (name: string, type = "image/png"): File => new File(["x"], name, { type });

/** Let the promise chains of finished uploads run. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

describe("operation actions", () => {
  it("review sends one call with every asset as an input", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await expect(actions.review(["a", "b", "c"], "adopted")).resolves.toBe(true);
    await actions.review(["a"], "held");
    expect(runs).toEqual([
      {
        operation: "asset.review",
        params: { review: "adopted" },
        inputs: [
          { role: "asset", ref: "a" },
          { role: "asset", ref: "b" },
          { role: "asset", ref: "c" },
        ],
        intent: "에셋 3개 채택",
      },
      {
        operation: "asset.review",
        params: { review: "held" },
        inputs: [{ role: "asset", ref: "a" }],
        intent: "에셋 1개 보류",
      },
    ]);
  });

  it("move names the folder, or none for the root", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await actions.move(["a", "b"], "f1");
    await actions.move(["a"], null);
    expect(runs.map((call) => call.params)).toEqual([{ folder: "f1" }, {}]);
    expect(runs[0]?.operation).toBe("asset.move");
    expect(runs[0]?.inputs).toHaveLength(2);
    expect(runs[0]?.intent).toBe("에셋 2개 옮기기");
  });

  it("remove sends one call", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await expect(actions.remove(["a", "b"])).resolves.toBe(true);
    expect(runs).toEqual([
      {
        operation: "asset.delete",
        params: {},
        inputs: [
          { role: "asset", ref: "a" },
          { role: "asset", ref: "b" },
        ],
        intent: "에셋 2개 삭제",
      },
    ]);
  });

  it("does not call for an empty selection", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await expect(actions.review([], "adopted")).resolves.toBe(true);
    await expect(actions.move([], null)).resolves.toBe(true);
    await expect(actions.remove([])).resolves.toBe(true);
    await expect(actions.tag([], ["x"], [])).resolves.toBe(true);
    expect(runs).toEqual([]);
  });

  it("folder actions send their params and no inputs", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await actions.createFolder("캐릭터", null);
    await actions.createFolder("배경", "f1");
    await actions.renameFolder("f2", "새 이름");
    await actions.deleteFolder("f3");
    expect(runs).toEqual([
      {
        operation: "asset.folder_create",
        params: { name: "캐릭터" },
        intent: "폴더 ‘캐릭터’ 만들기",
      },
      {
        operation: "asset.folder_create",
        params: { name: "배경", parent: "f1" },
        intent: "폴더 ‘배경’ 만들기",
      },
      {
        operation: "asset.folder_update",
        params: { folder: "f2", name: "새 이름" },
        intent: "폴더 이름을 ‘새 이름’(으)로 바꾸기",
      },
      { operation: "asset.folder_delete", params: { folder: "f3" }, intent: "폴더 삭제" },
    ]);
  });

  it("reports a failure and resolves false", async () => {
    const boom = new Error("refused");
    const { shell, failures } = fakeShell({ failRun: () => boom });
    const { actions } = createGalleryActions(shell);
    await expect(actions.review(["a"], "adopted")).resolves.toBe(false);
    await expect(actions.createFolder("x", null)).resolves.toBe(false);
    expect(failures).toEqual([boom, boom]);
  });

  it("cancel calls the record cancel and reports a failure", async () => {
    const { shell, cancelled, failures } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await expect(actions.cancel("r1")).resolves.toBe(true);
    await expect(actions.cancel("bad")).resolves.toBe(false);
    expect(cancelled).toEqual(["r1", "bad"]);
    expect(failures).toHaveLength(1);
  });

  it("showChat is the shell's", () => {
    const { shell, showChat } = fakeShell();
    createGalleryActions(shell).actions.showChat();
    expect(showChat).toHaveBeenCalledTimes(1);
  });
});

describe("tag", () => {
  it("sends add and remove in one call", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await expect(actions.tag(["a", "b"], ["x"], ["y"])).resolves.toBe(true);
    expect(runs).toEqual([
      {
        operation: "asset.tag",
        params: { add: ["x"], remove: ["y"] },
        inputs: [
          { role: "asset", ref: "a" },
          { role: "asset", ref: "b" },
        ],
        intent: "에셋 2개 태그 편집",
      },
    ]);
  });

  it("leaves out an empty list and makes no call when both are empty", async () => {
    const { shell, runs } = fakeShell();
    const { actions } = createGalleryActions(shell);
    await actions.tag(["a"], ["x"], []);
    await expect(actions.tag(["a"], [], [])).resolves.toBe(true);
    expect(runs.map((call) => call.params)).toEqual([{ add: ["x"] }]);
  });

  it("splits lists longer than the per-call limit and stops at the first failure", async () => {
    const add = Array.from({ length: 45 }, (_, at) => `t${String(at)}`);
    const { shell, runs } = fakeShell();
    await createGalleryActions(shell).actions.tag(["a"], add, ["old"]);
    expect(runs.map((call) => call.params)).toEqual([
      { add: add.slice(0, 20), remove: ["old"] },
      { add: add.slice(20, 40) },
      { add: add.slice(40) },
    ]);

    const failing = fakeShell({ failRun: () => new Error("no") });
    await expect(createGalleryActions(failing.shell).actions.tag(["a"], add, [])).resolves.toBe(
      false,
    );
    expect(failing.runs).toHaveLength(1);
    expect(failing.failures).toHaveLength(1);
  });
});

describe("upload", () => {
  it("sends each file with its name, type and folder", () => {
    const { shell, uploads } = fakeShell();
    const { actions } = createGalleryActions(shell);
    actions.upload([file("a.png"), file("b.bin", "")], "f1");
    actions.upload([file("c.png")], null);
    expect(uploads.map(({ path, query }) => ({ path, query }))).toEqual([
      {
        path: "/api/cs/asset/upload",
        query: { project: "p", name: "a.png", mime: "image/png", folder: "f1" },
      },
      {
        path: "/api/cs/asset/upload",
        query: { project: "p", name: "b.bin", mime: "application/octet-stream", folder: "f1" },
      },
      {
        path: "/api/cs/asset/upload",
        query: { project: "p", name: "c.png", mime: "image/png", folder: undefined },
      },
    ]);
    expect(uploads[0]?.body).toBeInstanceOf(File);
  });

  it("sends a queued file to the project and session that took it", async () => {
    const { shell, uploads, open } = fakeShell();
    open("p", "s1");
    const { actions } = createGalleryActions(shell);
    actions.upload([file("1.png"), file("2.png"), file("3.png"), file("4.png")], null);
    expect(uploads).toHaveLength(3);
    // The user opens another project while the fourth file waits.
    open("q", "s2");
    uploads[0]?.settle.resolve();
    await settle();
    expect(uploads).toHaveLength(4);
    expect(uploads[3]?.query).toMatchObject({ project: "p", session: "s1", name: "4.png" });
  });

  it("does not carry a gesture of several calls into another project", async () => {
    // The first tag call lands, then the user opens another project: the second call would run
    // there, on whatever asset has the same id.
    const tags = Array.from({ length: 25 }, (_, at) => `t${String(at)}`);
    const seen: RunCall[] = [];
    const { shell, runs, failures, open } = fakeShell({
      failRun: (call) => {
        seen.push(call);
        open("q");
        return undefined;
      },
    });
    const { actions } = createGalleryActions(shell);
    await expect(actions.tag(["a"], tags, [])).resolves.toBe(false);
    expect(runs).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(failures).toEqual([]);
  });

  it("refuses an upload when no project is open", () => {
    const { shell, uploads, failures, open } = fakeShell();
    open(null);
    const { actions } = createGalleryActions(shell);
    actions.upload([file("a.png")], null);
    expect(uploads).toHaveLength(0);
    expect(failures).toHaveLength(1);
  });

  it("keeps at most three in flight and starts the next as one finishes", async () => {
    const { shell, uploads } = fakeShell();
    const { actions, uploads: progress } = createGalleryActions(shell);
    actions.upload(
      Array.from({ length: 5 }, (_, at) => file(`f${String(at)}.png`)),
      null,
    );
    expect(MAX_PARALLEL_UPLOADS).toBe(3);
    expect(uploads).toHaveLength(3);
    expect(progress.getSnapshot()).toEqual({ active: 3, done: 0, failed: 0 });
    uploads[0]?.settle.resolve();
    await settle();
    expect(uploads).toHaveLength(4);
    expect(progress.getSnapshot()).toEqual({ active: 3, done: 1, failed: 0 });
    uploads[1]?.settle.resolve();
    uploads[2]?.settle.resolve();
    await settle();
    expect(uploads).toHaveLength(5);
    expect(progress.getSnapshot()).toEqual({ active: 2, done: 3, failed: 0 });
    uploads[3]?.settle.resolve();
    uploads[4]?.settle.resolve();
    await settle();
    expect(progress.getSnapshot()).toEqual({ active: 0, done: 5, failed: 0 });
  });

  it("gives a new snapshot per change and the same one in between", async () => {
    const { shell, uploads } = fakeShell();
    const { actions, uploads: progress } = createGalleryActions(shell);
    const initial = progress.getSnapshot();
    expect(progress.getSnapshot()).toBe(initial);
    const listener = vi.fn<() => void>();
    const unsubscribe = progress.subscribe(listener);
    actions.upload([file("a.png")], null);
    const started = progress.getSnapshot();
    expect(started).not.toBe(initial);
    expect(progress.getSnapshot()).toBe(started);
    expect(listener).toHaveBeenCalledTimes(1);
    uploads[0]?.settle.resolve();
    await settle();
    expect(progress.getSnapshot()).not.toBe(started);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    actions.upload([file("b.png")], null);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("counts a failure and reports it with the file name", async () => {
    const { shell, uploads, failures } = fakeShell();
    const { actions, uploads: progress } = createGalleryActions(shell);
    actions.upload([file("big.png"), file("ok.png")], null);
    uploads[0]?.settle.reject(new Error("too large"));
    uploads[1]?.settle.resolve();
    await settle();
    expect(progress.getSnapshot()).toEqual({ active: 0, done: 1, failed: 1 });
    expect(failures).toHaveLength(1);
    const failure = failures[0];
    expect(failure).toBeInstanceOf(Error);
    expect(failure instanceof Error ? failure.message : "").toBe(
      "‘big.png’ 올리기 실패: too large",
    );
  });

  it("reports a failure that is not an Error", async () => {
    const { shell, uploads, failures } = fakeShell();
    createGalleryActions(shell).actions.upload([file("a.png")], null);
    uploads[0]?.settle.reject("nope");
    await settle();
    const failure = failures[0];
    expect(failure instanceof Error ? failure.message : "").toContain("‘a.png’");
  });

  it("cites assets, opens workflow inputs, and adds image references to char/loc/style", async () => {
    const { shell, runs, cites, opened, notices } = fakeShell();
    const { actions } = createGalleryActions(shell);

    actions.cite("a1", "hero.png");
    expect(cites).toEqual([{ kind: "asset", id: "a1", label: "hero.png" }]);

    actions.useInWorkflow("w1", "4.image", "a1");
    expect(opened).toEqual([
      {
        viewId: "cs-workflow",
        target: { workflowId: "w1", fieldId: "4.image", assetId: "a1", tab: "run" },
      },
    ]);

    actions.insertIntoTimeline("v1", "video");
    expect(opened[1]).toEqual({
      viewId: "cs-timeline",
      target: { insertAssetId: "v1", assetKind: "video" },
    });

    expect(
      await actions.addToReference({
        kind: "location",
        targetId: "l1",
        targetName: "Alley",
        assetId: "a1",
        role: "wide",
        note: "night rain",
      }),
    ).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      operation: "loc.add_references",
      params: { location: "l1", role: "wide", note: "night rain" },
      inputs: [{ role: "image", ref: "a1" }],
    });
    expect(notices).toEqual(["‘Alley’에 레퍼런스를 추가했습니다."]);
  });
});
