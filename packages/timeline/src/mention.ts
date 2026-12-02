/**
 * Chat citation mention resolver for `cs:timeline/<id>` (`@[EP01](cs:timeline/t1)`).
 * Summarizes the timeline's tracks, clips, sounds, subtitles, and any stale clips/sounds for the agent.
 *
 * @module @cs/timeline/mention
 */
import type { ProjectState } from "@cs/project/types";
import { clipLength, placeClips } from "./reducer.ts";
import {
  clipStaleBy,
  soundStaleBy,
  soundTrackCount,
  videoTrackCount,
  type Timeline,
} from "./types.ts";

/** Mention kind registered with `csProject.registerMentionKind` for `cs:timeline/<id>`. */
export const TIMELINE_MENTION_KIND = "timeline";

function roundSec(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Describe a referenced timeline in English for the agent.
 * @param state - project state.
 * @param id - timeline ID named in `cs:timeline/<id>`.
 * @returns multi-line description, or `null` when the timeline does not exist.
 */
export function describeTimeline(state: ProjectState, id: string): string | null {
  const timelines = state.components.timeline?.timelines ?? [];
  const timeline: Timeline | undefined = timelines.find((entry) => entry.id === id);
  if (timeline === undefined) return null;

  const proj = state.components.proj;
  const placed = placeClips(timeline.clips, (clip) => clipLength(clip, () => null, proj.records));
  const estimatedEnd = placed.reduce((max, item) => Math.max(max, item.end), 0);
  const staleClips = timeline.clips.flatMap((clip) =>
    clipStaleBy(clip, proj) !== null ? [clip.id] : [],
  );
  const staleSounds = timeline.sounds.flatMap((sound) =>
    soundStaleBy(sound, proj) !== null ? [sound.id] : [],
  );
  const staleAll = [...staleClips, ...staleSounds];
  const pendingClips = timeline.clips.filter((clip) => clip.asset === null).map((clip) => clip.id);

  const lines: string[] = [
    timeline.name !== ""
      ? `Timeline ${timeline.id} ("${timeline.name}")`
      : `Timeline ${timeline.id}`,
    `${String(videoTrackCount(timeline))} video track(s), ${String(timeline.clips.length)} clip(s), ${String(soundTrackCount(timeline))} sound track(s), ${String(timeline.sounds.length)} sound(s), ${String(timeline.subtitles.length)} subtitle cue(s), estimated video span ~${roundSec(estimatedEnd)} s.`,
  ];
  if (pendingClips.length > 0) {
    lines.push(`Pending placeholder clips waiting on renders: ${pendingClips.join(", ")}.`);
  }
  if (staleAll.length > 0) {
    lines.push(
      `Stale items affected by superseded producers: ${staleAll.join(", ")}. Review or replace them before exporting.`,
    );
  }
  lines.push("Call cs_proj_state to inspect exact clip IDs, timings, sound tracks, and subtitles.");
  return lines.join("\n");
}
