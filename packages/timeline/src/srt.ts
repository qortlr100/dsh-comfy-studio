/**
 * Client-safe SRT subtitle types and formatter shared by `@cs/timeline`, project archive export, and UI previews.
 * Imports zero host modules.
 *
 * @module @cs/timeline/srt
 */

/** One timed subtitle cue on a timeline. */
export interface SubtitleCue {
  speaker: string;
  text: string;
  start_sec: number;
  end_sec: number;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
const pad3 = (n: number): string => String(n).padStart(3, "0");

/**
 * Format non-negative seconds as `HH:MM:SS,mmm` for SubRip (`.srt`) files.
 * @param seconds - timestamp in seconds.
 * @returns formatted SRT timecode.
 */
export function formatSrtTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(ms)}`;
}

/**
 * Render ordered subtitle cues into standard UTF-8 `.srt` text.
 * @param subtitles - timed subtitle cues (empty returns `""`).
 * @returns `.srt` file text ending with a newline, or `""` when empty.
 */
export function formatSrt(subtitles: readonly SubtitleCue[]): string {
  if (subtitles.length === 0) return "";
  const sorted = subtitles.toSorted(
    (one, two) => one.start_sec - two.start_sec || one.end_sec - two.end_sec,
  );
  const blocks = sorted.map((cue, index) => {
    const start = formatSrtTimestamp(cue.start_sec);
    const end = formatSrtTimestamp(cue.end_sec);
    const speaker = cue.speaker.trim();
    const line = cue.text.trim();
    const text = speaker === "" ? line : `${speaker}: ${line}`;
    return `${String(index + 1)}\n${start} --> ${end}\n${text}`;
  });
  return `${blocks.join("\n\n")}\n`;
}
