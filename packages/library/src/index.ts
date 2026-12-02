/**
 * The cross-episode shared library as the `csLibrary` Cordis service. Keeps metadata for workflows,
 * characters, locations, and visual styles in `$DSH_HOME/storages/cs_library/` and content-addressed
 * blobs in `$DSH_HOME/cs-library-blobs/<sha256>`. Registers owner-only HTTP routes and the
 * read-only `cs_library_list` agent tool. Independent of `@cs/project`.
 *
 * @module @cs/library
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import type {} from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";
import { FileBlobStore } from "./blobs.ts";
import { libraryRoutes } from "./routes.ts";
import {
  LibraryStore,
  storedValueSchema,
  type LibraryKindProvider,
  type PublishInput,
} from "./store.ts";
import { libraryTools } from "./tools.ts";
import {
  LIBRARY_DOMAIN,
  type LibraryItem,
  type LibraryItemInfo,
  type LibraryKind,
} from "./types.ts";

export * from "./types.ts";
export { LibraryError, SHA256_RE, hashBlobBytes } from "./blobs.ts";
export {
  LIBRARY_ID_RE,
  cleanLibraryName,
  itemInfo,
  maxNameChars,
  nameKey,
  type LibraryBlobStager,
  type LibraryExtractedItem,
  type LibraryKindProvider,
  type PublishInput,
  type StagedBlobInput,
} from "./store.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Cross-episode shared library for workflows, characters, locations, and visual styles. */
    csLibrary: CsLibrary;
  }
}

/** `csLibrary` storage domain under `$DSH_HOME/storages/cs_library/items/`. */
export const libraryDomain = defineDomain({
  name: LIBRARY_DOMAIN,
  version: 1,
  layout: "per-record",
  tables: {
    items: domainTable<string, unknown>(storedValueSchema),
  },
});

/** `csLibrary` plugin configuration. */
export interface Config {
  /** Directory holding content-addressed shared blobs; defaults to `$DSH_HOME/cs-library-blobs`. */
  blobsDir?: string;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  blobsDir: z.string(),
});

/** Cross-episode shared library service. */
export default class CsLibrary extends Service {
  static inject = ["storageDomain"];
  static Config = Config;

  private readonly config: Config;
  private store: LibraryStore | null = null;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csLibrary");
    this.config = Config(config);
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx;
    const log = ctx.logger("csLibrary");
    const blobsDir =
      this.config.blobsDir !== undefined && this.config.blobsDir !== ""
        ? this.config.blobsDir
        : dshHomePath("cs-library-blobs");
    const domain = await ctx.storageDomain.open(libraryDomain);
    try {
      ctx.effect(
        () => async () => {
          this.store = null;
          await domain.close();
        },
        "csLibrary domain",
      );
    } catch (error) {
      await domain.close();
      throw error;
    }
    const table = domain.table("items");
    const store = new LibraryStore(
      {
        get: (key) => table.get(key),
        entries: () => table.entries(),
        put: (key, value) => table.put(key, value),
        delete: (key) => table.delete(key),
      },
      new FileBlobStore(blobsDir),
      {
        onInvalidRecord: (key) => {
          log.warn("the stored shared library record %s does not parse and is left out", key);
        },
        onWriteError: (message) => {
          log.warn("a shared library cleanup write failed: %s", message);
        },
      },
    );
    this.store = store;

    ctx.inject(["connection"], (connected) => {
      const routes = libraryRoutes({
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
        }, `csLibrary ${route.path}`);
      }
    });

    ctx.inject(["tools"], (tooled) => {
      const definitions = libraryTools(store);
      for (const definition of definitions) {
        tooled.effect(() => tooled.tools.register(definition), `csLibrary ${definition.name}`);
      }
    });
  }

  /** Register a project-extraction adapter for one shared library kind. */
  registerProvider(provider: LibraryKindProvider): () => void {
    return this.ready().registerProvider(provider);
  }

  /** List shared items filtered optionally by kind and query words. */
  list(filter?: { kind?: LibraryKind; query?: string }): LibraryItemInfo[] {
    return this.ready().list(filter);
  }

  /** Get one shared item by ID, or undefined when missing. */
  get(id: string): LibraryItem | undefined {
    return this.ready().get(id);
  }

  /** Require one shared item by ID (and optional kind), throwing `LibraryError` otherwise. */
  require(id: string, expectedKind?: LibraryKind): LibraryItem {
    return this.ready().require(id, expectedKind);
  }

  /** True when the content-addressed blob digest exists on disk. */
  hasBlob(sha256: string): boolean {
    return this.ready().hasBlob(sha256);
  }

  /** Read and digest-verify a shared blob's bytes. */
  readBlob(sha256: string): Uint8Array {
    return this.ready().readBlob(sha256);
  }

  /** Publish or update a shared item extracted from a project item. */
  publish(input: PublishInput): Promise<LibraryItem> {
    return this.ready().publish(input);
  }

  /** Rename a shared library item and bump its revision. */
  rename(id: string, name: string): Promise<LibraryItem> {
    return this.ready().rename(id, name);
  }

  /** Delete a shared library item and garbage-collect unreferenced blobs. */
  remove(id: string): Promise<void> {
    return this.ready().remove(id);
  }

  private ready(): LibraryStore {
    if (this.store === null) throw new Error("csLibrary: the shared library storage is not open.");
    return this.store;
  }
}
