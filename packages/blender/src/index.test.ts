/**
 * The `csBlender` plugin: it always registers the component and its reducer, and the three operations only with a
 * usable worker address; a project whose history holds Blender records still reads its state without one.
 */
import { defined, userOrigin } from "@cs/project/testing/support";
import { describe, expect, it, vi } from "vitest";
import CsBlender from "./index.ts";
import { mountProject } from "./testing/mount.ts";
import { startFake } from "./testing/support.ts";
import { BLENDER_OPERATIONS } from "./types.ts";

/** The names of the component's registered operations. */
function blenderOperations(base: Awaited<ReturnType<typeof mountProject>>): string[] {
  return base.csProject
    .listOperations()
    .map((spec) => spec.name)
    .filter((name) => name.startsWith("blender."))
    .toSorted();
}

describe("csBlender", () => {
  it("registers the operations with a usable address", async () => {
    const fake = await startFake();
    const base = await mountProject();

    await base.context.plugin(CsBlender, { baseURL: fake.url }).await();

    expect(blenderOperations(base)).toEqual(
      [
        BLENDER_OPERATIONS.render,
        BLENDER_OPERATIONS.settings,
        BLENDER_OPERATIONS.status,
      ].toSorted(),
    );
    expect(base.context.csBlender.worker).not.toBeNull();
    expect(base.csProject.getState(base.project).components.blender).toEqual({
      settings: { agent_run: false },
    });
  });

  it("registers only the component and the reducer without a usable address", async () => {
    for (const baseURL of [
      undefined,
      "",
      "ftp://render.example.test",
      "http://user:pw@render.example.test",
    ]) {
      const base = await mountProject();
      await base.context.plugin(CsBlender, baseURL === undefined ? {} : { baseURL }).await();

      expect(blenderOperations(base)).toEqual([]);
      expect(base.context.csBlender.worker).toBeNull();
      expect(base.csProject.getState(base.project).components.blender).toEqual({
        settings: { agent_run: false },
      });
      expect(() => base.csProject.registerComponent("blender")).toThrow();
    }
  });

  it("reads a project with Blender records when the operations are gone", async () => {
    const fake = await startFake();
    const base = await mountProject();
    const plugin = base.context.plugin(CsBlender, { baseURL: fake.url });
    await plugin.await();
    const run = (operation: string, params: Record<string, unknown>) =>
      base.csProject.run({ ...userOrigin(), project: base.project, operation, params, inputs: [] });
    await run(BLENDER_OPERATIONS.settings, { agent_run: true });
    const queued = defined((await run(BLENDER_OPERATIONS.render, { script: "import bpy" })).record);
    await base.csProject.wait(base.project, [queued.id]);
    expect(base.csProject.getRecord(base.project, queued.id).status).toBe("done");
    expect(base.csProject.getState(base.project).components.blender?.settings.agent_run).toBe(true);

    await plugin.dispose();
    await base.context.plugin(CsBlender, {}).await();

    expect(blenderOperations(base)).toEqual([]);
    const state = base.csProject.getState(base.project);
    expect(state.components.proj.records.find((record) => record.id === queued.id)?.status).toBe(
      "done",
    );
    // The setting is a record outside the history; while its operation is not registered the reducer does not see
    // it, so the slice falls back to its default.
    expect(state.components.blender).toEqual({ settings: { agent_run: false } });
  });

  it("leaves a running render untouched on the worker when the plugin goes down", async () => {
    const fake = await startFake();
    fake.mode = { kind: "hold-running" };
    const base = await mountProject();
    const plugin = base.context.plugin(CsBlender, { baseURL: fake.url, pollMs: 10 });
    await plugin.await();
    const queued = defined(
      (
        await base.csProject.run({
          ...userOrigin(),
          project: base.project,
          operation: BLENDER_OPERATIONS.render,
          params: { script: "import bpy" },
          inputs: [],
        })
      ).record,
    );
    await vi.waitFor(() => {
      expect(fake.jobs.size).toBe(1);
      expect(fake.only().state).toBe("running");
    });
    const job = fake.only().id;
    expect(base.context.csBlender.renders.size).toBe(1);

    await plugin.dispose();

    expect(fake.calls("POST", new RegExp(`^/jobs/${job}/cancel$`))).toEqual([]);
    expect(fake.deleted).toEqual([]);
    expect(fake.only().state).toBe("running");
    expect(base.csProject.getRecord(base.project, queued.id).status).toBe("running");

    // Releasing the worker lets the in-flight execution in this process finish cleanly.
    fake.release();
    await base.csProject.wait(base.project, [queued.id]);
    expect(base.csProject.getRecord(base.project, queued.id).status).toBe("done");
    expect(fake.deleted).toEqual([job]);
  });
});
