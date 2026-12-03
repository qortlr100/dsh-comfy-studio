/**
 * The preset plugin as the `csPreset` Cordis service. Presets are the user's saved rules and notes for the agent;
 * they live in the dsh home's storage (the domain {@link presetDomain}), not in a project, and apply everywhere.
 *
 * The service opens the domain, binds the store (`store.ts`, every rule) to its three tables, and wires:
 * - the agent tools `cs_preset_update` and `cs_preset_create` on the dsh `tools` service (`tools.ts`);
 * - one dsh skill per enabled preset, the `cs:presets` prompt section while `systemPrompt` is mounted, and the
 *   decisions message at `agent/pre-step` while the agent registry is mounted (`agent-context.ts`);
 * - the view routes on the Connection while it is mounted (`routes.ts`).
 * Without `storageDomain`, `skills` or `tools` the plugin does not start.
 *
 * The design is `docs/archive/PLAN_2-3f.md`.
 *
 * @module @cs/preset
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-skill";
import { defineDomain, domainTable, type KvTable } from "@deepseek-ai/dsh-storage-domain";
import type {} from "@deepseek-ai/dsh-system-prompt";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";
import type { z as zod } from "zod";
import {
  registerDecisionMessages,
  registerPresetSection,
  registerPresetSkills,
} from "./agent-context.ts";
import { presetRoutes } from "./routes.ts";
import { presetSchema, proposalSchema, versionSchema } from "./schemas.ts";
import {
  PresetStore,
  type DecideResult,
  type PresetChange,
  type StoreTable,
  type TemplatesResult,
} from "./store.ts";
import { presetTools } from "./tools.ts";
import { PRESET_DOMAIN } from "./types.ts";
import type {
  Preset,
  PresetCreateBody,
  PresetProposal,
  PresetProposalStatus,
  PresetUpdateBody,
  PresetVersion,
} from "./types.ts";

export * from "./types.ts";
export {
  PresetError,
  PresetStore,
  presetInfo,
  versionInfo,
  type CallOrigin,
  type DecideResult,
  type PresetChange,
  type ProposeOutcome,
  type ProposeReason,
  type TemplatesResult,
} from "./store.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The presets: the user's saved rules and notes for the agent. */
    csPreset: CsPreset;
  }
}

/**
 * The domain's name: the contract's `PRESET_DOMAIN`. It must match the storage unit name rule `^[a-z][a-z0-9_]*$` of
 * dsh 0.2.2-rc.5 (`UNIT_NAME_RE` in `@deepseek-ai/dsh-storage`), or `defineDomain` throws when this module loads.
 */
export const PRESET_DOMAIN_NAME = PRESET_DOMAIN;

/** The storage domain: three tables, one JSON file per record under `$DSH_HOME/storages/cs_presets/`. */
export const presetDomain = defineDomain({
  name: PRESET_DOMAIN_NAME,
  version: 1,
  layout: "per-record",
  // A record that no longer matches its schema is moved aside (kept on disk) and logged instead of keeping every
  // preset from loading.
  invalidRecords: "backup-and-skip",
  tables: {
    presets: domainTable<string, Preset>(presetSchema),
    versions: domainTable<string, PresetVersion>(versionSchema),
    proposals: domainTable<string, PresetProposal>(proposalSchema),
  },
});

/** `csPreset` plugin configuration. */
export interface Config {
  /** Order of the `cs:presets` section in the system prompt; before the project section at 4900. */
  promptSectionOrder: number;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  promptSectionOrder: z.number().default(4800),
});

/**
 * A domain table as the store's table; every record is parsed with its schema before it is written, because the
 * domain validates only when it opens.
 * @param table - the domain table.
 * @param schema - the record schema.
 * @returns the store table.
 */
function bindTable<V>(table: KvTable<string, V>, schema: zod.ZodType<V>): StoreTable<V> {
  return {
    get: (key) => table.get(key),
    entries: () => table.entries(),
    put: (key, value) => table.put(key, schema.parse(value)),
    delete: (key) => table.delete(key),
    update: (key, fn) => table.update(key, (current) => schema.parse(fn(current))),
  };
}

/**
 * The turn a tool call belongs to: the calling session and its DSH turn number, as the project layer reads it.
 * @param ctx - a context that may hold the `agents` registry.
 * @param exec - the call.
 * @returns the turn number as a string, or null outside any turn.
 */
