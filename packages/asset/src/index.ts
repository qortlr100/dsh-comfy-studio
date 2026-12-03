/**
 * The asset feature component as the `csAsset` Cordis service. It registers itself as the project layer's asset store
 * (the files of each project live in its own folder: see `store.ts`), the `asset` component with its reducer (the
 * project's asset library) and operations, and, while dsh's Connection is mounted, the routes that serve and receive
 * asset files (`routes.ts`). It also registers the `asset` mention kind (`mention.ts`) and imports the media a person
 * attaches in a project's chat (`chat-attachments.ts`; DSH's `attachments` service is optional). The ffmpeg service
 * `csFfmpeg` is optional: without it assets have no size, duration or thumbnail.
 *
 * The store follows DreamVerse `@dv/asset-pool` (MIT, commit ec0ac62760).
 *
 * @module @cs/asset
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import z from "@deepseek-ai/schemastery";
import type {} from "@cs/canvas";
import type {} from "@cs/ffmpeg";
import type { AssetId, ProjectId } from "@cs/project";
import { toolNameOf } from "@cs/project";
import { registerChatAttachments } from "./chat-attachments.ts";
import { assetExporter } from "./export.ts";
import { describeAsset } from "./mention.ts";
import { assetOperations } from "./operations.ts";
import { assetReducer } from "./reducer.ts";
import { assetRoutes } from "./routes.ts";
import { AssetFiles, probeMedia, type ImportMeta } from "./store.ts";
import { Thumbnails } from "./thumbs.ts";
import { ASSET_COMPONENT, ASSET_OPERATIONS, type StoredAsset } from "./types.ts";

export * from "./types.ts";
export {
  AssetFiles,
  probeMedia,
  type AssetFilesDeps,
  type ImportMeta,
  type MediaFacts,
} from "./store.ts";
export { Thumbnails, type FfmpegPort } from "./thumbs.ts";
export { assetRoutes, type RouteDeps } from "./routes.ts";
export {
  CHAT_IMPORT_WAIT_MS,
  ChatAttachments,
  chatMediaType,
  imageName,
  type AttachmentPaths,
  type ChatAttachmentDeps,
} from "./chat-attachments.ts";
export { describeAsset, type MentionDeps } from "./mention.ts";
export {
  SEGMENT_FILE,
  STILL_FILE,
  cutSegment,
  grabStill,
  parseStillAt,
  type AssetFfmpeg,
} from "./video-ops.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The asset feature component: the asset store, the library's operations and the file routes. */
    csAsset: CsAsset;
  }
}

/** `csAsset` plugin configuration. */
export interface Config {
  /** Base of the asset URLs that the agent and chat cards show, such as a tunnel origin; empty keeps them relative. */
  publicBaseUrl: string;
  /** The most bytes one upload may carry. */
  maxUploadBytes: number;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  publicBaseUrl: z.string().default(""),
  maxUploadBytes: z
    .natural()
    .min(1)
    .default(2 * 1024 * 1024 * 1024),
});

/** The asset feature component. */
export default class CsAsset extends Service {
  static inject = ["csProject"];
  static Config = Config;

