/**
 * The storage plugin as the `csStorage` Cordis service: copies a project's own folder to an S3-compatible bucket as a
 * replica (`mirror.ts`; the local folder stays the original), checks that the bucket can be written, read and deleted
 * from (`check.ts`), and, while dsh's Connection is mounted, answers the routes of the signed-in user's screens
 * (`routes.ts`). There is no agent tool and no operation. Stage plan: `docs/PLAN_2-8.md` ("3. S3 복제").
 *
 * The keys live in DSH's credential store; the settings hold only their reference names, and the keys are resolved at
 * every request (`credentials.ts`) and never kept.
 *
 * @module @cs/storage
 */
import type {} from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-client-connection";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import type { ProjectId } from "@cs/project/types";
import { runCheck } from "./check.ts";
import { resolveKeys, type KeyEnvironment } from "./credentials.ts";
import { Mirrors } from "./mirror.ts";
import { storageRoutes } from "./routes.ts";
import { createS3, S3Error, type S3Client } from "./s3.ts";
import { ROUTE_MESSAGES } from "./strings.ts";
import type {
  Config as StorageConfig,
  MirrorJob,
  S3Config,
  StorageCheck,
  StorageStatus,
} from "./types.ts";

export * from "./types.ts";
export {
  S3Error,
  createS3,
  checkConfig,
  type S3Client,
  type S3Credentials,
  type S3Deps,
} from "./s3.ts";
export { planFiles, STOP_AFTER_FAILURES, type PlannedFile } from "./mirror.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The storage plugin: copies of project folders in an S3-compatible bucket. */
    csStorage: CsStorage;
  }
}

/** `csStorage` plugin configuration. */
export type Config = StorageConfig;

const s3Group = z.object({
  endpoint: z.string().required(),
  region: z.string().default("us-east-1"),
  bucket: z.string().required(),
  prefix: z.string().default(""),
  pathStyle: z.boolean().default(false),
  accessKeyEnv: z.string().role("credential-ref").required(),
  secretKeyEnv: z.string().role("credential-ref").required(),
});
// `.default(undefined)` keeps an absent group absent, which is how dsh declares an optional group; the widening cast is
// the one dsh's own plugins use (tool-subagent's `allowedAgentPresets`).
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- widening to include undefined.
const optionalS3 = s3Group as z<S3Config | undefined>;

/** Loader validation. */
export const Config: z<Config> = z.object({
  s3: optionalS3.default(undefined),
});

/**
 * @param value - a service read by name.
 * @returns whether it has the one method of DSH's launch environment that the key lookup uses.
 */
function isKeyEnvironment(value: unknown): value is KeyEnvironment {
  return (
    typeof value === "object" && value !== null && "get" in value && typeof value.get === "function"
  );
}

/**
 * @param endpoint - the configured endpoint.
 * @returns it without anything but the scheme, host and path, for the screen; a placeholder when it is not an address.
 */
function shownEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return "(not an address)";
  }
}

/** The storage plugin. */
export default class CsStorage extends Service {
  static inject = ["csProject"];
  static Config = Config;

  private readonly settings: S3Config | undefined;
  private readonly mirrors: Mirrors;
  private readonly makeClient: () => S3Client;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csStorage");
    const log = ctx.logger("csStorage");
    this.settings = config.s3;
    // DSH's launch environment, read when no credential service is mounted; read by name and checked by shape.
    const launchEnvironment = (): KeyEnvironment | undefined => {
      const service: unknown = ctx.get("launchEnvironment");
      return isKeyEnvironment(service) ? service : undefined;
    };
    this.makeClient = () => {
      const s3 = this.settings;
      if (s3 === undefined) {
        throw new S3Error(
          "config",
          "No bucket is configured: the cs-storage settings have no `s3` group.",
        );
      }
      return createS3(s3, {
        // Resolved at every request and never kept: the secrets live in DSH's credential store.
        credentials: () => resolveKeys(ctx.get("credentials"), s3, launchEnvironment()),
        fetch: (input, init) => globalThis.fetch(input, init),
      });
    };
    this.mirrors = new Mirrors({
      folderOf: (project) => ctx.csProject.openProject(project).path,
      client: this.makeClient,
      onInternalError: (error) => {
        log.warn(error);
      },
    });
    ctx.effect(
      () =>
        ctx.csProject.beforeRemoveProject(async (project) => {
          await this.mirrors.stop(project);
        }),
      "csStorage project removal",
    );
    ctx.effect(
      () => async () => {
        await this.mirrors.dispose();
      },
      "csStorage jobs",
    );
    ctx.inject(["connection"], (connected) => {
      const routes = storageRoutes({
        configured: () => this.settings !== undefined,
        status: () => this.status(),
        check: () => this.check(),
        mirror: (project) => this.mirror(project),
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
        }, `csStorage ${route.path}`);
      }
    });
  }

  /** @returns whether a bucket is configured, where copies go (no credentials, no reference names), and the jobs. */
  status(): StorageStatus {
    const s3 = this.settings;
    return {
      configured: s3 !== undefined,
      target:
        s3 === undefined
          ? null
          : { endpoint: shownEndpoint(s3.endpoint), bucket: s3.bucket, prefix: s3.prefix },
      jobs: this.mirrors.list(),
    };
  }

  /** @returns the health check's answer; `configure` failed when no bucket is configured. */
  check(): Promise<StorageCheck> {
    if (this.settings === undefined) {
      return Promise.resolve({
        ok: false,
        failed: "configure",
        message: ROUTE_MESSAGES.notConfigured,
      });
    }
    return runCheck(this.makeClient);
  }

  /**
   * Start copying a project's folder to the bucket, or answer the job that is copying it.
   * @param project - the project.
   * @returns the job as it is now; a job that failed at once when no bucket is configured.
   * @throws ProjectError `unknown_project`.
   */
  mirror(project: ProjectId): MirrorJob {
    return this.mirrors.start(project);
  }

  /**
   * @param project - a project.
   * @returns its running or last job since the service started, or null.
   */
  job(project: ProjectId): MirrorJob | null {
    return this.mirrors.job(project);
  }
}