function turnOf(ctx: Context, exec: Pick<ToolRunContext, "agent">): string | null {
  const session = exec.agent?.session;
  const turn =
    session === undefined ? undefined : ctx.get("agents")?.turnBoundaryOf(session).lastTurn;
  return turn === undefined || turn === 0 ? null : String(turn);
}

/** The preset service. */
export default class CsPreset extends Service {
  static inject = ["storageDomain", "skills", "tools"];
  static Config = Config;

  private readonly config: Config;
  private store: PresetStore | null = null;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csPreset");
    this.config = config;
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx;
    const log = ctx.logger("csPreset");
    const domain = await ctx.storageDomain.open(presetDomain);
    try {
      ctx.effect(
        () => async () => {
          this.store = null;
          await domain.close();
        },
        "csPreset domain",
      );
    } catch (error) {
      // The plugin went away while the domain opened.
      await domain.close();
      throw error;
    }
    const store = new PresetStore(
      {
        presets: bindTable(domain.table("presets"), presetSchema),
        versions: bindTable(domain.table("versions"), versionSchema),
        proposals: bindTable(domain.table("proposals"), proposalSchema),
      },
      {
        onListenerError: (error) => {
          log.warn(error);
        },
        onWriteError: (error) => {
          log.warn("a preset write after the change failed: %s", String(error));
        },
      },
    );
    this.store = store;
    registerPresetSkills(ctx, ctx.skills, store);
    const tools = ctx.tools;
    for (const definition of presetTools({ store, turnOf: (exec) => turnOf(ctx, exec) }))
      ctx.effect(() => tools.register(definition), `csPreset ${definition.name}`);
    ctx.inject(["systemPrompt"], (child) => {
      registerPresetSection(child, store, this.config.promptSectionOrder);
    });
    ctx.inject(["agents"], (child) => {
      registerDecisionMessages(child, store);
    });
    ctx.inject(["connection"], (connected) => {
      const routes = presetRoutes({
        store,
        onInternalError: (error) => {
          log.warn(error);
        },
      });
      for (const route of routes) {
        connected.effect(() => {
          const dispose = connected.connection.fetch.register(route);
          return async () => {
            await dispose();
          };
        }, `csPreset ${route.path}`);
      }
    });
  }

  /** @returns every preset, oldest first. */
  list(): Preset[] {
    return this.ready().list();
  }

  /** @returns the preset, or undefined. */
  get(id: string): Preset | undefined {
    return this.ready().get(id);
  }

  /** Create a preset as the user. @throws PresetError `invalid_params`, `name_taken`. */
  create(body: PresetCreateBody): Promise<Preset> {
    return this.ready().create(body);
  }

  /** Change a preset as the user. @throws PresetError `invalid_params`, `unknown_preset`, `name_taken`. */
  update(body: PresetUpdateBody): Promise<Preset> {
    return this.ready().update(body);
  }

  /** Delete a preset with its versions; its pending proposals end `failed`. @throws PresetError `unknown_preset`. */
  remove(id: string): Promise<void> {
    return this.ready().remove(id);
  }

  /** @returns the versions of a preset, newest first. @throws PresetError `unknown_preset`. */
  versions(id: string): PresetVersion[] {
    return this.ready().versions(id);
  }

  /** Bring back a version as the user. @throws PresetError `unknown_preset`, `unknown_version`, `name_taken`. */
  restore(id: string, seq: number): Promise<Preset> {
    return this.ready().restore(id, seq);
  }

  /** @returns the proposals, newest first, only those in `status` when given. */
  proposals(status?: PresetProposalStatus): PresetProposal[] {
    return this.ready().proposals(status);
  }

  /**
   * Decide a proposal as the user.
   * @throws PresetError `unknown_proposal`, `busy`.
   */
  decide(id: string, decision: "accept" | "reject"): Promise<DecideResult> {
    return this.ready().decide(id, decision, "user");
  }

  /** Add the built-in presets that are missing. @returns the presets created and the names skipped. */
  ensureTemplates(): Promise<TemplatesResult> {
    return this.ready().ensureTemplates();
  }

  /**
   * @param listener - called after each write with what changed.
   * @returns a function that removes it.
   */
  onChange(listener: (change: PresetChange) => void): () => void {
    return this.ready().onChange(listener);
  }

  /** @returns the store. @throws Error before the domain is open or after the plugin stopped. */
  private ready(): PresetStore {
    if (this.store === null) throw new Error("csPreset: the preset storage is not open.");
    return this.store;
  }
}
