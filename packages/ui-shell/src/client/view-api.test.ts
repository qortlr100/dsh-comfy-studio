import { describe, expect, it } from "vitest";
import { ApiError } from "./api.ts";
import { strings } from "./strings.ts";
import { createFeedReads, createGlobalApi, createViewApi, labelsOf } from "./view-api.ts";
import type { OpenProject } from "./view-api.ts";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake `fetch` answering every call with `answer`, recording the calls. */
function fakeFetch(answer: () => Response) {
  const calls: Call[] = [];
  const impl: typeof fetch = (input, init) => {
    calls.push({ url: typeof input === "string" ? input : "", init });
    return Promise.resolve(answer());
  };
  return { calls, impl };
}

function setup(answer: () => Response, open: OpenProject = { projectId: "p1", sessionId: "s1" }) {
  const fake = fakeFetch(answer);
  let current = open;
  const api = createViewApi(fake.impl, () => current);
  return {
    ...fake,
    api,
    open: (next: OpenProject): void => {
      current = next;
    },
  };
}

function bodyOf(call: Call | undefined): unknown {
  const body = call?.init?.body;
  if (typeof body !== "string") throw new Error("expected a string body");
  return JSON.parse(body);
}

const record = { id: "r1", status: "done", operation: "asset.tag" };
const wireState = {
  project: { id: "p1" },
  head: "r1",
  tip: "r1",
  components: { proj: { records: [record] } },
  assets: [],
};

