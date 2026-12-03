// Pure PCM envelope reduction and normalized peak bar slicing for audio waveforms.
// Follows DreamVerse `@dv/ui-kit/src/client/waveform.ts` (MIT, commit ec0ac62760).

export interface AudioEnvelope {
  readonly peaks: Float32Array;
  readonly rate: number;
  readonly max: number;
}

const EDGE_TOLERANCE = 1e-6;

/**
 * Reduce decoded PCM channels into a mono peak envelope of `rate` windows/sec.
 */
export function peakEnvelope(
  channels: readonly Float32Array[],
  sampleRate: number,
  rate: number,
): AudioEnvelope {
  const samples = channels[0]?.length ?? 0;
  const windows = Math.ceil((samples * rate) / sampleRate);
  const peaks = new Float32Array(windows);
  let max = 0;
  for (let window = 0; window < windows; window += 1) {
    const start = Math.floor((window * sampleRate) / rate);
    const end = Math.min(samples, Math.floor(((window + 1) * sampleRate) / rate));
    let peak = 0;
    for (const channel of channels) {
      for (let at = start; at < end; at += 1) {
        const sample = channel[at];
        if (sample !== undefined) {
          const abs = Math.abs(sample);
          if (abs > peak) peak = abs;
        }
      }
    }
    const clamped = Math.min(1, peak);
    peaks[window] = clamped;
    if (clamped > max) max = clamped;
  }
  return { peaks, rate, max };
}

/**
 * Slice normalized `[0, 1]` peak bar heights for a sound clip spanning `[inSec, outSec]`.
 */
export function clipPeaks(
  envelope: AudioEnvelope,
  inSec: number,
  outSec: number,
  bars: number,
): number[] {
  if (bars <= 0 || outSec <= inSec) return [];
  const { peaks, rate, max } = envelope;
  const span = (outSec - inSec) / bars;
  return Array.from({ length: bars }, (_, bar) => {
    const start = Math.max(0, Math.floor((inSec + bar * span) * rate + EDGE_TOLERANCE));
    const end = Math.min(
      peaks.length,
      Math.max(start + 1, Math.ceil((inSec + (bar + 1) * span) * rate - EDGE_TOLERANCE)),
    );
    let peak = 0;
    for (const value of peaks.subarray(start, end)) {
      if (value > peak) peak = value;
    }
    return max > 0 ? peak / max : 0;
  });
}
