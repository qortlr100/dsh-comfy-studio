// Client-side filmstrip generator: captures evenly spaced JPEG frames from each video URL once per session.

import { useEffect, useState } from "react";

const FRAME_HEIGHT = 84;
const FRAME_STEP_SEC = 1;
const MAX_FRAMES = 40;

export interface Filmstrip {
  readonly step: number;
  readonly frames: readonly string[];
  readonly complete: boolean;
  readonly aspect: number;
}

interface Reading {
  latest: Filmstrip | null;
  readonly listeners: Set<() => void>;
}

const readings = new Map<string, Reading>();

function readStrip(url: string): Reading {
  const known = readings.get(url);
  if (known !== undefined) return known;
  const reading: Reading = { latest: null, listeners: new Set() };
  readings.set(url, reading);

  if (typeof document === "undefined") return reading;

  const publish = (strip: Filmstrip): void => {
    reading.latest = strip;
    for (const notify of Array.from(reading.listeners)) notify();
  };

  const video = document.createElement("video");
  const release = (): void => {
    video.removeAttribute("src");
    video.load();
  };
  video.muted = true;
  video.preload = "auto";

  video.addEventListener(
    "loadeddata",
    () => {
      const canvas = document.createElement("canvas");
      canvas.height = FRAME_HEIGHT;
      canvas.width =
        video.videoHeight === 0
          ? 0
          : Math.round((video.videoWidth * FRAME_HEIGHT) / video.videoHeight);
      const context = canvas.getContext("2d");
      if (context === null || canvas.width === 0) {
        release();
        return;
      }
      const aspect = canvas.width / FRAME_HEIGHT;
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const step = Math.max(FRAME_STEP_SEC, duration / MAX_FRAMES);
      const count = Math.max(1, Math.ceil(duration / step));
      const frames: string[] = [];

      const grab = (): void => {
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          frames.push(canvas.toDataURL("image/jpeg", 0.7));
        } catch {
          release();
          return;
        }
        if (frames.length === 1 || frames.length === count) {
          publish({
            step,
            frames: [...frames],
            complete: frames.length === count,
            aspect,
          });
        }
        if (frames.length >= count) {
          release();
          return;
        }
        video.currentTime = Math.min(duration, frames.length * step);
      };

      video.addEventListener("seeked", grab);
      grab();
    },
    { once: true },
  );
  video.addEventListener("error", release, { once: true });
  video.src = url;
  return reading;
}

/**
 * Subscribe to decoded filmstrips for a list of video URLs.
 * Updates only inside async media event callbacks (never calls setState synchronously inside effects).
 */
export function useFilmstrips(urls: readonly string[]): ReadonlyMap<string, Filmstrip> {
  const [, setTick] = useState(0);
  const key = urls.join("\n");

  useEffect(() => {
    if (key === "") return undefined;
    const list = key.split("\n");
    const notify = (): void => {
      setTick((count) => count + 1);
    };
    const stops = list.map((url) => {
      const reading = readStrip(url);
      reading.listeners.add(notify);
      return () => {
        reading.listeners.delete(notify);
      };
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, [key]);

  const map = new Map<string, Filmstrip>();
  for (const url of urls) {
    const latest = readings.get(url)?.latest;
    if (latest !== null && latest !== undefined) {
      map.set(url, latest);
    }
  }
  return map;
}