describe("createViewApi", () => {
  it("runs an operation as the user from a view, in the feed's session", async () => {
    const { api, calls } = setup(() => json(record));
    await expect(
      api.run({
        operation: "asset.tag",
        params: { add: ["x"] },
        inputs: [{ role: "assets", ref: "asset:a1" }],
        intent: "태그 붙이기",
        based_on: "r0",
        supersedes: ["r9"],
      }),
    ).resolves.toEqual(record);
    expect(calls[0]?.url).toBe("/api/cs/operation");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
    expect(bodyOf(calls[0])).toEqual({
      project: "p1",
      operation: "asset.tag",
      params: { add: ["x"] },
      inputs: [{ role: "assets", ref: "asset:a1" }],
      intent: "태그 붙이기",
      surface: "view",
      session: "s1",
      based_on: "r0",
      supersedes: ["r9"],
    });
  });

  it("leaves out what the call does not set, and the session when the feed has none", async () => {
    const { api, calls } = setup(() => json(record), { projectId: "p1", sessionId: null });
    await api.run({ operation: "asset.folder_create" });
    expect(bodyOf(calls[0])).toEqual({
      project: "p1",
      operation: "asset.folder_create",
      surface: "view",
    });
  });

  it("rejects a record that failed or was stopped, and resolves an unfinished one", async () => {
    const failed = setup(() =>
      json({
        id: "r2",
        status: "failed",
        error: { code: "blob_write", message: "디스크가 찼습니다." },
      }),
    );
    await expect(failed.api.run({ operation: "doc.update" })).rejects.toMatchObject({
      name: "ApiError",
      code: "blob_write",
      message: "디스크가 찼습니다.",
    });
    const bare = setup(() => json({ id: "r3", status: "failed" }));
    await expect(bare.api.run({ operation: "x" })).rejects.toMatchObject({
      code: "operation_failed",
      message: strings.operationFailed,
    });
    const stopped = setup(() => json({ id: "r4", status: "cancelled" }));
    await expect(stopped.api.run({ operation: "x" })).rejects.toMatchObject({
      code: "operation_cancelled",
    });
    for (const status of ["pending", "running", "done"]) {
      const { api } = setup(() => json({ id: "r5", status }));
      await expect(api.run({ operation: "gen.run" })).resolves.toMatchObject({ status });
    }
  });

  it("rejects an answer that is not a record", async () => {
    const { api } = setup(() => json({ id: 1 }));
    await expect(api.run({ operation: "x" })).rejects.toThrow(strings.unexpectedAnswer);
  });

  it("checks a call and answers its problems", async () => {
    const { api, calls } = setup(() => json({ problems: ["no such asset"] }));
    await expect(api.check({ operation: "asset.tag" })).resolves.toEqual(["no such asset"]);
    expect(calls[0]?.url).toBe("/api/cs/operation/check");
    expect(bodyOf(calls[0])).toMatchObject({ project: "p1", surface: "view", session: "s1" });
  });

  it("undoes, to a step or one back, and redoes", async () => {
    const { api, calls } = setup(() => json({ tip: "r2", at: "r1" }));
    await expect(api.undo()).resolves.toBeUndefined();
    await api.undo("r0");
    await expect(api.redo()).resolves.toBeUndefined();
    expect(calls.map((call) => call.url)).toEqual(["/api/cs/undo", "/api/cs/undo", "/api/cs/redo"]);
    expect(calls.map(bodyOf)).toEqual([
      { project: "p1" },
      { project: "p1", to: "r0" },
      { project: "p1" },
    ]);
  });

  it("stops a record and decides a proposal as the user", async () => {
    const stop = setup(() => json({ ...record, status: "cancelled" }));
    await expect(stop.api.cancelRecord("r1")).resolves.toMatchObject({ status: "cancelled" });
    expect(stop.calls[0]?.url).toBe("/api/cs/record/cancel");
    expect(bodyOf(stop.calls[0])).toEqual({
      project: "p1",
      record: "r1",
      surface: "view",
      session: "s1",
    });

    const decision = { proposal: { id: "q1", status: "rejected" }, record: null };
    const decide = setup(() => json(decision));
    await expect(decide.api.decideProposal("q1", "reject")).resolves.toEqual(decision);
    expect(decide.calls[0]?.url).toBe("/api/cs/proposal/decide");
    expect(bodyOf(decide.calls[0])).toEqual({
      project: "p1",
      proposal: "q1",
      decision: "reject",
      surface: "view",
      session: "s1",
    });
    await expect(
      setup(() => json({ proposal: {}, record: 3 })).api.decideProposal("q1", "accept"),
    ).rejects.toThrow(strings.unexpectedAnswer);
  });

  it("lists the history of the open project with the filters", async () => {
    const history = { entries: [], assets: [] };
    const { api, calls } = setup(() => json(history));
    await expect(api.history({ actor: "user", limit: 10, project: "other" })).resolves.toEqual(
      history,
    );
    await api.history();
    expect(calls[0]?.url).toBe("/api/cs/history");
    expect(bodyOf(calls[0])).toEqual({ project: "p1", actor: "user", limit: 10 });
    expect(bodyOf(calls[1])).toEqual({ project: "p1" });
  });

  it("gets a route with an encoded query and leaves out undefined values", async () => {
    const { api, calls } = setup(() => json({ ok: true }));
    await expect(
      api.get("/api/cs/asset/list", { project: "p1", q: "a b&c", folder: undefined }),
    ).resolves.toEqual({ ok: true });
    await api.get("/api/cs/asset/list");
    await api.get("/api/cs/asset/list", { only: undefined });
    expect(calls.map((call) => call.url)).toEqual([
      "/api/cs/asset/list?project=p1&q=a+b%26c",
      "/api/cs/asset/list",
      "/api/cs/asset/list",
    ]);
    expect(calls[0]?.init).toBeUndefined();
  });

  it("posts JSON to a route", async () => {
    const { api, calls } = setup(() => json({ ok: true }));
    await expect(api.post("/api/cs/x", { a: 1 })).resolves.toEqual({ ok: true });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(bodyOf(calls[0])).toEqual({ a: 1 });
  });

  it("uploads bytes with the project and session added unless the caller set them", async () => {
    const { api, calls, open } = setup(() => json({ asset: "a1" }));
    const blob = new Blob(["bytes"], { type: "image/png" });
    await expect(
      api.upload(
        "/api/cs/asset/upload",
        { name: "a.png", mime: "image/png", folder: undefined },
        blob,
      ),
    ).resolves.toEqual({ asset: "a1" });
    await api.upload("/api/cs/asset/upload", { project: "p9", session: "s9" }, blob);
    open({ projectId: "p1", sessionId: null });
    await api.upload("/api/cs/asset/upload", { name: "b" }, blob);
    expect(calls.map((call) => call.url)).toEqual([
      "/api/cs/asset/upload?name=a.png&mime=image%2Fpng&project=p1&session=s1",
      "/api/cs/asset/upload?project=p9&session=s9",
      "/api/cs/asset/upload?name=b&project=p1",
    ]);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(blob);
    // No JSON content type: the browser sends the blob's own.
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBeNull();
  });

  it("sends an upload that names its project there, whatever is open", async () => {
    const { api, calls, open } = setup(() => json({ asset: "a1" }));
    const blob = new Blob(["bytes"], { type: "image/png" });
    // Another project is open: its session is not borrowed.
    await api.upload("/api/cs/asset/upload", { project: "p9", name: "a" }, blob);
    // No project is open: the call still goes out.
    open({ projectId: null, sessionId: null });
    await api.upload("/api/cs/asset/upload", { project: "p9", session: "s9", name: "b" }, blob);
    expect(calls.map((call) => call.url)).toEqual([
      "/api/cs/asset/upload?project=p9&name=a",
      "/api/cs/asset/upload?project=p9&session=s9&name=b",
    ]);
  });

  it("maps a refusal to ApiError with the server's code", async () => {
    const { api } = setup(() => json({ error: "no step to undo", code: "nothing_to_undo" }, 409));
    const error = await api.undo().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: "nothing_to_undo",
      message: "no step to undo",
    });
  });

  it("accepts a stale record as the user", async () => {
    const { api, calls } = setup(() => json(record));
    await expect(api.acceptStale("r1")).resolves.toMatchObject({ id: "r1" });
    expect(calls[0]?.url).toBe("/api/cs/stale/accept");
    expect(bodyOf(calls[0])).toEqual({
      project: "p1",
      record: "r1",
      surface: "view",
      session: "s1",
    });
  });

  it("reads a text answer as it is, whatever its content type", async () => {
    const { api, calls } = setup(
      () =>
        new Response("# title\nbody", { headers: { "content-type": "application/octet-stream" } }),
    );
    await expect(api.text("/api/cs/asset", { id: "a1", none: undefined })).resolves.toBe(
      "# title\nbody",
    );
    expect(calls[0]?.url).toBe("/api/cs/asset?id=a1");
    const refused = setup(() => json({ error: "no such asset", code: "unknown_asset" }, 404));
    await expect(refused.api.text("/api/cs/asset", { id: "zz" })).rejects.toMatchObject({
      code: "unknown_asset",
    });
  });

  it("rejects every call while no project is open, without a request", async () => {
    const { api, calls } = setup(() => json({}), { projectId: null, sessionId: null });
    const blob = new Blob([]);
    const results = await Promise.allSettled([
      api.run({ operation: "x" }),
      api.check({ operation: "x" }),
      api.undo(),
      api.redo(),
      api.cancelRecord("r1"),
      api.decideProposal("q1", "accept"),
      api.acceptStale("r1"),
      api.history(),
      api.get("/api/cs/x"),
      api.text("/api/cs/x"),
      api.post("/api/cs/x", {}),
      api.upload("/api/cs/x", {}, blob),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: { message: strings.noOpenProject },
      });
      if (result.status === "rejected") expect(result.reason).not.toBeInstanceOf(ApiError);
    }
    expect(calls).toEqual([]);
  });
});

