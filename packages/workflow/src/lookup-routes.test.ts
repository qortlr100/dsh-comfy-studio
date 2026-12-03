/**
 * The lookup routes over the real project layer and catalog: the shapes of `lookup-wire.ts`, the refusals of a bad
 * query, and the answers for a place that cannot be chosen or read. The places are fake catalog entries.
 */
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ProjectId } from "@cs/project/types";
import { standIn, tempRoot } from "@cs/project/testing/support";
import { describe, expect, it } from "vitest";
import { servesPrimitive } from "@cs/catalog";
import { fakeGraphEntry } from "@cs/catalog/testing/fake-provider";
import { LOOKUP_ROUTES } from "./lookup-wire.ts";
import { lookupRoutes } from "./lookup-routes.ts";
import { Lookups } from "./lookups.ts";
import {
  fluxGraph,
  lookupPlace,
  mountLookups,
  withSavedWorkflows,
  type MountedLookups,
} from "./testing/lookups.ts";
import { sampleGraph } from "./testing/graphs.ts";

/** @returns the routes over the mounted stack, by path. */
function routesOf(f: MountedLookups): Map<string, ConnectionFetchRoute> {
  const lookups = new Lookups(() =>
    f.csCatalog
      .list({ primitive: "graph" })
      .flatMap((entry) => (servesPrimitive(entry, ["graph"]) ? [entry] : [])),
  );
  const routes = lookupRoutes({
    lookups,
    stateOf: (project) => f.csProject.getState(project),
    read: (asset) => f.csProject.assets().read(asset),
    objectInfo: (target, signal) => f.context.csWorkflow.objectInfo(target, signal),
    onInternalError: (error) => {
      throw error;
    },
  });
  return new Map(routes.map((route) => [route.path, route]));
}

/** GET a route with a query; resolves with the status and the JSON body. */
async function get(
  routes: Map<string, ConnectionFetchRoute>,
  path: string,
  query: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const route = routes.get(path);
  if (route === undefined) throw new Error(`no route ${path}`);
  const url = `http://localhost${path}?${new URLSearchParams(query).toString()}`;
  const response = await route.fetch(new Request(url));
  return {
    status: response.status,
    body: standIn<Record<string, unknown>>(await response.json()),
  };
}

/** POST a JSON body (or a raw text) to a route; resolves with the status and the JSON body. */
async function post(
  routes: Map<string, ConnectionFetchRoute>,
  path: string,
  body: unknown,
  raw?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const route = routes.get(path);
  if (route === undefined) throw new Error(`no route ${path}`);
  const response = await route.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      body: raw ?? JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    body: standIn<Record<string, unknown>>(await response.json()),
  };
}

