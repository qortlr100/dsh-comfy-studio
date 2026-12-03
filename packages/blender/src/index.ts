/**
 * The Blender render feature component as the `csBlender` Cordis service. It always registers the `blender` component
 * and its reducer, so a project whose history holds Blender records reads its state whatever the configuration, and it
 * registers `blender.render`, `blender.settings` and `blender.status` only while a usable worker address is configured
 * (`baseURL`, from `CS_BLENDER_URL`): a tool that could only refuse would still be called. The design is
 * `docs/archive/PLAN_2-7.md` and `docs/archive/PLAN_5-0.md`.
 *
 * When DSH or the plugin stops, running renders are left untouched on the worker; `blender.render` is `resumable`,
 * so once the host starts again with the worker configured, the project layer resumes the record from its checkpoint
 * and collects its outputs.
 *
 * @module @cs/blender
 */
import type {} from "@cs/canvas";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { checkBaseURL, createWorker, type WorkerClient } from "./client.ts";
import { blenderOperations } from "./operations.ts";
import { blenderReducer } from "./reducer.ts";
import { RenderRegistry } from "./render.ts";
import {
  BLENDER_COMPONENT,
  BLENDER_OPERATIONS,
  BLENDER_TIMING,
  type Config as BlenderConfig,
} from "./types.ts";

export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The Blender render feature component: renders scripts on the render worker into project assets. */
    csBlender: CsBlender;
  }
}

/** `csBlender` plugin configuration. */
export type Config = BlenderConfig;

/** Loader validation. */
export const Config: z<Config> = z.object({
  baseURL: z.string(),
  pollMs: z.natural().min(10).default(BLENDER_TIMING.pollMs),
});

/** The Blender render feature component. */
export default class CsBlender extends Service {
  static inject = ["csProject"];
  static Config = Config;

  /** The worker's client; null when no usable address is configured (the render operations are then not registered). */
  readonly worker: WorkerClient | null;
  /** The renders of this process that have not ended. */
  readonly renders: RenderRegistry = new RenderRegistry();

  constructor(ctx: Context, config: Config) {
    super(ctx, "csBlender");
    ctx.effect(() => ctx.csProject.registerComponent(BLENDER_COMPONENT), "csBlender component");
    ctx.effect(
      () => ctx.csProject.registerReducer(BLENDER_COMPONENT, blenderReducer),
      "csBlender reducer",
    );
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [BLENDER_OPERATIONS.render],
            kind: "blender",
            column: 2,
          }),
        "csBlender canvas nodes",
      );
    });
    const logger = ctx.logger("csBlender");
    const configured = config.baseURL?.trim() ?? "";
    let worker: WorkerClient | null = null;
    if (configured !== "") {
      const checked = checkBaseURL(configured);
      if ("problem" in checked) {
        logger.warn("%s The Blender render tools are not registered.", checked.problem);
      } else {
        worker = createWorker(configured, { fetch: globalThis.fetch });
      }
    }
    this.worker = worker;
    if (worker === null) return;

    const specs = blenderOperations({
      worker,
      assets: ctx.csProject.assets(),
      registry: this.renders,
      ...(config.pollMs === undefined ? {} : { timing: { pollMs: config.pollMs } }),
      onWarning: (message) => {
        logger.warn("%s", message);
      },
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csBlender ${spec.name}`);
    }
  }
}
