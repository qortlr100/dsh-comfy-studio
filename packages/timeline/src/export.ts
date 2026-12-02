/**
 * Project export adapter of `@cs/timeline`: writes each timeline's latest exported MP4 (`timelines/<name>.mp4`) and,
 * when subtitles exist, its UTF-8 SubRip file (`timelines/<name>.srt`) into project archive exports (`@cs/export`).
 *
 * @module @cs/timeline/export
 */
import type {
  ExportContribution,
  ExportEntry,
  ExporterSpec,
  ProjectState,
} from "@cs/project/types";
import { formatSrt } from "./srt.ts";
import { TIMELINE_COMPONENT, TIMELINE_OPERATIONS, type Timeline } from "./types.ts";

/** Top-level folder inside the human-readable ZIP export for exported timelines and subtitles. */
export const TIMELINE_EXPORT_FOLDER = "timelines";

function latestExportAsset(
  state: ProjectState,
  timeline: Timeline,
  firstTimelineId: string | undefined,
) {
  const records = state.components.proj.records;
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record === undefined) continue;
    if (record.operation !== TIMELINE_OPERATIONS.export || record.status !== "done") continue;
    const matchesReport = record.report?.["timeline"] === timeline.id;
    const matchesParam = record.params["timeline"] === timeline.id;
    const matchesDefault =
      record.params["timeline"] === undefined &&
      record.report?.["timeline"] === undefined &&
      timeline.id === firstTimelineId;
    if (!matchesReport && !matchesParam && !matchesDefault) continue;
    const videoAsset = record.outputs[0];
    if (videoAsset !== undefined) return videoAsset;
  }
  return null;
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
      const firstId = timelines[0]?.id;
      const entries: ExportEntry[] = [];
      let exportedVideos = 0;
      let subtitlesFiles = 0;

      for (const timeline of timelines) {
        const trimmedName = timeline.name.trim();
        const baseName = trimmedName !== "" ? trimmedName : timeline.id;
        const videoAsset = latestExportAsset(state, timeline, firstId);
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
