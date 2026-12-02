/**
 * Project card summaries for the shell's project list: per project, the cover and the last edit time, computed from
 * each project's current state so the browser reads one small list instead of every project's whole state.
 *
 * @module @cs/api/summaries
 */
import type { AssetId, ComponentStates, ProjectId } from "@cs/project";
import type {} from "@cs/timeline/types";

/** The media a project card shows as its cover, with its MIME type: a video or an image. */
export interface WireProjectCover {
  asset: AssetId;
  mime: string;
}

/**
 * What a project card shows besides the title (`GET /api/cs/projects/summary`). In the list of every project, a project
 * whose state cannot be read gets `cover` null and `edited_at` null.
 */
export interface WireProjectSummary {
  project: ProjectId;
  /**
   * The first clip that has media on the chosen timeline (the one the request names, else the first timeline), else
   * the first image output of a finished record; null when the project has neither.
   */
  cover: WireProjectCover | null;
  /** When the last record of the current state was written (its `finished_at`, else `created_at`), ISO-8601. */
  edited_at: string | null;
}

/** The slices of the project's current state that a summary reads: the records and the timelines. */
export interface SummarySource {
  components: Pick<ComponentStates, "proj" | "timeline">;
}

/**
 * Summarize a project from its current state.
 * @param projectId - the project.
 * @param state - the project's current state.
 * @param mimeOf - the MIME type of an asset, or null for an asset the store does not hold.
 * @param timelineId - optional timeline ID whose first ready clip serves as the cover; defaults to the first timeline.
 * @returns the cover and the last edit time.
 */
export function summarizeProject(
  projectId: ProjectId,
  state: SummarySource,
  mimeOf: (id: AssetId) => string | null,
  timelineId: string | null = null,
): WireProjectSummary {
  const coverOf = (id: AssetId): WireProjectCover | null => {
    const mime = mimeOf(id);
    return mime !== null && (mime.startsWith("video/") || mime.startsWith("image/"))
      ? { asset: id, mime }
      : null;
  };
  const timelines = state.components.timeline?.timelines ?? [];
  const timeline = timelines.find((entry) => entry.id === timelineId) ?? timelines[0];
  let cover: WireProjectCover | null = null;
  for (const clip of (timeline?.clips ?? []).toSorted(
    (one, two) => one.start_sec - two.start_sec || one.track - two.track,
  )) {
    cover = clip.asset === null ? null : coverOf(clip.asset);
    if (cover !== null) break;
  }
  const records = state.components.proj.records;
  if (cover === null) {
    // A project without a ready timeline clip falls back to its first finished image output.
    const image = records
      .flatMap((record) => (record.status === "done" ? record.outputs : []))
      .find((id) => mimeOf(id)?.startsWith("image/") === true);
    cover = image === undefined ? null : coverOf(image);
  }
  const last = records.at(-1);
  const editedAt = last === undefined ? null : (last.finished_at ?? last.created_at);
  return { project: projectId, cover, edited_at: editedAt };
}