describe("createGlobalApi", () => {
  it("calls the routes of no project, asking for no open project", async () => {
    const { impl, calls } = fakeFetch(() => json({ servers: [] }));
    const api = createGlobalApi(impl);
    await expect(
      api.get("/api/cs/comfy-server/models", { id: "a b", folder: undefined }),
    ).resolves.toEqual({ servers: [] });
    await expect(api.post("/api/cs/comfy-server/save", { draft: 1 })).resolves.toEqual({
      servers: [],
    });
    expect(calls.map((call) => call.url)).toEqual([
      "/api/cs/comfy-server/models?id=a+b",
      "/api/cs/comfy-server/save",
    ]);
    expect(calls[1]?.init?.method).toBe("POST");
    expect(bodyOf(calls[1])).toEqual({ draft: 1 });
    // A refusal is the same failure the other calls give.
    const refused = createGlobalApi(
      fakeFetch(() => json({ error: "taken", code: "name_taken" }, 409)).impl,
    );
    await expect(refused.post("/api/cs/comfy-server/save", {})).rejects.toMatchObject({
      code: "name_taken",
    });
  });
});

describe("createFeedReads", () => {
  it("reads a project's state", async () => {
    const { impl, calls } = fakeFetch(() => json(wireState));
    await expect(createFeedReads(impl).state("p 1")).resolves.toEqual(wireState);
    expect(calls[0]?.url).toBe("/api/cs/state?project=p+1");
  });

  it("rejects a state that lacks its parts", async () => {
    const { impl } = fakeFetch(() => json({ ...wireState, components: {} }));
    await expect(createFeedReads(impl).state("p1")).rejects.toThrow(strings.unexpectedAnswer);
  });

  it("reads the catalog as given after a shape check", async () => {
    const entry = { primitive: "image", provider: "comfy", target: "local", description: "d" };
    const good = fakeFetch(() => json([entry]));
    await expect(createFeedReads(good.impl).catalog()).resolves.toEqual([entry]);
    expect(good.calls[0]?.url).toBe("/api/cs/catalog");
    const bad = fakeFetch(() => json([{ primitive: 1 }]));
    await expect(createFeedReads(bad.impl).catalog()).rejects.toThrow(strings.unexpectedAnswer);
  });

  it("reads the operations with their labels and agent calls", async () => {
    const { impl, calls } = fakeFetch(() =>
      json([
        { name: "asset.tag", label: "태그", agent: "run" },
        { name: "asset.move", agent: "propose" },
        { name: "odd", label: 3, agent: "none" },
        { name: "gen.run", agent: "by_state" },
        { name: "strange", agent: "maybe" },
        { label: "이름 없음", agent: "run" },
        "junk",
      ]),
    );
    await expect(createFeedReads(impl).operations()).resolves.toEqual([
      { name: "asset.tag", label: "태그", agent: "run" },
      { name: "asset.move", label: null, agent: "propose" },
      { name: "odd", label: null, agent: "none" },
      { name: "gen.run", label: null, agent: "by_state" },
    ]);
    expect(calls[0]?.url).toBe("/api/cs/operations");
  });

  it("rejects an operation list that is not a list", async () => {
    const { impl } = fakeFetch(() => json({ operations: [] }));
    await expect(createFeedReads(impl).operations()).rejects.toThrow(strings.unexpectedAnswer);
  });

  it("turns the list into the labels of the operations that have one", () => {
    expect(
      labelsOf([
        { name: "asset.tag", label: "태그", agent: "run" },
        { name: "asset.move", label: null, agent: "propose" },
      ]),
    ).toEqual({ "asset.tag": "태그" });
  });
});
