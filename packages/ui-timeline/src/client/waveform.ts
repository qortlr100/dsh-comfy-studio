// Web Audio waveform envelope decoding, peak bar reduction, and retry queue.
// Follows DreamVerse `@dv/ui-kit/src/client/waveform.ts` (MIT, commit ec0ac62760).

import { useEffect, useState } from "react";
import { clipPeaks, peakEnvelope, type AudioEnvelope } from "./waveform-peaks.ts";

export { clipPeaks, peakEnvelope, type AudioEnvelope };

const ENVELOPE_RATE = 200;
const DECODE_SAMPLE_RATE = 16_000;
const RETRY_DELAYS_MS = [2000, 8000, 30000];

class MediaFetchError extends Error {}

const settled = new Map<string, AudioEnvelope | null>();
const decoding = new Map<string, Promise<AudioEnvelope | null>>();
let decodeQueue: Promise<unknown> = Promise.resolve();

function canDecode(): boolean {
  return typeof OfflineAudioContext === "function" && typeof fetch === "function";
}

function waitIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(
        () => {
          resolve();
        },
        { timeout: 2000 },
      );
    } else {
      setTimeout(resolve, 0);
    }
  });
}

async function fetchMediaBytes(url: string): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(url);
    if (response.status >= 500) throw new MediaFetchError(`HTTP ${String(response.status)}`);
    if (!response.ok) return null;
    return await response.arrayBuffer();
  } catch (error) {
    throw error instanceof MediaFetchError ? error : new MediaFetchError(String(error));
  }
}

async function decodeEnvelope(url: string): Promise<AudioEnvelope | null> {
  const bytes = await fetchMediaBytes(url);
  if (bytes === null) return null;
  const context = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE);
  const buffer = await context.decodeAudioData(bytes);
  if (buffer.numberOfChannels === 0 || buffer.length === 0) return null;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index),
  );
  return peakEnvelope(channels, buffer.sampleRate, ENVELOPE_RATE);
}

function loadEnvelope(url: string): Promise<AudioEnvelope | null> {
  const active = decoding.get(url);
  if (active !== undefined) return active;
  const promise = decodeQueue
    .then(waitIdle)
    .then(() => decodeEnvelope(url))
    .then(
      (envelope) => {
        settled.set(url, envelope);
        return envelope;
      },
      (error: unknown) => {
        if (error instanceof MediaFetchError) {
          decoding.delete(url);
          throw error;
        }
        settled.set(url, null);
        return null;
      },
    );
  decoding.set(url, promise);
  decodeQueue = promise.catch(() => undefined);
  return promise;
}

/**
 * Decode an audio URL into its peak envelope on a background queue, retrying transient fetch failures.
 */
export function useAudioEnvelope(url: string | null): AudioEnvelope | null {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (url === null || settled.has(url) || !canDecode()) return undefined;
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (failures: number): void => {
      void loadEnvelope(url).then(
        () => {
          if (alive) setTick((count) => count + 1);
          return undefined;
        },
        () => {
          const delay = RETRY_DELAYS_MS[failures];
          if (alive && delay !== undefined) {
            retryTimer = setTimeout(() => {
              attempt(failures + 1);
            }, delay);
          }
          return undefined;
        },
      );
    };
    attempt(0);
    return () => {
      alive = false;
      clearTimeout(retryTimer);
    };
  }, [url]);

  return url === null ? null : (settled.get(url) ?? null);
}