describe("the lookup routes", () => {
  it("answer the field candidates of a workflow, with the exposed ones marked", async () => {
    const f = await mountLookups();
    f.csCatalog.register(lookupPlace());
    const workflow = await f.makeWorkflow(sampleGraph());
    const routes = routesOf(f);
    const { status, body } = await get(routes, LOOKUP_ROUTES.candidates, {
      project: f.project,
      workflow,
    });
    expect(status).toBe(200);
    expect(body["catalog"]).toBe(true);
    const candidates = standIn<Array<Record<string, unknown>>>(body["candidates"]);
    const cfg = candidates.find((candidate) => candidate["input"] === "cfg");
    expect(cfg).toMatchObject({ node: "3", class_type: "KSampler", title: null });
    expect(candidates.some((candidate) => candidate["exposed"] === true)).toBe(true);
  });

  it("answer readiness with missing classes and a family warning, and no place as an answer", async () => {
    const f = await mountLookups();
    const workflow = await f.makeWorkflow(fluxGraph());
    const routes = routesOf(f);
    const none = await get(routes, LOOKUP_ROUTES.readiness, { project: f.project, workflow });
    expect(none).toMatchObject({ status: 200, body: { target: null } });

    f.csCatalog.register(lookupPlace());
    const { status, body } = await get(routes, LOOKUP_ROUTES.readiness, {
      project: f.project,
      workflow,
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      target: { provider: "fake", target: "local" },
      ok: true,
      ready: false,
      missing_nodes: ["CsTestMissingNode"],
    });
    expect(standIn<string[]>(body["warnings"]).some((line) => line.includes("FLUX.1"))).toBe(true);
    expect(body["families"]).toEqual([
      expect.objectContaining({ folder: "checkpoints", family: "flux1", evidence: "filename" }),
    ]);
    expect(body).toMatchObject({ declarable: false, family_choices: [] });
  });

  it("declare a model file's family on the place, which readiness then tells as declared", async () => {
    const f = await mountLookups();
    const workflow = await f.makeWorkflow(fluxGraph());
    const entry = lookupPlace("local", true);
    f.csCatalog.register(entry);
    const routes = routesOf(f);
    const before = await get(routes, LOOKUP_ROUTES.readiness, { project: f.project, workflow });
    expect(before.body["declarable"]).toBe(true);
    expect(
      standIn<Array<{ id: string }>>(before.body["family_choices"]).map((c) => c.id),
    ).toContain("sdxl");
    const file = "cs-test-flux1-made-up.safetensors";
    const declared = await post(routes, LOOKUP_ROUTES.declareFamily, {
      project: f.project,
      provider: "fake",
      target: "local",
      folder: "checkpoints",
      file,
      family: "sdxl",
    });
    expect(declared).toEqual({ status: 200, body: { ok: true } });
    expect([...entry.declared]).toEqual([[JSON.stringify(["checkpoints", file]), "sdxl"]]);
    const after = await get(routes, LOOKUP_ROUTES.readiness, { project: f.project, workflow });
    expect(after.body["families"]).toEqual([
      expect.objectContaining({ family: "sdxl", family_name: "SDXL", evidence: "declared" }),
    ]);
    expect(standIn<string[]>(after.body["warnings"]).some((line) => line.includes("FLUX.1"))).toBe(
      false,
    );
    // Without a place named, the only place; `null` removes the declaration.
    const cleared = await post(routes, LOOKUP_ROUTES.declareFamily, {
      project: f.project,
      folder: "checkpoints",
      file,
      family: null,
    });
    expect(cleared.status).toBe(200);
    expect(entry.declared.size).toBe(0);
  });

  it("refuse a declaration that is bad, has no place, or that the place refuses", async () => {
    const f = await mountLookups();
    const routes = routesOf(f);
    const body = {
      project: f.project,
      folder: "loras",
      file: "cs-test-style.safetensors",
      family: "sdxl",
    };
    const refused = async (sent: unknown, status: number, code: string, raw?: string) => {
      const answer = await post(routes, LOOKUP_ROUTES.declareFamily, sent, raw);
      expect({ status: answer.status, code: answer.body["code"] }).toEqual({ status, code });
      expect(typeof answer.body["error"]).toBe("string");
    };
    await refused(undefined, 400, "invalid_params", "not json");
    await refused({ ...body, extra: 1 }, 400, "invalid_params");
    await refused({ ...body, folder: "vae" }, 400, "invalid_params");
    await refused({ ...body, family: "cs-test-no-such-family" }, 400, "invalid_params");
    await refused({ ...body, file: "" }, 400, "invalid_params");
    await refused({ ...body, file: "a\nb.safetensors" }, 400, "invalid_params");
    await refused({ ...body, file: "x".repeat(1001) }, 400, "invalid_params");
    await refused({ ...body, provider: "fake" }, 400, "invalid_params");
    await refused({ ...body, project: "" }, 400, "invalid_params");
    await refused({ ...body, project: "no-such-project" }, 404, "unknown_project");
    // No place, then a place that keeps no declarations.
    await refused(body, 409, "not_declarable");
    f.csCatalog.register(lookupPlace());
    await refused(body, 409, "not_declarable");
    await refused({ ...body, provider: "fake", target: "gone" }, 409, "not_declarable");
    // The place refuses: its sentence comes back on one line.
    const entry = fakeGraphEntry({ target: "strict", declarable: true });
    entry.declareModelFamily = () =>
      Promise.reject(new Error("A server holds at most 2000\ndeclared families."));
    f.csCatalog.register(entry);
    const answer = await post(routes, LOOKUP_ROUTES.declareFamily, {
      ...body,
      provider: "fake",
      target: "strict",
    });
    expect(answer).toEqual({
      status: 409,
      body: {
        code: "declare_failed",
        error:
          "The model family could not be declared: A server holds at most 2000 declared families.",
      },
    });
  });

  it("answer the server's runs, and say when the place keeps none or fails", async () => {
    const f = await mountLookups();
    const entry = lookupPlace();
    f.csCatalog.register(entry);
    for await (const event of entry.run(
      { graph: sampleGraph(), media: [] },
      { dir: tempRoot(), assets: f.csProject.assets(), signal: new AbortController().signal },
    )) {
      if (event.kind === "queued") break;
    }
    const routes = routesOf(f);
    const listed = await get(routes, LOOKUP_ROUTES.serverRuns, { project: f.project, limit: "5" });
    expect(listed.body).toMatchObject({ supported: true, ok: true });
    expect(standIn<unknown[]>(listed.body["runs"])).toHaveLength(1);

    entry.listRuns = () => Promise.reject(new Error("down"));
    const failed = await get(routes, LOOKUP_ROUTES.serverRuns, { project: f.project });
    expect(failed.body).toMatchObject({ supported: true, ok: false });
    expect(failed.body["message"]).toContain("down");

    delete entry.listRuns;
    const unsupported = await get(routes, LOOKUP_ROUTES.serverRuns, { project: f.project });
    expect(unsupported.body).toMatchObject({ supported: false });
  });

  it("answer the saved workflows, and say when there is no place, no library or a failure", async () => {
    const f = await mountLookups();
    const routes = routesOf(f);
    const none = await get(routes, LOOKUP_ROUTES.serverSaved, { project: f.project });
    expect(none).toMatchObject({ status: 200, body: { supported: false, target: null } });

    const entry = lookupPlace();
    f.csCatalog.register(entry);
    withSavedWorkflows(
      entry,
      Array.from({ length: 205 }, (_, index) => [`flow-${String(index)}.json`, {}] as const),
    );
    const listed = await get(routes, LOOKUP_ROUTES.serverSaved, { project: f.project });
    expect(listed.body).toMatchObject({
      supported: true,
      ok: true,
      target: { provider: "fake", target: "local" },
      total: 205,
    });
    const workflows = standIn<Array<Record<string, unknown>>>(listed.body["workflows"]);
    expect(workflows).toHaveLength(200);
    expect(workflows[0]).toEqual({
      path: "flow-0.json",
      modified_at: "2026-11-30T10:00:00Z",
      bytes: 100,
    });

    entry.listSavedWorkflows = () => Promise.reject(new Error("down"));
    const failed = await get(routes, LOOKUP_ROUTES.serverSaved, { project: f.project });
    expect(failed.body).toMatchObject({ supported: true, ok: false });
    expect(failed.body["message"]).toContain("down");

    delete entry.listSavedWorkflows;
    const unsupported = await get(routes, LOOKUP_ROUTES.serverSaved, { project: f.project });
    expect(unsupported.body).toMatchObject({ supported: false });
    expect(
      await get(routes, LOOKUP_ROUTES.serverSaved, { project: f.project, provider: "fake" }),
    ).toMatchObject({
      status: 400,
    });
  });

  it("refuse a bad query with 400 and an unknown project or workflow with 404", async () => {
    const f = await mountLookups();
    f.csCatalog.register(lookupPlace());
    const routes = routesOf(f);
    const project = f.project;
    expect(await get(routes, LOOKUP_ROUTES.serverRuns, { project, limit: "0" })).toMatchObject({
      status: 400,
      body: { code: "invalid_params" },
    });
    expect(
      await get(routes, LOOKUP_ROUTES.serverRuns, { project, provider: "fake" }),
    ).toMatchObject({ status: 400 });
    expect(await get(routes, LOOKUP_ROUTES.readiness, { project, workflow: "nope" })).toMatchObject(
      { status: 404, body: { code: "unknown_workflow" } },
    );
    expect(
      await get(routes, LOOKUP_ROUTES.candidates, {
        project: brandString<ProjectId>("no-such-project"),
        workflow: "nope",
      }),
    ).toMatchObject({ status: 404, body: { code: "unknown_project" } });
  });
});
