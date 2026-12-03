/**
 * Multi-track timeline feature component as the `csTimeline` Cordis service.
 * Registers the `timeline` component, pure reducer, mention kind (`cs:timeline/<id>`), ZIP exporter
 * (`timelines/<name>.mp4` + `<name>.srt`), and all 25 operations (24 recorded timeline/clip/sound/track/subtitle edits +
 * background `timeline.export` via `@cs/ffmpeg`).
 *
 * Follows DreamVerse `@dv/timeline` (MIT, commit ec0ac62760) with `subtitles`, `inputs.clip` placeholders,
 * upstream `stale`/`superseded` tracking, and project lineage integration.
 *
 * @module @cs/timeline
 */
import type {} from "@cs/canvas";
import type {} from "@cs/ffmpeg";
import type {} from "@cs/project";
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { timelineExporter } from "./export.ts";
import { describeTimeline, TIMELINE_MENTION_KIND } from "./mention.ts";
import { timelineOperations } from "./operations.ts";
import { namedTimeline, timelineReducer } from "./reducer.ts";
import {
  FIRST_TIMELINE_ID,
  TIMELINE_COMPONENT,
  TIMELINE_OPERATIONS,
  type Timeline,
} from "./types.ts";

export { TIMELINE_EXPORT_FOLDER, timelineExporter } from "./export.ts";
export {
  evenFrameDimension,
  exportTimeline,
  type ExportTimelineDeps,
  type ExportTimelineOptions,
  type ExportTimelineResult,
  type TimelineFfmpeg,
} from "./ffmpeg-export.ts";
export { describeTimeline, TIMELINE_MENTION_KIND } from "./mention.ts";
export { timelineOperations, type TimelineOperationDeps } from "./operations.ts";
export { initialSlice, timelineReducer } from "./reducer.ts";
export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Multi-track video, sound, and subtitle timeline feature component. */
    csTimeline: CsTimeline;
  }
}

/** `csTimeline` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** Multi-track timeline and episode export service (`ctx.csTimeline`). */
export default class CsTimeline extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csTimeline");
    ctx.effect(() => ctx.csProject.registerComponent(TIMELINE_COMPONENT), "csTimeline component");
    ctx.effect(
      () => ctx.csProject.registerReducer(TIMELINE_COMPONENT, timelineReducer),
      "csTimeline reducer",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: TIMELINE_MENTION_KIND,
          component: TIMELINE_COMPONENT,
          describe: describeTimeline,
        }),
      "csTimeline mention kind",
    );
    ctx.effect(() => ctx.csProject.registerExporter(timelineExporter()), "csTimeline exporter");

    const assets = () => ctx.csProject.assets();
    const specs = timelineOperations({
      ffmpeg: () => ctx.get("csFfmpeg"),
      hasAsset: (asset) => assets().has(asset),
      facts: (asset, project) => assets().get(asset, project),
      path: (asset, project) => assets().path(asset, project),
      read: (asset) => assets().read(asset),
      historyOf: (project) => ctx.csProject.listHistory({ project, component: TIMELINE_COMPONENT }),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csTimeline ${spec.name}`);
    }
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [TIMELINE_OPERATIONS.create],
            kind: "timeline",
            column: 3,
            size: { width: 640, height: 360 },
            makes: (record) => record.status === "done",
            itemId: (record) => namedTimeline(record.params) ?? FIRST_TIMELINE_ID,
            deleteOperations: [TIMELINE_OPERATIONS.delete],
            deletedItemIds: (record) => {
              const id = namedTimeline(record.params);
              return id === null ? [] : [id];
            },
            renameOperation: TIMELINE_OPERATIONS.rename,
          }),
        "csTimeline canvas maker",
      );
      canvas.effect(
        () =>
          canvas.csCanvas.registerPlaceable({
            kind: "timeline",
            column: 3,
            size: { width: 640, height: 360 },
            renameOperation: TIMELINE_OPERATIONS.rename,
            resolve: (state, idOrName) => {
              const item = this.resolve(state, idOrName);
              if (item === undefined) return null;
              const records = state.components.proj.records;
              const created = records.findLast(
                (record) =>
                  record.operation === TIMELINE_OPERATIONS.create &&
                  record.status === "done" &&
                  (namedTimeline(record.params) ?? FIRST_TIMELINE_ID) === item.id,
              );
              const recordId = created?.id ?? records.at(-1)?.id;
              if (recordId === undefined) return null;
              return {
                itemId: item.id,
                label: item.name || item.id,
                recordId,
              };
            },
          }),
        "csTimeline canvas placeable",
      );
    });
  }

  /**
   * Look up a timeline in `state` by its ID or trimmed case-insensitive name.
   * @param state - project state.
   * @param idOrName - timeline ID (`t1`) or display name (`EP01`).
   * @returns matching timeline, or `undefined` when absent.
   */
  resolve(state: ProjectState, idOrName: string): Timeline | undefined {
    const query = idOrName.trim();
    if (query === "") return undefined;
    const timelines = state.components.timeline?.timelines ?? [];
    const byId = timelines.find((timeline) => timeline.id === query);
    if (byId !== undefined) return byId;
    const lower = query.toLowerCase();
    return timelines.find((timeline) => timeline.name.trim().toLowerCase() === lower);
  }
}
