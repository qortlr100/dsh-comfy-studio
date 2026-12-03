// Audio track playback synchronization: keeps hidden `<audio>` elements aligned with the timeline player.

import { useEffect, type RefObject } from "react";
import type { PlacedSoundClip } from "./contract.ts";

const DRIFT_SECONDS = 0.25;

/** Synchronize one `<audio>` element with playback position, play state, and rate. */
export function syncSound(
  element: HTMLMediaElement,
  sound: PlacedSoundClip,
  position: number,
  playing: boolean,
  rate: number,
): void {
  const played = position - sound.startSec;
  const local = sound.inSec + played;
  const fileEnd = Number.isFinite(element.duration)
    ? element.duration - (element.ended ? DRIFT_SECONDS : 0)
    : Number.POSITIVE_INFINITY;
  if (!playing || played < 0 || played >= sound.seconds || local >= fileEnd) {
    if (!element.paused) element.pause();
    return;
  }
  element.playbackRate = rate;
  if (element.paused || Math.abs(element.currentTime - local) > DRIFT_SECONDS) {
    try {
      element.currentTime = local;
    } catch {
      // Ignore pre-metadata seek error.
    }
  }
  if (element.paused) {
    void element.play().catch(() => undefined);
  }
}

/** Keep `<audio data-cs-sound-player={id}>` elements synced on playhead and gain changes. */
export function useSoundPlayback(
  box: RefObject<HTMLElement>,
  sounds: readonly PlacedSoundClip[],
  position: number,
  playing: boolean,
  rate: number,
  gains: readonly number[],
): void {
  const gainsKey = gains.join(" ");
  useEffect(() => {
    const container = box.current;
    if (container === null) return;
    const levels = gainsKey === "" ? [] : gainsKey.split(" ").map(Number);
    for (const sound of sounds) {
      const element = container.querySelector<HTMLAudioElement>(
        `audio[data-cs-sound-player="${sound.sound}"]`,
      );
      if (element === null) continue;
      const gain = levels[sound.track] ?? 1;
      element.volume = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 1;
      syncSound(element, sound, position, playing, rate);
    }
  }, [box, sounds, position, playing, rate, gainsKey]);
}
