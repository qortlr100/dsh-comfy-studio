import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import { ProjectError, type ProjectId } from "@cs/project";
import { defined } from "@cs/project/testing/support";
import { storageRoutes, type StorageRouteDeps } from "./routes.ts";
import { ROUTE_MESSAGES } from "./strings.ts";
import { STORAGE_ROUTES, type MirrorJob } from "./types.ts";

/**
 * @param project - the job's project.
 * @returns a running job.
 */
function jobOf(project: ProjectId): MirrorJob {
  return {
    project,
    status: "running",
    started_at: "2026-11-29T00:00:00.000Z",
    finished_at: null,
    total: 0,
    uploaded: 0,
    skipped: 0,
    failed: 0,
    bytes: 0,
    failures: [],
    error: null,
  };
}

/**
 * @param overrides - parts of the host to replace.
 * @returns a fetch over the routes, and the errors they reported.
 */
function routes(overrides: Partial<StorageRouteDeps> = {}) {
  const internal: unknown[] = [];
  const list = storageRoutes({
    configured: () => true,
    status: () => ({
      configured: true,
      target: { endpoint: "https://s3.example.test", bucket: "b", prefix: "" },
      jobs: [],
    }),
    check: () => Promise.resolve({ ok: true, failed: null, message: "fine" }),
    mirror: (project) => {
      if (project !== "p1")
        throw new ProjectError("unknown_project", `There is no project ${project}.`);
      return jobOf(project);
    },
    onInternalError: (error) => internal.push(error),
    ...overrides,
  });
  const call = async (method: string, path: string, body?: string) => {
    const route = defined(
      list.find((one) => one.path === path && one.methods.some((m) => m === method)),
    );
    const response = await route.fetch(
      new Request(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body }) }),
    );
    const json: unknown = await response.json();
    return { status: response.status, body: json };
  };
  return { list, call, internal };
}

describe("storage routes", () => {
  it("registers the three paths with their methods", () => {
    expect(routes().list.map((route) => [route.path, route.methods])).toEqual([
      [STORAGE_ROUTES.status, ["GET"]],
      [STORAGE_ROUTES.check, ["POST"]],
      [STORAGE_ROUTES.mirror, ["POST"]],
    ]);
  });

  it("answers the status and the check, also a failed check with 200", async () => {
    const { call } = routes({
      check: () => Promise.resolve({ ok: false, failed: "put", message: "refused" }),
    });
    expect((await call("GET", STORAGE_ROUTES.status)).status).toBe(200);
    expect(await call("POST", STORAGE_ROUTES.check)).toEqual({
      status: 200,
      body: { ok: false, failed: "put", message: "refused" },
    });
  });

  it("answers 202 with the job, 404 for an unknown project, 400 for a bad body", async () => {
    const { call } = routes();
    expect(await call("POST", STORAGE_ROUTES.mirror, JSON.stringify({ project: "p1" }))).toEqual({
      status: 202,
      body: jobOf(brandString<ProjectId>("p1")),
    });
    expect(await call("POST", STORAGE_ROUTES.mirror, JSON.stringify({ project: "nope" }))).toEqual({
      status: 404,
      body: { error: ROUTE_MESSAGES.unknownProject, code: "unknown_project" },
    });
    for (const body of [
      "",
      "not json",
      "[]",
      '{"project":""}',
      '{"project":3}',
      JSON.stringify({ project: "x".repeat(5000) }),
    ]) {
      expect(await call("POST", STORAGE_ROUTES.mirror, body)).toEqual({
        status: 400,
        body: { error: ROUTE_MESSAGES.badBody, code: "invalid_params" },
      });
    }
  });

  it("answers 409 for the check and the copy when no bucket is configured", async () => {
    const { call } = routes({ configured: () => false });
    const refused = {
      status: 409,
      body: { error: ROUTE_MESSAGES.notConfigured, code: "not_configured" },
    };
    expect(await call("POST", STORAGE_ROUTES.check)).toEqual(refused);
    expect(await call("POST", STORAGE_ROUTES.mirror, JSON.stringify({ project: "p1" }))).toEqual(
      refused,
    );
  });

  it("answers 500 without details for an unexpected failure", async () => {
    const { call, internal } = routes({
      check: () => Promise.reject(new Error("details that stay in the log")),
    });
    expect(await call("POST", STORAGE_ROUTES.check)).toEqual({
      status: 500,
      body: { error: ROUTE_MESSAGES.internal, code: "internal_error" },
    });
    expect(internal).toHaveLength(1);
  });
});
