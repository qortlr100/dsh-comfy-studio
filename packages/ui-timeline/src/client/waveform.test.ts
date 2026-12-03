import { describe, expect, it } from "vitest";
import { clipPeaks, peakEnvelope } from "./waveform-peaks.ts";

describe("ui-timeline audio waveform envelope", () => {
  it("computes multi-channel window peaks and slices normalized clip bars", () => {
    const ch0 = new Float32Array([0, 0.25, -0.5, 0.1, 0.8, -0.2, 0.4, 0]);
    const ch1 = new Float32Array([0.1, -0.3, 0.2, -0.9, 0.4, 0.2, -0.2, 0.6]);

    const envelope = peakEnvelope([ch0, ch1], 4, 2);
    expect(envelope.rate).toBe(2);
    expect(envelope.max).toBeCloseTo(0.9, 5);
    expect(Array.from(envelope.peaks).map((v) => Number(v.toFixed(2)))).toEqual([
      0.3, 0.9, 0.8, 0.6,
    ]);

    expect(clipPeaks(envelope, 0, 2, 4).map((v) => Number(v.toFixed(3)))).toEqual([
      Number((0.3 / 0.9).toFixed(3)),
      1,
      Number((0.8 / 0.9).toFixed(3)),
      Number((0.6 / 0.9).toFixed(3)),
    ]);
    expect(clipPeaks(envelope, 1, 1, 4)).toEqual([]);
    expect(clipPeaks(envelope, 0, 1, 0)).toEqual([]);
  });
});
