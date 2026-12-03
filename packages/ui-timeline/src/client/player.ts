// Synchronized timeline playhead hook driven by `requestAnimationFrame`.
// Pure under React Compiler: never mutates refs during render or sets state synchronously inside useEffect.

import { useCallback, useEffect, useRef, useState } from "react";
import { skipTarget } from "./timelines.ts";

export interface TimelinePlayer {
  readonly position: number;
  readonly playing: boolean;
  /** True while playing but held because the visible video is buffering; sounds pause with it. */
  readonly stalled: boolean;
  play(this: void): void;
  pause(this: void): void;
  seek(this: void, positionSec: number): void;
  skip(this: void, deltaSec: number): void;
}

/**
 * Maintain playhead position and playback state for the active timeline.
 * @param timelineId - active timeline ID, or null when none.
 * @param spanSec - total timeline duration (end of last video/sound item).
 * @param playbackRate - playback rate multiplier (default `1`).
 * @param isStalled - returns true while active video clip is buffering and needs to hold the clock.
 */
export function useTimelinePlayer(
  timelineId: string | null,
  spanSec: number,
  playbackRate = 1,
  isStalled: () => boolean = () => false,
): TimelinePlayer {
  const [trackedTimelineId, setTrackedTimelineId] = useState(timelineId);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [held, setHeld] = useState(false);

  // Derive reset synchronously during render when switching timelines or when span shrinks below position.
  if (trackedTimelineId !== timelineId) {
    setTrackedTimelineId(timelineId);
    setPosition(0);
    setPlaying(false);
  } else if (position > spanSec) {
    setPosition(spanSec);
    if (playing && spanSec <= 0) setPlaying(false);
  }

  const clockRef = useRef<{ from: number; at: number } | null>(null);
  const positionRef = useRef(0);
  const spanRef = useRef(spanSec);
  const rateRef = useRef(playbackRate);
  const stalledRef = useRef(isStalled);

  useEffect(() => {
    positionRef.current = position;
    spanRef.current = spanSec;
    rateRef.current = playbackRate;
    stalledRef.current = isStalled;
  }, [position, spanSec, playbackRate, isStalled]);

  useEffect(() => {
    if (!playing) {
      clockRef.current = null;
    }
  }, [playing]);

  const currentClockPosition = useCallback((): number => {
    const running = clockRef.current;
    if (running === null) return positionRef.current;
    return running.from + ((performance.now() - running.at) / 1000) * rateRef.current;
  }, []);

  const startFrom = useCallback((fromSec: number): void => {
    const clamped = Math.max(0, Math.min(fromSec, spanRef.current));
    clockRef.current = { from: clamped, at: performance.now() };
    positionRef.current = clamped;
    setPosition(clamped);
    setPlaying(true);
  }, []);

  const seek = useCallback((nextSec: number): void => {
    const clamped = Math.max(0, Math.min(nextSec, spanRef.current));
    clockRef.current = null;
    positionRef.current = clamped;
    setPlaying(false);
    setPosition(clamped);
  }, []);

  const pause = useCallback((): void => {
    const at = Math.min(currentClockPosition(), spanRef.current);
    clockRef.current = null;
    positionRef.current = at;
    setPlaying(false);
    setPosition(at);
  }, [currentClockPosition]);

  const play = useCallback((): void => {
    const total = spanRef.current;
    if (total <= 0) return;
    const from = positionRef.current >= total - 0.05 ? 0 : positionRef.current;
    startFrom(from);
  }, [startFrom]);

  const skip = useCallback(
    (deltaSec: number): void => {
      const target = skipTarget(currentClockPosition(), deltaSec, spanRef.current);
      if (playing && target < spanRef.current - 0.05) {
        startFrom(target);
      } else {
        seek(target);
      }
    },
    [currentClockPosition, playing, seek, startFrom],
  );

  useEffect(() => {
    if (!playing) return undefined;
    let rafId = 0;
    // Unknown until the first frame, so a hold left over from an earlier run is cleared.
    let wasHeld: boolean | null = null;
    const tick = (): void => {
      const running = clockRef.current;
      if (running === null) return;
      const now = performance.now();
      const total = spanRef.current;
      const holding = stalledRef.current();
      if (holding !== wasHeld) {
        wasHeld = holding;
        setHeld(holding);
      }
      const nextPos = holding
        ? running.from
        : running.from + ((now - running.at) / 1000) * playbackRate;
      if (nextPos >= total) {
        clockRef.current = null;
        positionRef.current = total;
        setPosition(total);
        setPlaying(false);
        return;
      }
      clockRef.current = { from: nextPos, at: now };
      positionRef.current = nextPos;
      setPosition(nextPos);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      const running = clockRef.current;
      if (running !== null) {
        const now = performance.now();
        clockRef.current = {
          from: running.from + ((now - running.at) / 1000) * playbackRate,
          at: now,
        };
      }
    };
  }, [playing, playbackRate]);

  return { position, playing, stalled: playing && held, play, pause, seek, skip };
}
