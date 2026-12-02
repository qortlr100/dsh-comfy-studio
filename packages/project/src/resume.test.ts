/**
 * Tests of resumable operations: the checkpoint an execution saves, the records `recover` keeps waiting after a
 * restart, their execution again once the operation is registered, every way a waiting record ends, the scheduler
 * place a resumed record holds, and what a reload in the same process or the service's disposal leaves alone.
 */
import { cpSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { describe, expect, it, vi } from "vitest";
import { checkpointDir, checkpointFile, readCheckpoint, writeCheckpoint } from "./checkpoints.ts";
import type { OperationSpec } from "./operation-types.ts";
import {
  createTestProject,
  defined,
  readLines,
  startModules,
  tempRoot,
  userOrigin,
  agentOrigin,
  type ProjectModules,
  type StartOptions,
} from "./testing/support.ts";
import type { ProjectId, RecordId, RecordStatus, RunRequest } from "./types.ts";

/** The failure of a record the restart left and nothing executes again. */
const RESTARTED = { code: "stopped", message: "The server stopped before the call finished." };

/** The failure of a record the user stopped. */
const STOPPED_BY_USER = { code: "stopped", message: "Stopped by the user." };

/**
 * A resumable operation with test defaults: `image.follow`, a background `gpu` operation whose execute creates nothing.
 * @param overrides - the fields to change.
 * @returns the spec.
 */
function follow(overrides: Partial<OperationSpec> = {}): OperationSpec {
  return {
    name: "image.follow",
    component: "image",
    version: "1",
    description: "Follows a run on a server.",
    params: { prompt: { type: "string" } },
    inputs: {},
    outputs: [],
    summarize: () => "followed",
    deterministic: false,
    resource: "gpu",
    background: true,
    resumable: true,
    execute: () => Promise.resolve({ outputs: [] }),
    ...overrides,
  };
}

/**
 * @param project - the project.
 * @param operation - the operation name.
 * @returns a run request of the user with test params.
 */
function request(project: ProjectId, operation = "image.follow"): RunRequest {
  return { project, operation, params: { prompt: "a kite" }, inputs: [], ...userOrigin() };
}

/** @returns a promise with its resolve function, for holding an execute until the test releases it. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  return {
    promise: promise.then(() => undefined),
    resolve: () => {
      resolve(undefined);
    },
  };
}

/** @returns once the tasks queued so far have run: a resume that registration queued, an execution's last steps. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

/**
 * @param m - the modules.
 * @param project - the project.
 * @param record - a record.
 * @returns the record's checkpoint file.
 */
function fileOf(m: ProjectModules, project: ProjectId, record: RecordId): string {
  return checkpointFile(m.folders.get(project).path, record);
}

/**
 * Write a record as an earlier process left it: appended `pending` after the current position and, unless
 * `status` is `pending`, updated to `status`; then its checkpoint file, when one is given.
 * @param m - the modules of the earlier process.
 * @param project - the project.
 * @param options - the record's status (`running` by default), operation (`image.follow`), version (`1`), and checkpoint.
 * @returns the record.
 */
async function leave(
  m: ProjectModules,
  project: ProjectId,
  options: {
    status?: RecordStatus;
    operation?: string;
    version?: string;
    checkpoint?: JsonValue;
  } = {},
): Promise<RecordId> {
  const { status = "running", operation = "image.follow", version = "1" } = options;
  const id = await m.store.lock(project, () => {
    const appended = m.store.append(project, {
      parents: [m.store.requireLine(project).at],
      kind: "operation",
      component: defined(operation.split(".")[0], "the component"),
      operation,
      operation_version: version,
      ...userOrigin(),
      params: { prompt: "a kite" },
      inputs: [],
      outputs: [],
      based_on: null,
      supersedes: [],
      deterministic: false,
      status: "pending",
    });
    if (status === "pending") return appended.id;
    if (status !== "running") m.store.update(project, { update: appended.id, status: "running" });
    return m.store.update(project, {
      update: appended.id,
      status,
      ...(status === "running" ? { started_at: new Date().toISOString() } : {}),
    }).id;
  });
  if (options.checkpoint !== undefined) writeCheckpoint(fileOf(m, project, id), options.checkpoint);
  return id;
}

/**
 * Start a new module set on the folders of `m`, as the service starting again, and recover.
 * @param m - the modules of the earlier process.
 * @param options - the runner settings.
 * @returns the new modules.
 */
async function restart(
  m: ProjectModules,
  options: Omit<StartOptions, "after"> = {},
): Promise<ProjectModules> {
  const next = startModules(undefined, { ...options, after: m });
  await next.runner.recover();
  return next;
}

/**
 * Copy a project's `.comfy-studio` directory, to put it back later as if the process had died at this moment.
 * @param m - the modules.
 * @param project - the project.
 * @returns the function that puts the copy back.
 */
function snapshot(m: ProjectModules, project: ProjectId): () => void {
  const dir = join(m.folders.get(project).path, ".comfy-studio");
  const copy = join(tempRoot(), "copy");
  cpSync(dir, copy, { recursive: true });
  return () => {
    rmSync(dir, { recursive: true, force: true });
    cpSync(copy, dir, { recursive: true });
  };
}

/**
 * @param m - the modules.
 * @param project - the project.
 * @param record - a record.
 * @returns the statuses of the record's update lines in `records.jsonl`, in write order.
 */
function updateStatuses(m: ProjectModules, project: ProjectId, record: RecordId): unknown[] {
  return readLines(m.root, project)
    .filter((line) => line["update"] === record)
    .map((line) => line["status"]);
}

describe("checkpoints of an execution", () => {
  it("keeps the latest checkpoint while a resumable record runs and removes it when the record ends", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const held = gate();
    const seen: Array<JsonValue | null> = [];
    m.runner.registerOperation(
      follow({
        execute: async (context) => {
          seen.push(context.checkpoint);
          context.saveCheckpoint({ run: "r-1", runs: [] });
          context.saveCheckpoint({ run: "r-1", runs: ["a"] });
          await held.promise;
          return { outputs: [] };
        },
      }),
    );
    const id = defined((await m.runner.run(request(project))).record).id;
    const file = fileOf(m, project, id);
    await vi.waitFor(() => {
      expect(readCheckpoint(file)).toEqual({ run: "r-1", runs: ["a"] });
    });
    // A first execution has no checkpoint to start from.
    expect(seen).toEqual([null]);
    held.resolve();
    await m.scheduler.wait(project, [id]);
    expect(m.store.getRecord(project, id).status).toBe("done");
    expect(existsSync(file)).toBe(false);
  });

  it("removes the checkpoint of a record that fails or that the user stops", async () => {
    const m = startModules({ cpu: 4, gpu: 2 });
    const project = await createTestProject(m);
    m.runner.registerOperation(
      follow({
        execute: (context) => {
          context.saveCheckpoint({ run: "r-1" });
          return new Promise((_, reject) => {
            if (context.params["prompt"] === "fail") reject(new Error("the server refused it"));
            context.signal.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          });
        },
      }),
    );
    const failing = defined(
      (await m.runner.run({ ...request(project), params: { prompt: "fail" } })).record,
    ).id;
    const stopped = defined((await m.runner.run(request(project))).record).id;
    await vi.waitFor(() => {
      expect(readCheckpoint(fileOf(m, project, stopped))).toEqual({ run: "r-1" });
    });
    await m.runner.cancel(project, stopped, userOrigin());
    await m.scheduler.wait(project, [failing, stopped]);
    expect(m.store.getRecord(project, failing).status).toBe("failed");
    expect(m.store.getRecord(project, stopped)).toMatchObject({
      status: "cancelled",
      error: STOPPED_BY_USER,
    });
    expect(readdirSync(checkpointDir(m.folders.get(project).path))).toEqual([]);
  });

  it("writes no checkpoint for an operation that is not resumable, nor for a read", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const seen: Array<JsonValue | null> = [];
    m.runner.registerOperation(
      follow({
        name: "image.plain",
        resumable: false,
        background: false,
        resource: "none",
        execute: (context) => {
          seen.push(context.checkpoint);
          context.saveCheckpoint({ run: "r-1" });
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    m.runner.registerOperation(
      follow({
        name: "inspect.look",
        component: "inspect",
        readOnly: true,
        background: false,
        resource: "none",
        execute: (context) => {
          seen.push(context.checkpoint);
          context.saveCheckpoint({ run: "r-2" });
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    expect((await m.runner.run(request(project, "image.plain"))).record?.status).toBe("done");
    await m.runner.run(request(project, "inspect.look"));
    expect(seen).toEqual([null, null]);
    expect(existsSync(checkpointDir(m.folders.get(project).path))).toBe(false);
  });
});

describe("recover", () => {
  it("keeps a running record with a checkpoint waiting, ends the others, and removes stray checkpoint files", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const waiting = await leave(m, project, { checkpoint: { run: "r-1" } });
    const bare = await leave(m, project);
    const corrupt = await leave(m, project);
    writeFileSync(fileOf(m, project, corrupt), '{"run": ');
    const pending = await leave(m, project, { status: "pending", checkpoint: { run: "r-2" } });
    const finished = await leave(m, project, { status: "done", checkpoint: { run: "r-3" } });
    // A write that the process did not finish.
    writeFileSync(`${fileOf(m, project, waiting)}.tmp`, '{"run": "r-9"');

    const next = await restart(m);

    expect(next.store.getRecord(project, waiting).status).toBe("running");
    for (const id of [bare, corrupt, pending]) {
      expect(next.store.getRecord(project, id)).toMatchObject({
        status: "cancelled",
        error: RESTARTED,
      });
    }
    expect(next.store.getRecord(project, finished).status).toBe("done");
    expect(readdirSync(checkpointDir(m.folders.get(project).path))).toEqual([`${waiting}.json`]);
    expect(readCheckpoint(fileOf(m, project, waiting))).toEqual({ run: "r-1" });
  });

  it("executes a waiting record again once its operation is registered, on the same record, from its checkpoint", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { v: 1, run: "r-7" } });
    const next = await restart(m);
    const seen: Array<{ checkpoint: JsonValue | null; record?: string; status?: string }> = [];
    next.runner.registerOperation(
      follow({
        execute: (context) => {
          seen.push({
            checkpoint: context.checkpoint,
            record: context.record?.id,
            status: context.record?.status,
          });
          context.progress({ label: "KSampler", step: { value: 3, max: 20 }, part: null });
          const output = context.importAsset(Buffer.from("the followed image"), {
            mime: "image/png",
            name: "out.png",
          });
          return Promise.resolve({ outputs: [output], report: { run: "r-7" } });
        },
      }),
    );
    // Registration starts nothing at once: the record resumes in a later task.
    expect(seen).toEqual([]);
    await next.scheduler.wait(project, [id]);

    const record = next.store.getRecord(project, id);
    expect(record).toMatchObject({ status: "done", report: { run: "r-7" } });
    expect(record.outputs).toHaveLength(1);
    expect(next.assets.created.get(defined(record.outputs[0], "the output"))).toBe(id);
    expect(seen).toEqual([{ checkpoint: { v: 1, run: "r-7" }, record: id, status: "running" }]);
    // The resumed execution wrote its final update only: no second `running`.
    expect(updateStatuses(m, project, id)).toEqual(["running", "done"]);
    // Its progress went out as for a first execution.
    expect(next.events.some(({ event }) => event.kind === "progress" && event.record === id)).toBe(
      true,
    );
    expect(existsSync(fileOf(m, project, id))).toBe(false);
  });

  it("resumes a record whose operation was registered before recover ran", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = startModules(undefined, { after: m });
    const seen: Array<JsonValue | null> = [];
    next.runner.registerOperation(
      follow({
        execute: (context) => {
          seen.push(context.checkpoint);
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await next.runner.recover();
    await next.scheduler.wait(project, [id]);
    expect(next.store.getRecord(project, id).status).toBe("done");
    expect(seen).toEqual([{ run: "r-1" }]);
  });

  it("ends a waiting record whose operation does not come within the grace period", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m, { resumeGraceMs: 20 });
    expect(next.store.getRecord(project, id).status).toBe("running");
    await vi.waitFor(() => {
      expect(next.store.getRecord(project, id)).toMatchObject({
        status: "cancelled",
        error: RESTARTED,
      });
    });
    expect(existsSync(fileOf(m, project, id))).toBe(false);
    // An operation that comes later finds nothing to resume.
    let executed = 0;
    next.runner.registerOperation(
      follow({
        execute: () => {
          executed += 1;
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await settle();
    expect(executed).toBe(0);
  });

  it("ends a waiting record whose operation is not resumable or has another version", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const plain = await leave(m, project, { operation: "image.plain", checkpoint: { run: "r-1" } });
    const older = await leave(m, project, { version: "0", checkpoint: { run: "r-2" } });
    const next = await restart(m);
    let executed = 0;
    const execute = (): Promise<{ outputs: [] }> => {
      executed += 1;
      return Promise.resolve({ outputs: [] });
    };
    next.runner.registerOperation(follow({ name: "image.plain", resumable: false, execute }));
    next.runner.registerOperation(follow({ execute }));
    await vi.waitFor(() => {
      for (const id of [plain, older]) {
        expect(next.store.getRecord(project, id)).toMatchObject({
          status: "cancelled",
          error: RESTARTED,
        });
      }
    });
    expect(executed).toBe(0);
    expect(readdirSync(checkpointDir(m.folders.get(project).path))).toEqual([]);
  });

  it("resumes the waiting records of two operations independently", async () => {
    const m = startModules({ cpu: 4, gpu: 2 });
    const project = await createTestProject(m);
    const image = await leave(m, project, { checkpoint: { run: "r-1" } });
    const batch = await leave(m, project, {
      operation: "batch.follow",
      checkpoint: { run: "r-2" },
    });
    const next = await restart(m);
    const seen: Array<JsonValue | null> = [];
    const execute: OperationSpec["execute"] = (context) => {
      seen.push(context.checkpoint);
      return Promise.resolve({ outputs: [] });
    };
    next.runner.registerOperation(follow({ execute }));
    await next.scheduler.wait(project, [image]);
    await settle();
    expect(next.store.getRecord(project, batch).status).toBe("running");
    expect(seen).toEqual([{ run: "r-1" }]);
    next.runner.registerOperation(follow({ name: "batch.follow", component: "batch", execute }));
    await next.scheduler.wait(project, [batch]);
    expect(next.store.getRecord(project, batch).status).toBe("done");
    expect(seen).toEqual([{ run: "r-1" }, { run: "r-2" }]);
  });

  it("ends a resumed execution that throws as failed and removes its checkpoint", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    next.runner.registerOperation(
      follow({ execute: () => Promise.reject(new Error("The server no longer has the run.")) }),
    );
    await next.scheduler.wait(project, [id]);
    expect(next.store.getRecord(project, id)).toMatchObject({
      status: "failed",
      error: { code: "operation_failed", message: "The server no longer has the run." },
    });
    expect(existsSync(fileOf(m, project, id))).toBe(false);
  });

  it("resumes from the newer checkpoint a resumed execution saved before another restart", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { step: 1 } });
    const second = await restart(m);
    const held = gate();
    second.runner.registerOperation(
      follow({
        execute: async (context) => {
          context.saveCheckpoint({ step: 2 });
          await held.promise;
          throw new Error("the process went away");
        },
      }),
    );
    await vi.waitFor(() => {
      expect(readCheckpoint(fileOf(m, project, id))).toEqual({ step: 2 });
    });
    // The process dies here: what it left on disk is this copy.
    const died = snapshot(m, project);
    held.resolve();
    await second.scheduler.wait(project, [id]);
    await settle();
    died();

    const third = await restart(second);
    const seen: Array<JsonValue | null> = [];
    third.runner.registerOperation(
      follow({
        execute: (context) => {
          seen.push(context.checkpoint);
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await third.scheduler.wait(project, [id]);
    expect(third.store.getRecord(project, id).status).toBe("done");
    expect(seen).toEqual([{ step: 2 }]);
  });

  it("holds the resumed record's resource class, so a new gpu record waits for it", async () => {
    const m = startModules({ cpu: 4, gpu: 1 });
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    const held = gate();
    let resumed = false;
    next.runner.registerOperation(
      follow({
        execute: async () => {
          resumed = true;
          await held.promise;
          return { outputs: [] };
        },
      }),
    );
    let rendered = 0;
    next.runner.registerOperation(
      follow({
        name: "image.render",
        resumable: false,
        execute: () => {
          rendered += 1;
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await vi.waitFor(() => {
      expect(resumed).toBe(true);
    });
    const render = defined((await next.runner.run(request(project, "image.render"))).record).id;
    await settle();
    expect(rendered).toBe(0);
    expect(next.store.getRecord(project, render).status).toBe("pending");
    held.resolve();
    await next.scheduler.wait(project, [id, render]);
    expect(rendered).toBe(1);
    expect(next.store.getRecord(project, render).status).toBe("done");
  });

  it("holds only the resumed record's resourceKey slot so other targets run in parallel", async () => {
    const m = startModules({ cpu: 4, gpu: 1, gpuPerTarget: 1, gpuTotal: 4 });
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { target: "a", run: "r-1" } });
    const next = await restart(m);
    const held = gate();
    let resumed = false;
    const seenCheckpoints: unknown[] = [];

    next.runner.registerOperation(
      follow({
        resourceKey(call, _state, checkpoint) {
          if (checkpoint !== undefined && checkpoint !== null) {
            seenCheckpoints.push(checkpoint);
            const target = Reflect.get(checkpoint, "target");
            if (typeof target === "string") return `gpu:comfy/${target}`;
          }
          return typeof call.params["target"] === "string"
            ? `gpu:comfy/${call.params["target"]}`
            : "gpu:comfy/a";
        },
        execute: async () => {
          resumed = true;
          await held.promise;
          return { outputs: [] };
        },
      }),
    );

    const executed: string[] = [];
    next.runner.registerOperation(
      follow({
        name: "image.render",
        resumable: false,
        resourceKey: (call) =>
          typeof call.params["target"] === "string" ? `gpu:comfy/${call.params["target"]}` : null,
        execute: (context) => {
          executed.push(String(context.params["target"]));
          return Promise.resolve({ outputs: [] });
        },
      }),
    );

    await vi.waitFor(() => {
      expect(resumed).toBe(true);
    });
    expect(seenCheckpoints).toEqual([{ target: "a", run: "r-1" }]);

    const sameTarget = defined(
      (
        await next.runner.run({
          ...request(project, "image.render"),
          params: { target: "a" },
        })
      ).record,
    ).id;
    const otherTarget = defined(
      (
        await next.runner.run({
          ...request(project, "image.render"),
          params: { target: "b" },
        })
      ).record,
    ).id;

    await next.scheduler.wait(project, [otherTarget]);
    expect(executed).toEqual(["b"]);
    expect(next.store.getRecord(project, sameTarget).status).toBe("pending");

    held.resolve();
    await next.scheduler.wait(project, [id, sameTarget]);
    expect(executed).toEqual(["b", "a"]);
    expect(next.store.getRecord(project, sameTarget).status).toBe("done");
  });
});

describe("ending a waiting record", () => {
  it("cancel by the user ends it at once; an agent's cancel is refused", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    await expect(next.runner.cancel(project, id, agentOrigin())).rejects.toMatchObject({
      code: "agent_not_allowed",
    });
    const ended = await next.runner.cancel(project, id, userOrigin());
    expect(ended).toMatchObject({ status: "cancelled", error: STOPPED_BY_USER });
    expect(existsSync(fileOf(m, project, id))).toBe(false);
    let executed = 0;
    next.runner.registerOperation(
      follow({
        execute: () => {
          executed += 1;
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await settle();
    expect(executed).toBe(0);
  });

  it("cancel by the user stops a resumed execution", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    let started = false;
    next.runner.registerOperation(
      follow({
        execute: (context) =>
          new Promise((_, reject) => {
            started = true;
            context.signal.addEventListener("abort", () => {
              reject(new Error("aborted"));
            });
          }),
      }),
    );
    await vi.waitFor(() => {
      expect(started).toBe(true);
    });
    expect(await next.runner.cancel(project, id, userOrigin())).toMatchObject({
      status: "cancelled",
      error: STOPPED_BY_USER,
    });
    expect(existsSync(fileOf(m, project, id))).toBe(false);
  });

  it("a write that discards its step ends it", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    next.runner.registerOperation(
      follow({ name: "image.note", resumable: false, background: false, resource: "none" }),
    );
    await next.store.lock(project, () => next.history.undo(project));
    await next.runner.run(request(project, "image.note"));
    expect(next.store.getRecord(project, id)).toMatchObject({
      status: "cancelled",
      error: { code: "discarded" },
    });
    expect(existsSync(fileOf(m, project, id))).toBe(false);
  });

  it("the removal of the project ends it before the store forgets the project", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const id = await leave(m, project, { checkpoint: { run: "r-1" } });
    const next = await restart(m);
    const file = fileOf(m, project, id);
    // What `CsProject.removeProject` does once the folder is unregistered.
    next.folders.remove(project);
    next.scheduler.forget(project);
    next.runner.forgetProject(project);
    next.progress.forget(project);
    await next.store.lock(project, () => {
      next.store.forget(project);
    });
    expect(updateStatuses(m, project, id)).toEqual(["running", "cancelled"]);
    expect(existsSync(file)).toBe(false);
    let executed = 0;
    next.runner.registerOperation(
      follow({
        execute: () => {
          executed += 1;
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await settle();
    expect(executed).toBe(0);
  });
});

describe("one process", () => {
  it("never resumes a record that an earlier instance of the service in this process still executes", async () => {
    const first = startModules();
    const project = await createTestProject(first);
    const held = gate();
    let signal: AbortSignal | null = null;
    first.runner.registerOperation(
      follow({
        execute: async (context) => {
          signal = context.signal;
          context.saveCheckpoint({ run: "r-1" });
          await held.promise;
          return { outputs: [] };
        },
      }),
    );
    const id = defined((await first.runner.run(request(project))).record).id;
    const file = fileOf(first, project, id);
    await vi.waitFor(() => {
      expect(readCheckpoint(file)).toEqual({ run: "r-1" });
    });
    // The service is reloaded in this process: the first instance goes away without aborting what it executes.
    first.runner.dispose();
    first.scheduler.dispose();
    first.progress.dispose();

    const second = await restart(first);
    expect(second.store.getRecord(project, id)).toMatchObject({
      status: "cancelled",
      error: RESTARTED,
    });
    let executed = 0;
    second.runner.registerOperation(
      follow({
        execute: () => {
          executed += 1;
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await settle();
    expect(executed).toBe(0);
    // The first instance still follows its work, and its checkpoint stays while it does.
    expect(defined<AbortSignal>(signal, "the first execution's signal").aborted).toBe(false);
    expect(readCheckpoint(file)).toEqual({ run: "r-1" });
    held.resolve();
    await vi.waitFor(() => {
      expect(existsSync(file)).toBe(false);
    });
  });

  it("disposing the service aborts no execution and keeps its checkpoint", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const held = gate();
    let signal: AbortSignal | null = null;
    m.runner.registerOperation(
      follow({
        execute: async (context) => {
          signal = context.signal;
          context.saveCheckpoint({ run: "r-1" });
          await held.promise;
          return { outputs: [] };
        },
      }),
    );
    const id = defined((await m.runner.run(request(project))).record).id;
    const file = fileOf(m, project, id);
    await vi.waitFor(() => {
      expect(readCheckpoint(file)).toEqual({ run: "r-1" });
    });
    // What the service's disposal does.
    m.runner.dispose();
    m.scheduler.dispose();
    m.progress.dispose();
    await settle();
    expect(defined<AbortSignal>(signal, "the execution's signal").aborted).toBe(false);
    expect(readCheckpoint(file)).toEqual({ run: "r-1" });
    expect(m.store.getRecord(project, id).status).toBe("running");
    held.resolve();
    await vi.waitFor(() => {
      expect(m.store.getRecord(project, id).status).toBe("done");
    });
  });

  it("leaves an execution that fails after the disposal running with its checkpoint, and the next start resumes it", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const held = gate();
    m.runner.registerOperation(
      follow({
        execute: async (context) => {
          context.saveCheckpoint({ run: "r-1" });
          await held.promise;
          throw new Error("the provider went away");
        },
      }),
    );
    const id = defined((await m.runner.run(request(project))).record).id;
    const file = fileOf(m, project, id);
    await vi.waitFor(() => {
      expect(readCheckpoint(file)).toEqual({ run: "r-1" });
    });
    m.runner.dispose();
    held.resolve();
    await settle();
    expect(m.store.getRecord(project, id).status).toBe("running");
    expect(readCheckpoint(file)).toEqual({ run: "r-1" });

    // The next start: the record waits, and its operation takes it up from the checkpoint.
    const next = await restart(m);
    const seen: Array<JsonValue | null> = [];
    next.runner.registerOperation(
      follow({
        execute: (context) => {
          seen.push(context.checkpoint);
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await vi.waitFor(() => {
      expect(next.store.getRecord(project, id).status).toBe("done");
    });
    expect(seen).toEqual([{ run: "r-1" }]);
    expect(existsSync(file)).toBe(false);
  });

  it("ends an execution without a checkpoint that fails after the disposal as failed", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const held = gate();
    m.runner.registerOperation(
      follow({
        execute: async () => {
          await held.promise;
          throw new Error("nothing was queued yet");
        },
      }),
    );
    const id = defined((await m.runner.run(request(project))).record).id;
    await vi.waitFor(() => {
      expect(m.store.getRecord(project, id).status).toBe("running");
    });
    m.runner.dispose();
    held.resolve();
    await vi.waitFor(() => {
      expect(m.store.getRecord(project, id).status).toBe("failed");
    });
  });

  it("recoverProject resumes checkpointed runs and cancels uncheckpointed ones on a single project", async () => {
    const m = startModules();
    const project = await createTestProject(m);
    const held = gate();
    const seen: Array<JsonValue | null> = [];
    m.runner.registerOperation(
      follow({
        execute: async (context) => {
          context.saveCheckpoint({ run: "adopt-1" });
          await held.promise;
          throw new Error("host stopped before finish");
        },
      }),
    );
    const runningId = defined((await m.runner.run(request(project))).record).id;
    const file = fileOf(m, project, runningId);
    await vi.waitFor(() => {
      expect(readCheckpoint(file)).toEqual({ run: "adopt-1" });
    });
    m.runner.dispose();
    held.resolve();
    await settle();
    expect(m.store.getRecord(project, runningId).status).toBe("running");

    // Simulate a fresh service that did not run `recover()` at boot and now calls `recoverProject(project)`.
    const next = startModules(undefined, { after: m });
    const uncheckpointed = next.store.append(project, {
      parents: [runningId],
      kind: "operation",
      component: "image",
      operation: "image.follow",
      operation_version: "1",
      ...userOrigin(),
      params: { prompt: "orphan" },
      inputs: [],
      outputs: [],
      based_on: null,
      supersedes: [],
      deterministic: false,
      status: "pending",
    }).id;
    next.runner.registerOperation(
      follow({
        execute: (context) => {
          seen.push(context.checkpoint);
          return Promise.resolve({ outputs: [] });
        },
      }),
    );
    await next.runner.recoverProject(project);
    await vi.waitFor(() => {
      expect(next.store.getRecord(project, runningId).status).toBe("done");
    });
    expect(seen).toEqual([{ run: "adopt-1" }]);
    expect(next.store.getRecord(project, uncheckpointed).status).toBe("cancelled");
  });
});
