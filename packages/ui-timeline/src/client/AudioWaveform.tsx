// SVG waveform display for a placed sound clip; shows nothing while decoding or on decode fallback.

import { memo, useMemo } from "react";
import styles from "./TimelineEditor.module.css";
import { clipPeaks, useAudioEnvelope } from "./waveform.ts";

const WAVE_BAR = 2;
const WAVE_GAP = 1;

export interface AudioWaveformProps {
  readonly url: string | null;
  readonly inSec: number;
  readonly outSec: number;
  readonly width: number;
  readonly height: number;
}

export const AudioWaveform = memo(function AudioWaveform({
  url,
  inSec,
  outSec,
  width,
  height,
}: AudioWaveformProps) {
  const envelope = useAudioEnvelope(url);
  const bars = Math.max(1, Math.floor(width / (WAVE_BAR + WAVE_GAP)));

  const path = useMemo(() => {
    if (envelope === null) return null;
    const usableHeight = Math.max(4, height - 4);
    return clipPeaks(envelope, inSec, outSec, bars)
      .map((peak, bar) => {
        const barHeight = Math.max(1, peak * usableHeight);
        const x = bar * (WAVE_BAR + WAVE_GAP);
        const y = (height - barHeight) / 2;
        return `M${String(x)} ${String(y)}h${String(WAVE_BAR)}v${String(barHeight)}h-${String(WAVE_BAR)}z`;
      })
      .join("");
  }, [envelope, inSec, outSec, bars, height]);

  if (path === null || path === "") return null;

  return (
    <svg
      data-cs-timeline-waveform=""
      className={styles.waveformSvg}
      viewBox={`0 0 ${String(bars * (WAVE_BAR + WAVE_GAP))} ${String(height)}`}
      preserveAspectRatio="none"
      aria-hidden
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
});
