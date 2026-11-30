/**
 * The ComfyUI server registry as the `csComfyServers` Cordis service. The servers the user
 * registered belong to no project: their records live in the dsh home's storage (the domain
 * {@link serversDomain}, one JSON file per server, never a secret), and each server's secrets in
 * dsh's credential store (`registry.ts`).
 *
 * The service opens the domain, binds the registry to its table and the credential service, and
 * registers the settings screen's routes on the Connection while it is mounted (`routes.ts`). It
 * registers no agent tool and no project operation: servers and keys are the user's alone.
 * Without `storageDomain` or `credentials` the plugin does not start.
 *
 * Other plugins (the generation provider of 4-2) use {@link CsComfyServers.list},
 * {@link CsComfyServers.get}, {@link CsComfyServers.open}, {@link CsComfyServers.backend} and
 * {@link CsComfyServers.onChanged}.
 *
 * The design is `docs/archive/PLAN_4-1.md`.
 *
 * @module @cs/comfy-servers
 */
import type { ComfyBackend } from "@cs/comfy/backend";
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-credentials";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import z from "@deepseek-ai/schemastery";
import { createBackend } from "./backend.ts";
import { serverRoutes } from "./routes.ts";
import { recordSchema, storedValueSchema } from "./schemas.ts";
import { ServerRegistry } from "./registry.ts";
import { scrubText, secretForms } from "./scrub.ts";
import { SERVERS_DOMAIN, type ServerId, type ServerView } from "./types.ts";

export * from "./types.ts";
export { ServerError, STATUS_OF } from "./errors.ts";
export { createBackend, type BackendFactory, type ServerConnection } from "./backend.ts";
export { scrubMessage } from "./scrub.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The ComfyUI servers the user registered, and the backend of each. */
    csComfyServers: CsComfyServers;
  }
}

/**
 * The storage domain: one table, one JSON file per server under
 * `$DSH_HOME/storages/cs_comfy_servers/servers/`. The name must match the storage unit name rule
 * `^[a-z][a-z0-9_]*$` of dsh 0.2.2-rc.5, or `defineDomain` throws when this module loads.
 */
export const serversDomain = defineDomain({
  name: SERVERS_DOMAIN,
  version: 1,
  layout: "per-record",
  // The table takes any JSON value, so dsh never moves a record aside when the domain opens: a
  // record that no longer matches `recordSchema` stays in the table, where the registry's own
  // parse leaves it out of the list (reported by its key) and a delete still removes it together
  // with its secrets. With a strict schema here, such a record would vanish from the table while
  // its `CS_COMFY_<ID>_*` secrets stayed in the credential store with nothing to remove them.
  // Every write is parsed with `recordSchema` (below).
  tables: {
    servers: domainTable<string, unknown>(storedValueSchema),
  },
});

/**
 * One stored server opened for a use (a run, a lookup): its view, its backend with the secrets
 * resolved when it was opened, and the function that removes those secrets from a text.
 */
export interface OpenedServer {
  server: ServerView;
  backend: ComfyBackend;
  /**
   * Remove every form of the server's secrets (as resolved when it was opened) and any bearer
   * credential from a text, on one line. It does not cut the text; an empty text stays empty.
   * @param text - a text a client, a server or a library made.
   * @returns the text fit to leave the host, as far as this server's secrets go.
   */
  scrub: (text: string) => string;
}

/** `csComfyServers` plugin configuration. */
export interface Config {
  /** The longest a connection test or a model listing waits for the server, in milliseconds. */
  testTimeoutMs: number;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  testTimeoutMs: z.number().min(1000).default(20_000),
});

/** The server registry service. */
export default class CsComfyServers extends Service {
  static inject = ["storageDomain", "credentials"];
  static Config = Config;

  private readonly config: Config;
  private registry: ServerRegistry | null = null;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csComfyServers");
    this.config = Config(config);
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx;
    const log = ctx.logger("csComfyServers");
    const domain = await ctx.storageDomain.open(serversDomain);
    try {
      ctx.effect(
        () => async () => {
          this.registry = null;
          await domain.close();
        },
        "csComfyServers domain",
      );
    } catch (error) {
      // The plugin went away while the domain opened.
      await domain.close();
      throw error;
    }
    const table = domain.table("servers");
    const registry = new ServerRegistry(
      {
        get: (key) => table.get(key),
        entries: () => table.entries(),
        put: (key, value) => table.put(key, recordSchema.parse(value)),
        delete: (key) => table.delete(key),
      },
      ctx.credentials,
      {
        onInvalidRecord: (key) => {
          log.warn("the stored server record %s does not parse and is left out", key);
        },
        onWriteError: (message) => {
          log.warn("a server registry write failed: %s", message);
        },
        onListenerError: (error) => {
          log.warn(error);
        },
      },
    );
    this.registry = registry;
    ctx.inject(["connection"], (connected) => {
      const routes = serverRoutes({
        registry,
        createBackend,
        timeoutMs: this.config.testTimeoutMs,
        onInternalError: (message) => {
          log.warn("a server route failed: %s", message);
        },
      });
      for (const route of routes) {
        connected.effect(() => {
          const dispose = connected.connection.fetch.register(route);
          return async () => {
            await dispose();
          };
        }, `csComfyServers ${route.path}`);
      }
    });
  }

  /** @returns every server with whether each secret of its kind is stored, oldest first. */
  list(): Promise<ServerView[]> {
    return this.ready().list();
  }

  /** @returns the server, or undefined. */
  get(id: ServerId): Promise<ServerView | undefined> {
    return this.ready().get(id);
  }

  /**
   * Build the backend of a stored server, with its secrets resolved now. Build one per use (a
   * run, a test): a changed key or address reaches the next one.
   * @param id - the server.
   * @returns the `@cs/comfy` backend for its kind.
   * @throws ServerError `unknown_server`; `secret_missing` with `slot` naming the slot that has no
   *   value; `storage_failed` when the credential store cannot be read.
   */
  async backend(id: ServerId): Promise<ComfyBackend> {
    return createBackend(await this.ready().connection(id));
  }

  /**
   * Open a stored server for one use: its view, and its backend and scrubber with its secrets
   * resolved once, now. The caller never sees a secret; it passes every text it reports about the
   * server (a failure, a server's answer) through `scrub`. Open one per use, as with `backend`.
   * @param id - the server.
   * @returns the server, its backend and its scrubber.
   * @throws ServerError `unknown_server`; `secret_missing` with `slot` naming the slot that has no
   *   value; `storage_failed` when the credential store cannot be read.
   */
  async open(id: ServerId): Promise<OpenedServer> {
    const registry = this.ready();
    const server = await registry.view(registry.require(id));
    const connection = await registry.connection(id);
    const forms = secretForms(Object.values(connection.secrets));
    return {
      server,
      backend: createBackend(connection),
      scrub: (text) => scrubText(text, forms, Number.POSITIVE_INFINITY),
    };
  }

  /**
   * @param listener - called after each save or delete of a server (a change of its fields or
   *   its secrets). Read the list again; the call carries nothing.
   * @returns a function that removes it.
   */
  onChanged(listener: () => void): () => void {
    return this.ready().onChanged(listener);
  }

  /** @returns the registry. @throws Error before the domain is open or after the plugin stopped. */
  private ready(): ServerRegistry {
    if (this.registry === null) throw new Error("csComfyServers: the server storage is not open.");
    return this.registry;
  }
}
