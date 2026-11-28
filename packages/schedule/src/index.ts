/**
 * The schedule feature component as the `csSchedule` Cordis service. It registers the `sched` component with its
 * reducer, and its four operations while the dsh `schedule` service is mounted: an agent creates, changes and lists
 * the schedules made in its project, and deleting one is a proposal the user accepts. Removing a project pauses its
 * schedules. The design is `docs/archive/PLAN_2-3i.md`.
 *
 * @module @cs/schedule
 */
import type {} from "@deepseek-ai/dsh-schedule";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { pauseOwned, scheduleOperations } from "./operations.ts";
import { sliceOf } from "./read.ts";
import { schedReducer } from "./reducer.ts";
import { SCHED_COMPONENT, type SchedSlice } from "./types.ts";

export * from "./types.ts";
export type { OperationDeps, SchedulePort } from "./operations.ts";

declare module "@cs/project/types" {
  interface ComponentStates {
    /** The schedules this project made; absent while the schedule component is not loaded. */
    sched?: SchedSlice;
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The schedule feature component: agent tools over the dsh schedule service. */
    csSchedule: CsSchedule;
  }
}

/** `csSchedule` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The schedule feature component. */
export default class CsSchedule extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csSchedule");
    ctx.effect(() => ctx.csProject.registerComponent(SCHED_COMPONENT), "csSchedule component");
    ctx.effect(
      () => ctx.csProject.registerReducer(SCHED_COMPONENT, schedReducer),
      "csSchedule reducer",
    );
    // A removed project's schedules would go on delivering prompts into a folder that no project owns: pause them.
    // They come back under the project's control if the folder becomes a project again.
    ctx.effect(
      () =>
        ctx.csProject.beforeRemoveProject(async (project) => {
          const schedule = ctx.get("schedule");
          if (schedule === undefined) return;
          await pauseOwned(schedule, sliceOf(ctx.csProject.getState(project)));
        }),
      "csSchedule pause on project removal",
    );
    // The operations (and so the agent tools) exist only while dsh's schedule service does.
    ctx.inject(["schedule"], (child) => {
      const schedule = child.schedule;
      for (const spec of scheduleOperations({ schedule: () => schedule })) {
        child.effect(() => ctx.csProject.registerOperation(spec), `csSchedule ${spec.name}`);
      }
    });
  }
}
