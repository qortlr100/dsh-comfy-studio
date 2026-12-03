// Video track playback synchronization: keeps each clip's `<video>` aligned with the timeline player.

import { useEffect, type RefObject } from "react";
import type { PlacedVideoClip } from "./contract.ts";

const DRIFT_SECONDS = 0.25;
const FRAME_SECONDS = 0.04;
const PRELOAD_AHEAD_SEC = 5;

function seekTo(element: HTMLMediaElement, seconds: number): void {
  try {
    element.currentTime = seconds;
  } catch {
    // Metadata may not be ready yet; element settles on subsequent frame/loadedmetadata.
  }
}

/**
 * Align one video element with playhead time, play state, speed, and visibility.
 */
export function syncTrackClip(
  element: HTMLMediaElement,
  clip: PlacedVideoClip,
  position: number,
  playing: boolean,
  rate: number,
  shown: boolean,
): void {
  const local = position - clip.startSec;
  if (local < 0) {
    if (!element.paused) element.pause();
    if (Math.abs(element.currentTime - clip.inSec) > FRAME_SECONDS) {
      seekTo(element, clip.inSec);
    }
    return;
  }
  if (local >= clip.seconds) {
    if (!element.paused) element.pause();
    const last = Math.max(clip.inSec, clip.inSec + clip.seconds - FRAME_SECONDS);
    if (shown && Math.abs(element.currentTime - last) > 2 * FRAME_SECONDS) {
      seekTo(element, last);
    }
    return;
  }
  if (!shown) {
    if (!element.paused) element.pause();
    return;
  }

  const target = clip.inSec + local;
  if (!playing) {
    if (!element.paused) element.pause();
    if (Math.abs(element.currentTime - target) > FRAME_SECONDS) {
      seekTo(element, target);
    }
    return;
  }

  const fileEnd = Number.isFinite(element.duration)
    ? element.duration - (element.ended ? DRIFT_SECONDS : 0)
    : Number.POSITIVE_INFINITY;
  if (target >= fileEnd) {
    if (!element.paused) element.pause();
    return;
  }

  element.playbackRate = rate;
  if (
    element.paused ||
    (!element.seeking && Math.abs(element.currentTime - target) > DRIFT_SECONDS)
  ) {
    seekTo(element, target);
  }
  if (element.paused) {
    void element.play().catch(() => undefined);
  }
}

/** Keep `<video data-cs-track-clip={id}>` elements under `box` synced with player & track volume. */
export function useTrackClipPlayback(
  box: RefObject<HTMLElement>,
  clips: readonly PlacedVideoClip[],
  position: number,
  playing: boolean,
  rate: number,
  shownClipId: string | null,
  volumeOf: (track: number) => number,
): void {
  useEffect(() => {
    const container = box.current;
    if (container === null) return;
    for (const clip of clips) {
      const element = container.querySelector<HTMLVideoElement>(
        `video[data-cs-track-clip="${clip.clip}"]`,
      );
      if (element === null) continue;
      element.volume = Math.max(0, Math.min(1, volumeOf(clip.track)));
      syncTrackClip(element, clip, position, playing, rate, clip.clip === shownClipId);
    }
  });
}

/** Whether the visible video clip is currently waiting for future frame data. */
export function clipStalled(element: HTMLMediaElement | null | undefined): boolean {
  return (
    element !== null &&
    element !== undefined &&
    element.networkState === HTMLMediaElement.NETWORK_LOADING &&
    element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
  );
}

/** Compute `<video preload>` attribute: `"auto"` for visible clips near playhead, else `"metadata"`. */
export function trackClipPreload(
  clip: PlacedVideoClip,
  position: number,
  covered: ReadonlySet<string>,
): "auto" | "metadata" {
  return !covered.has(clip.clip) &&
    clip.endSec > position &&
    clip.startSec < position + PRELOAD_AHEAD_SEC
    ? "auto"
    : "metadata";
}