  private readonly files: AssetFiles;
  private readonly thumbs: Thumbnails;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csAsset");
    const log = ctx.logger("csAsset");
    this.files = new AssetFiles({
      folderOf: (project) => ctx.csProject.openProject(project).path,
      folders: () => ctx.csProject.listProjects().map((info) => info.path),
      publicBaseUrl: config.publicBaseUrl,
    });
    this.thumbs = new Thumbnails({
      entry: (asset) => this.files.find(asset),
      path: (asset) => this.files.path(asset),
      thumbPath: (asset) => this.files.thumbPath(asset),
      ffmpeg: () => ctx.get("csFfmpeg"),
      warn: (message) => {
        log.warn(message);
      },
    });
    /** Add the media facts ffprobe reads to an asset; best effort, never rejects. */
    const probe = async (asset: AssetId): Promise<void> => {
      try {
        const ffmpeg = ctx.get("csFfmpeg");
        if (ffmpeg === undefined || !(await ffmpeg.available())) return;
        await probeMedia(this.files, ffmpeg, asset, (message) => {
          log.warn(message);
        });
      } catch (error) {
        log.warn(error);
      }
    };
    ctx.effect(
      () =>
        ctx.csProject.registerAssetStore({
          has: (asset) => this.files.has(asset),
          get: (asset, project) => this.files.facts(asset, project),
          read: (asset) => this.files.read(asset),
          url: (asset) => this.files.url(asset),
          path: (asset, project) =>
            project === undefined ? this.files.path(asset) : this.files.pathIn(project, asset),
          importAsset: (project, source, meta, createdBy) => {
            const asset = this.files.importAsset(project, source, meta, createdBy);
            // An operation's output: read its pixel size and duration in the background. The import itself is
            // synchronous and never waits for ffprobe.
            void probe(asset);
            return asset;
          },
        }),
      "csAsset asset store",
    );
    ctx.effect(() => ctx.csProject.registerComponent(ASSET_COMPONENT), "csAsset component");
    ctx.effect(
      () =>
        ctx.csProject.beforeRemoveProject((project) => {
          this.files.forget(project);
        }),
      "csAsset forget removed project",
    );
    ctx.effect(
      () => ctx.csProject.registerReducer(ASSET_COMPONENT, assetReducer),
      "csAsset reducer",
    );
    const toolOf = (operation: string): string | null => {
      const spec = ctx.csProject.listOperations().find((candidate) => candidate.name === operation);
      return spec === undefined || spec.agent === "none" ? null : toolNameOf({ name: operation });
    };
    const specs = assetOperations({
      entry: (asset) => this.files.find(asset),
      path: (asset) => this.files.path(asset),
      pathIn: (project, asset) => this.files.pathIn(project, asset),
      ffmpeg: () => ctx.get("csFfmpeg"),
      url: (asset) => this.files.url(asset),
      toolOf,
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csAsset ${spec.name}`);
    }
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () => canvas.csCanvas.registerAssetDeleter(ASSET_OPERATIONS.delete),
        "csAsset canvas deleter",
      );
    });
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: "asset",
          component: ASSET_COMPONENT,
          describe: (state, id) =>
            describeAsset(state, id, { entry: (asset) => this.files.find(asset), toolOf }),
        }),
      "csAsset mention kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(
          assetExporter({
            entry: (project, asset) => {
              try {
                // The project's own copy first: the same bytes can lie in several folders under other names.
                const facts = this.files.facts(asset, project);
                return { name: facts.name, size_bytes: facts.size_bytes ?? 0 };
              } catch {
                return undefined;
              }
            },
          }),
        ),
      "csAsset exporter",
    );
    // The images, videos and sounds a person attaches in a project's chat become assets of the project.
    registerChatAttachments(ctx, {
      sessionProject: (session) => ctx.csProject.sessionProject(session),
      holdToolCalls: (session, work) => {
        ctx.csProject.holdToolCalls(session, work);
      },
      run: (request) => ctx.csProject.run(request),
      attachments: () => ctx.get("attachments"),
      files: this.files,
      probe,
      maxBytes: config.maxUploadBytes,
      warn: (message) => {
        log.warn(message);
      },
    });
    ctx.inject(["connection"], (connected) => {
      const routes = assetRoutes({
        files: this.files,
        thumbs: this.thumbs,
        project: ctx.csProject,
        probe,
        maxUploadBytes: config.maxUploadBytes,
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
        }, `csAsset ${route.path}`);
      }
    });
  }

  /**
   * @param asset - an asset ID.
   * @returns the absolute path of the asset's bytes.
   * @throws ProjectError `unknown_asset`.
   */
  path(asset: AssetId): string {
    return this.files.path(asset);
  }

  /**
   * @param asset - an asset ID.
   * @returns the store's entry, or undefined when no project folder holds the asset.
   */
  find(asset: AssetId): StoredAsset | undefined {
    return this.files.find(asset);
  }

  /**
   * Store bytes in a project's folder without putting them in the asset library; another component's operation may take
   * the returned ID as an input.
   * @param project - the project.
   * @param source - the bytes, or the path of a file to copy in.
   * @param meta - the media type, the display name, and the media facts when known.
   * @returns the asset ID.
   * @throws ProjectError `unknown_project`.
   */
  stage(project: ProjectId, source: Uint8Array | { path: string }, meta: ImportMeta): AssetId {
    return this.files.importAsset(project, source, meta, null);
  }

  /**
   * @param asset - an asset ID.
   * @returns the path of the asset's thumbnail, made when needed; null when it has none.
   */
  thumbOf(asset: AssetId): Promise<string | null> {
    return this.thumbs.thumbOf(asset);
  }
}
