/**
 * The ComfyUI generation provider, a host plugin without a service. It keeps one `graph` entry of the generation
 * catalog per registered server of a kind it can run on ({@link RUNNABLE_KINDS}), keyed
 * `{ primitive: "graph", provider: "comfy", target: <server ID> }`, and follows the server registry: on every change it
 * reads the list again and adds, removes or replaces entries, one reconciliation at a time. A run that started on an
 * entry that is then removed goes on with the backend it holds; a removed entry only takes no new runs. The entries
 * leave with the plugin. The design is `docs/PLAN_4-2.md` "만드는 것 1".
 *
 * @module @cs/comfy-provider
 */
import type {} from "@cs/catalog";
import type { ComfyServerKind } from "@cs/comfy/types";
import { RUNNABLE_SERVER_KINDS, type ServerView } from "@cs/comfy-servers/types";
import type { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { comfyEntry, type ComfyEntry } from "./entry.ts";
import { DEFAULT_TIMINGS, type RunTimings } from "./run.ts";

export { comfyEntry, describeServer, FACTS_TTL_MS, PROVIDER, type ComfyEntry } from "./entry.ts";
export {
  DEFAULT_TIMINGS,
  follow,
  LOST_RUN_MESSAGE,
  MAX_INPUT_BYTES,
  resumeGraph,
  type FollowMode,
  type RunTimings,
} from "./run.ts";
export { MESSAGE_CHARS } from "./text.ts";

/** The plugin's name. */
export const name = "cs-comfy-provider";

/** The services the plugin needs. */
export const inject = ["csCatalog", "csComfyServers"];

/**
 * The server kinds a run can go to: a self-hosted ComfyUI (`local`), Comfy Cloud (`cloud`) and a Modal gateway
 * (`modal`). RunPod Serverless is not one (the user chose so, 2026-11-30). The list lives with the registry's types
 * (`RUNNABLE_SERVER_KINDS`), where the settings screen reads it too. What differs between the kinds is in their
 * backends (a socket or polled progress, a release of the outputs, whether `knows` exists), not here; the design is
 * `docs/archive/PLAN_4-3.md`.
 */
export const RUNNABLE_KINDS: readonly ComfyServerKind[] = RUNNABLE_SERVER_KINDS;

/** Plugin configuration: how a run waits, in milliseconds, and how often it asks whether the server lost it. */
export type Config = Partial<RunTimings>;

/** Loader validation. */
export const Config: z<Config> = z.object({
  pollFirstMs: z.natural().min(1).default(DEFAULT_TIMINGS.pollFirstMs),
  pollMaxMs: z.natural().min(1).default(DEFAULT_TIMINGS.pollMaxMs),
  pollRampMs: z.natural().default(DEFAULT_TIMINGS.pollRampMs),
  pollRetryMs: z.natural().min(1).default(DEFAULT_TIMINGS.pollRetryMs),
  unreachableMs: z.natural().min(1).default(DEFAULT_TIMINGS.unreachableMs),
  cancelWaitMs: z.natural().min(1).default(DEFAULT_TIMINGS.cancelWaitMs),
  lostCheckEvery: z.natural().min(1).default(DEFAULT_TIMINGS.lostCheckEvery),
});

/** One registered entry, with the record it was made from. */
interface Held {
  server: ServerView;
  entry: ComfyEntry;
  remove: () => void;
}

/**
 * @param one - the record an entry was made from.
 * @param two - the record now.
 * @returns whether the entry must be made again: its name, kind or address changed.
 */
function replaces(one: ServerView, two: ServerView): boolean {
  return one.name !== two.name || one.kind !== two.kind || one.base_url !== two.base_url;
}

/**
 * Keep the catalog's entries in step with the server registry.
 * @param ctx - the plugin's context.
 * @param config - the timings of a run.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const timings: RunTimings = { ...DEFAULT_TIMINGS, ...Config(config) };
  const logger = ctx.logger("csComfyProvider");
  const log = (message: string): void => {
    logger.warn(message);
  };
  const held = new Map<string, Held>();
  let stopped = false;
  let running = false;
  let again = false;

  const reconcileOnce = async (): Promise<void> => {
    if (stopped) return;
    const servers = await ctx.csComfyServers.list();
    if (stopped) return;
    const wanted = new Map(
      servers.filter((server) => RUNNABLE_KINDS.includes(server.kind)).map((s) => [s.id, s]),
    );
    for (const [id, current] of held) {
      const server = wanted.get(id);
      if (server !== undefined && !replaces(current.server, server)) {
        // A change of the secrets or the record's time: the entry stays, what it read is read again.
        if (server.updated_at !== current.server.updated_at) {
          current.entry.invalidate();
          current.server = server;
        }
        continue;
      }
      held.delete(id);
      current.remove();
    }
    for (const [id, server] of wanted) {
      if (held.has(id)) continue;
      const entry = comfyEntry(server, {
        open: (target) => ctx.csComfyServers.open(target),
        families: {
          declared: (target, folder, file) =>
            ctx.csComfyServers.declaredFamily(target, folder, file),
          declare: (target, folder, file, family) =>
            ctx.csComfyServers.declareFamily(target, folder, file, family),
        },
        log,
        timings,
      });
      held.set(id, { server, entry, remove: ctx.csCatalog.register(entry) });
    }
  };

  /** Reconcile now, or once more after the reconciliation that runs; never two at once. */
  const reconcile = (): void => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    void (async () => {
      try {
        do {
          again = false;
          try {
            await reconcileOnce();
          } catch (error) {
            logger.warn(
              "the ComfyUI servers could not be read: %s",
              error instanceof Error ? error.message : String(error),
            );
          }
        } while (again);
      } finally {
        running = false;
      }
    })();
  };

  ctx.effect(() => {
    const unlisten = ctx.csComfyServers.onChanged(reconcile);
    reconcile();
    return () => {
      stopped = true;
      unlisten();
      for (const current of held.values()) current.remove();
      held.clear();
    };
  }, "csComfyProvider entries");
}
