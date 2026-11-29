/**
 * The Blender render feature component as the `csBlender` Cordis service. It always registers the `blender` component
 * and its reducer, so a project whose history holds Blender records reads its state whatever the configuration, and it
 * registers `blender.render`, `blender.settings` and `blender.status` only while a usable worker address is configured
 * (`baseURL`, from `CS_BLENDER_URL`): a tool that could only refuse would still be called. The design is
 * `docs/archive/PLAN_2-7.md`.
 *
 * When the plugin goes down, renders still running are cancelled and deleted on the worker (best effort), and their
 * records fail with `plugin_stopped`. A process that dies without going down leaves its jobs on the worker; the project
 * layer ends their records `cancelled` at the next start.
 *
 * @module @cs/blender
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { checkBaseURL, createWorker, type WorkerClient } from "./client.ts";
import { blenderOperations } from "./operations.ts";
import { blenderReducer } from "./reducer.ts";
import { RenderRegistry } from "./render.ts";
import { BLENDER_COMPONENT, type Config as BlenderConfig } from "./types.ts";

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

    // Renders still running when the plugin goes down are cancelled and deleted on the worker.
    const lifetime = new AbortController();
    ctx.effect(
      () => () => {
        lifetime.abort();
      },
      "csBlender stop renders",
    );
    const specs = blenderOperations({
      worker,
      assets: ctx.csProject.assets(),
      registry: this.renders,
      lifetime: lifetime.signal,
      onWarning: (message) => {
        logger.warn("%s", message);
      },
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csBlender ${spec.name}`);
    }
  }
}
