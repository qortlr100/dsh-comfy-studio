/**
 * Project export adapter of `@cs/timeline`: writes each timeline's latest exported MP4 (`timelines/<name>.mp4`) and,
 * when subtitles exist, its UTF-8 SubRip file (`timelines/<name>.srt`) into project archive exports (`@cs/export`).
 *
 * @module @cs/timeline/export
 */
import type {
  AssetId,
  ExportContribution,
  ExportEntry,
  ExporterSpec,
  ProjectState,
} from "@cs/project/types";
import { initialSlice, timelineReducer } from "./reducer.ts";
import { formatSrt } from "./srt.ts";
import { TIMELINE_COMPONENT, TIMELINE_OPERATIONS } from "./types.ts";

/** Top-level folder inside the human-readable ZIP export for exported timelines and subtitles. */
export const TIMELINE_EXPORT_FOLDER = "timelines";

/**
 * Walk `proj.records` chronologically to pair each currently alive timeline incarnation with its newest completed
 * `timeline.export` MP4 asset, clearing cached exports whenever a timeline is deleted or re-created.
 */
function latestExportsByTimeline(state: ProjectState): Map<string, AssetId> {
  const exportsById = new Map<string, AssetId>();
  let slice = initialSlice();
  let sawEdit = false;

  for (const record of state.components.proj.records) {
    if (record.operation === TIMELINE_OPERATIONS.export && record.status === "done") {
      const activeFirstId = sawEdit
        ? slice.timelines[0]?.id
        : state.components.timeline?.timelines[0]?.id;
      const reportTimeline = record.report?.["timeline"];
      const paramTimeline = record.params["timeline"];
      const targetId =
        typeof reportTimeline === "string" && reportTimeline !== ""
          ? reportTimeline
          : typeof paramTimeline === "string" && paramTimeline !== ""
            ? paramTimeline
            : activeFirstId;
      const videoAsset = record.outputs[0];
      if (targetId === undefined || videoAsset === undefined) continue;
      if (sawEdit && !slice.timelines.some((timeline) => timeline.id === targetId)) continue;
      exportsById.set(targetId, videoAsset);
      continue;
    }

    const next = timelineReducer.reduce(slice, record) ?? slice;
    if (next === slice) continue;
    sawEdit = true;
    for (const prev of slice.timelines) {
      if (!next.timelines.some((entry) => entry.id === prev.id)) {
        exportsById.delete(prev.id);
      }
    }
    for (const curr of next.timelines) {
      if (!slice.timelines.some((entry) => entry.id === curr.id)) {
        exportsById.delete(curr.id);
      }
    }
    slice = next;
  }

  return exportsById;
}

/**
 * Build the `ExporterSpec` for `@cs/timeline`.
 * Partial asset selections (`selection !== undefined`) omit timeline bundles, matching character/location/style rules.
 */
export function timelineExporter(): ExporterSpec {
  return {
    component: TIMELINE_COMPONENT,
    folder: TIMELINE_EXPORT_FOLDER,
    entries(state, selection): ExportContribution {
      if (selection !== undefined) {
        return { entries: [], manifest: { count: 0 } };
      }
      const timelines = state.components.timeline?.timelines ?? [];
      const exportsById = latestExportsByTimeline(state);
      const entries: ExportEntry[] = [];
      let exportedVideos = 0;
      let subtitlesFiles = 0;

      for (const timeline of timelines) {
        const trimmedName = timeline.name.trim();
        const baseName = trimmedName !== "" ? trimmedName : timeline.id;
        const videoAsset = exportsById.get(timeline.id) ?? null;
        if (videoAsset !== null) {
          entries.push({
            path: `${baseName}.mp4`,
            source: { asset: videoAsset },
          });
          exportedVideos += 1;
        }
        if (timeline.subtitles.length > 0) {
          entries.push({
            path: `${baseName}.srt`,
            source: { text: formatSrt(timeline.subtitles) },
          });
          subtitlesFiles += 1;
        }
      }

      return {
        entries,
        manifest: {
          count: timelines.length,
          exported_videos: exportedVideos,
          subtitles_files: subtitlesFiles,
        },
      };
    },
  };
}
