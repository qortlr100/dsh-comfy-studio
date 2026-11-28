/**
 * The export plugin as the `csExport` Cordis service. While dsh's Connection is mounted it registers the routes that
 * give the signed-in user a ZIP of a project: the export (what every component contributes as files a person can
 * read, `routes.ts`) and the backup (the project's own folder as it is). The routes are not agent tools and no
 * operation is registered: an export changes nothing in the project. The design is `docs/PLAN_2-8.md`.
 *
 * @module @cs/export
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import z from "@deepseek-ai/schemastery";
import { exportRoutes } from "./routes.ts";
import { zipStream } from "./zip.ts";

export * from "./types.ts";
export {
  backupEntries,
  checkBackupRoot,
  collectMissing,
  UnsafeFolderError,
  exportEntries,
  lineBoundary,
  type ArchiveDeps,
  type MissingFile,
} from "./archive.ts";
export { exportRoutes, fileTitle, type RouteDeps } from "./routes.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The export plugin: the routes of the project's export and backup. */
    csExport: CsExport;
  }
}

/** `csExport` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The export plugin. */
export default class CsExport extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csExport");
    const log = ctx.logger("csExport");
    ctx.inject(["connection"], (connected) => {
      const routes = exportRoutes({
        archive: { project: ctx.csProject },
        zip: zipStream,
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
        }, `csExport ${route.path}`);
      }
    });
  }
}
