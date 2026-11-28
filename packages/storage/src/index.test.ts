import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import type { ConnectionFetchRoute } from "@deepseek-ai/dsh-client-connection";
import CsProject from "@cs/project";
import type { ProjectId } from "@cs/project/types";
import { defined, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { describe, expect, it, onTestFinished } from "vitest";
import CsStorage, { STORAGE_ROUTES, type MirrorJob, type S3Config } from "./index.ts";
import type { FakeS3 } from "./testing/fake-s3.ts";
import {
  ACCESS_REF,
  SECRET_REF,
  credentialService,
  expectNoSecrets,
  fakeS3,
  settings,
} from "./testing/support.ts";

/**
 * Mount the project layer and the storage plugin, with a credential service and a Connection stand-in that keeps the
 * routes registered on it.
 * @param s3 - the bucket settings; none for an unconfigured plugin.
 * @param keys - what the credential service holds, by reference; the test keys by default.
 * @returns the handle the tests drive.
 */
async function mount(s3?: S3Config, keys?: Record<string, string>) {
  const root = tempRoot();
  const context = new Context();
  let disposed = false;
  onTestFinished(async () => {
    if (!disposed) await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  const credentials = credentialService(keys);
  context.provide("credentials", standIn(credentials.service));
  const routes = new Map<string, ConnectionFetchRoute>();
  context.provide(
    "connection",
    standIn({
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route);
          return () => {
            routes.delete(route.path);
            return Promise.resolve();
          };
        },
      },
    }),
  );
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  await context.plugin(CsStorage, s3 === undefined ? {} : { s3 }).await();
  const project: ProjectId = await chatProject(
    context.csProject,
    services,
    "Storage",
    userOrigin(),
  );
  const call = async (method: string, path: string, body?: unknown) => {
    const route = defined(routes.get(path), `route ${path}`);
    const response = await route.fetch(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const json: unknown = await response.json();
    expectNoSecrets(json);
    return { status: response.status, body: json };
  };
  return {
    context,
    storage: context.csStorage,
    project,
    asked: credentials.asked,
    routes,
    call,
    async dispose() {
      disposed = true;
      await context.fiber.dispose();
    },
  };
}

/**
 * @param read - reads the job.
 * @returns the job once it has ended.
 */
async function ended(read: () => MirrorJob | null): Promise<MirrorJob> {
  const until = Date.now() + 10_000;
  for (;;) {
    const job = read();
    if (job !== null && job.status !== "running") return job;
    if (Date.now() > until) throw new Error("The job did not end.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * @param fake - the fake service.
 * @returns once it has received a request.
 */
async function firstRequest(fake: FakeS3): Promise<void> {
  while (fake.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("csStorage", () => {
  it("answers that nothing is configured", async () => {
    const stack = await mount();
    expect(stack.storage.status()).toEqual({ configured: false, target: null, jobs: [] });
    expect(await stack.call("GET", STORAGE_ROUTES.status)).toEqual({
      status: 200,
      body: { configured: false, target: null, jobs: [] },
    });
    expect((await stack.call("POST", STORAGE_ROUTES.check)).status).toBe(409);
    expect(
      (await stack.call("POST", STORAGE_ROUTES.mirror, { project: stack.project })).status,
    ).toBe(409);
    expect(await stack.storage.check()).toMatchObject({ ok: false, failed: "configure" });
    expect(stack.storage.job(stack.project)).toBeNull();
  });

  it("copies a project through the route, resolving the keys at every request, and shows where without secrets", async () => {
    const fake = await fakeS3();
    const stack = await mount(settings(fake.endpoint, { prefix: "studio" }));
    const started = await stack.call("POST", STORAGE_ROUTES.mirror, { project: stack.project });
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ project: stack.project, status: "running" });
    const job = await ended(() => stack.storage.job(stack.project));
    expect(job).toMatchObject({ status: "done", failed: 0 });
    expect(job.uploaded).toBeGreaterThan(0);
    expect(fake.object(`studio/${stack.project}/records.jsonl`)).toBeDefined();
    // Two references per request, asked again each time.
    expect(stack.asked).toHaveLength(2 * fake.requests.length);
    expect(stack.asked.slice(0, 2)).toEqual([ACCESS_REF, SECRET_REF]);

    const status = await stack.call("GET", STORAGE_ROUTES.status);
    expect(status.body).toEqual({
      configured: true,
      target: { endpoint: fake.endpoint, bucket: "cs-test-bucket", prefix: "studio" },
      jobs: [job],
    });
    // The reference names are not part of the status either: the screen has no use for them.
    expect(JSON.stringify(status.body)).not.toContain(ACCESS_REF);
    expect(JSON.stringify(status.body)).not.toContain(SECRET_REF);

    const checked = await stack.call("POST", STORAGE_ROUTES.check);
    expect(checked).toMatchObject({ status: 200, body: { ok: true, failed: null } });
    expect(
      await stack.call("POST", STORAGE_ROUTES.mirror, { project: "no-such-project" }),
    ).toMatchObject({
      status: 404,
    });
    expect(fake.of("DELETE")).toHaveLength(1);
  });

  it("never answers the key-shaped references, for missing keys or a refusal, in any route body", async () => {
    // `call` checks every body for the test keys and for the two references, which are shaped like keys.
    const fake = await fakeS3();
    const keyless = await mount(settings(fake.endpoint), {});
    const check = await keyless.call("POST", STORAGE_ROUTES.check);
    expect(check.body).toMatchObject({ ok: false, failed: "configure" });
    expect(JSON.stringify(check.body)).toContain("No access key ID is stored");
    await keyless.call("POST", STORAGE_ROUTES.mirror, { project: keyless.project });
    const failed = await ended(() => keyless.storage.job(keyless.project));
    expect(failed).toMatchObject({ status: "failed", failed: 0 });
    expectNoSecrets(failed, keyless.storage.status());
    const status = await keyless.call("GET", STORAGE_ROUTES.status);
    expect(JSON.stringify(status.body)).toContain("`accessKeyEnv`");
    expect(fake.requests).toHaveLength(0);

    fake.hook = () => ({ status: 403, body: "<Error><Code>AccessDenied</Code></Error>" });
    const refused = await mount(settings(fake.endpoint));
    const answer = await refused.call("POST", STORAGE_ROUTES.check);
    expect(answer.body).toMatchObject({ ok: false, failed: "put" });
    expect(JSON.stringify(answer.body)).toContain("CS_S3_SECRET_KEY_REF");
    await refused.call("POST", STORAGE_ROUTES.mirror, { project: refused.project });
    expectNoSecrets(await ended(() => refused.storage.job(refused.project)));
    await refused.call("GET", STORAGE_ROUTES.status);
  });

  it("shows the endpoint without user-info or query, and fails the job for such settings", async () => {
    const stack = await mount(
      settings("https://user:hunter2@s3.example.test/base?token=abc", { pathStyle: true }),
    );
    expect(stack.storage.status().target?.endpoint).toBe("https://s3.example.test/base");
    stack.storage.mirror(stack.project);
    const job = await ended(() => stack.storage.job(stack.project));
    expect(job.status).toBe("failed");
    expect(job.error).toContain("user name or password");
    expect(JSON.stringify(job)).not.toContain("hunter2");
    expect(stack.asked).toHaveLength(0);
  });

  it("stops the job of a project that is removed", async () => {
    const fake = await fakeS3();
    fake.hook = () => "hang";
    const stack = await mount(settings(fake.endpoint));
    const running = stack.storage.mirror(stack.project);
    expect(stack.storage.mirror(stack.project).started_at).toBe(running.started_at);
    await firstRequest(fake);
    const startedAt = Date.now();
    await stack.context.csProject.removeProject(stack.project);
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(stack.storage.job(stack.project)).toBeNull();
    expect(stack.storage.status().jobs).toEqual([]);
  });

  it("stops its jobs and its routes when disposed", async () => {
    const fake = await fakeS3();
    fake.hook = () => "hang";
    const stack = await mount(settings(fake.endpoint));
    const storage = stack.storage;
    storage.mirror(stack.project);
    await firstRequest(fake);
    expect(stack.routes.size).toBe(3);
    await stack.dispose();
    expect(storage.job(stack.project)).toMatchObject({
      status: "failed",
      error: "The storage service stopped, so the copy stopped.",
    });
    expect(stack.routes.size).toBe(0);
  });
});
