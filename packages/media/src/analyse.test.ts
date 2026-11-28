import { describe, expect, it } from "vitest";
import {
  parseProgress,
  AUDIO_CHAIN,
  AUDIO_METADATA,
  VIDEO_CHAIN,
  VIDEO_METADATA,
  analysisOf,
  capped,
  parseBlack,
  parseCuts,
  parseFreeze,
  parseLoudness,
  parseMetadata,
  parseSilence,
  warningsOf,
} from "./analyse.ts";

// Captured with ffmpeg 8.0.1 from the analysis chains over a 4 s clip (2 s pattern, 1 s black, 1 s white; 2 s of a
// tone, then silence), trimmed to the frames that matter.
const AUDIO = `frame:0    pts:0       pts_time:0
lavfi.r128.true_peak=0.129
lavfi.r128.true_peaks_ch0=0.129
lavfi.r128.I=-70.000
lavfi.r128.LRA=0.000
frame:3    pts:13230   pts_time:0.3
lavfi.r128.true_peak=0.130
lavfi.r128.true_peaks_ch0=0.130
lavfi.r128.I=-21.830
lavfi.r128.LRA=0.000
frame:24   pts:105840  pts_time:2.4
lavfi.silence_start=2
lavfi.r128.true_peak=0.131
lavfi.r128.I=-22.129
lavfi.r128.LRA=0.000
lavfi.r128.true_peaks_ch0=0.131
frame:39   pts:171990  pts_time:3.9
lavfi.r128.true_peak=0.131
lavfi.r128.true_peaks_ch0=0.131
lavfi.r128.I=-22.129
lavfi.r128.LRA=2.770
`;
const VIDEO = `frame:20   pts:20480   pts_time:2
lavfi.black_start=2
lavfi.scd.time=2
frame:30   pts:30720   pts_time:3
lavfi.black_end=3
lavfi.freezedetect.freeze_start=2
lavfi.freezedetect.freeze_duration=1
lavfi.freezedetect.freeze_end=3
lavfi.scd.time=3
`;
// Digital silence: every peak is 0, the integrated loudness stays at ebur128's floor.
const SILENT = `frame:0    pts:0       pts_time:0
lavfi.r128.I=-70.000
lavfi.r128.LRA=0.000
lavfi.r128.true_peaks_ch0=0.000
lavfi.r128.true_peak=0.000
frame:1    pts:4410    pts_time:0.1
lavfi.r128.I=-70.000
lavfi.r128.LRA=0.000
lavfi.r128.true_peaks_ch0=0.000
lavfi.r128.true_peak=0.000
`;

/**
 * @param lines - frames as `[time, {key: value}]`.
 * @returns the text of a metadata file with them.
 */
function file(lines: [number, Record<string, string>][]): string {
  return lines
    .map(
      ([time, values], index) =>
        `frame:${String(index)}    pts:${String(time * 10)}    pts_time:${String(time)}\n` +
        Object.entries(values)
          .map(([key, value]) => `${key}=${value}\n`)
          .join(""),
    )
    .join("");
}

describe("the analysis chains", () => {
  it("clear the decoder's frame metadata first and print to a bare file name", () => {
    for (const [chain, name, filter] of [
      [AUDIO_CHAIN, AUDIO_METADATA, "ametadata"],
      [VIDEO_CHAIN, VIDEO_METADATA, "metadata"],
    ] as const) {
      expect(chain.startsWith(`${filter}=mode=delete,`)).toBe(true);
      expect(chain.endsWith(`,${filter}=mode=print:file=${name}`)).toBe(true);
      expect(name).toMatch(/^[a-z-]+\.txt$/);
    }
  });
});

describe("parseMetadata", () => {
  it("reads frames and their keys, and skips anything else", () => {
    const frames = parseMetadata(`junk before\n${VIDEO}not a line\r\n`);
    expect(frames).toHaveLength(2);
    expect(frames[0]?.time).toBe(2);
    expect(frames[1]?.values.get("lavfi.freezedetect.freeze_start")).toBe("2");
    expect(parseMetadata("")).toEqual([]);
  });
});

describe("parseLoudness", () => {
  it("takes integrated and range from the last frame and the highest true peak in dBTP", () => {
    expect(parseLoudness(parseMetadata(AUDIO))).toEqual({
      integrated_lufs: -22.1,
      range_lu: 2.8,
      true_peak_dbtp: -17.7,
    });
  });

  it("is null for a true peak of 0, keeps the floor of integrated loudness", () => {
    expect(parseLoudness(parseMetadata(SILENT))).toEqual({
      integrated_lufs: -70,
      range_lu: 0,
      true_peak_dbtp: null,
    });
  });

  it("takes the maximum peak even when a later frame is lower, and reads nan as null", () => {
    const frames = parseMetadata(
      file([
        [0, { "lavfi.r128.true_peak": "1.000", "lavfi.r128.I": "-20" }],
        [0.1, { "lavfi.r128.true_peak": "0.5", "lavfi.r128.I": "nan", "lavfi.r128.LRA": "-inf" }],
      ]),
    );
    expect(parseLoudness(frames)).toEqual({
      integrated_lufs: null,
      range_lu: null,
      true_peak_dbtp: 0,
    });
  });

  it("is null without loudness keys", () => {
    expect(parseLoudness(parseMetadata(VIDEO))).toBeNull();
  });
});

describe("span and cut readers", () => {
  it("reads silence, black, freeze and cuts", () => {
    expect(parseSilence(parseMetadata(AUDIO), 4.02)).toEqual([[2, 4.02]]);
    const video = parseMetadata(VIDEO);
    expect(parseBlack(video, 4)).toEqual([[2, 3]]);
    expect(parseFreeze(video, 4)).toEqual([[2, 3]]);
    expect(parseCuts(video, 4)).toEqual([2, 3]);
  });

  it("ends a span that never ended at the analysed limit: no frame follows to carry its end", () => {
    const frames = parseMetadata(
      file([
        [1, { "lavfi.black_start": "1" }],
        [2, { "lavfi.freezedetect.freeze_start": "1" }],
      ]),
    );
    expect(parseBlack(frames, 3)).toEqual([[1, 3]]);
    expect(parseFreeze(frames, 3)).toEqual([[1, 3]]);
  });

  it("takes the marks of one frame in order of their times", () => {
    const frames = parseMetadata(
      file([
        [1, { "lavfi.silence_start": "1" }],
        // The end of one silence and the start of the next on the same frame, in either key order.
        [5, { "lavfi.silence_start": "5.5", "lavfi.silence_end": "5" }],
        [7, { "lavfi.silence_end": "7" }],
        // A freeze reported when it ends, its start on the same frame after its end.
        [9, { "lavfi.freezedetect.freeze_end": "9", "lavfi.freezedetect.freeze_start": "8" }],
      ]),
    );
    expect(parseSilence(frames, 10)).toEqual([
      [1, 5],
      [5.5, 7],
    ]);
    expect(parseFreeze(frames, 10)).toEqual([[8, 9]]);
  });

  it("keeps spans and cuts within the analysed stretch and skips empty ones", () => {
    const frames = parseMetadata(
      file([
        [0, { "lavfi.silence_start": "-0.02" }],
        [1, { "lavfi.silence_end": "1" }],
        [3, { "lavfi.silence_start": "3", "lavfi.silence_end": "3" }],
        [4, { "lavfi.silence_start": "4", "lavfi.black_start": "2", "lavfi.scd.time": "6" }],
        [5, { "lavfi.silence_end": "400", "lavfi.black_end": "500", "lavfi.scd.time": "-1" }],
        [6, { "lavfi.black_start": "7", "lavfi.black_end": "9" }],
      ]),
    );
    expect(parseSilence(frames, 5)).toEqual([
      [0, 1],
      [4, 5],
    ]);
    expect(parseBlack(frames, 5)).toEqual([[2, 5]]);
    expect(parseCuts(frames, 5)).toEqual([]);
  });

  it("finds nothing in unrelated text", () => {
    expect(parseSilence(parseMetadata("silence_start: 1.5\nlavfi.silence_start=1"), 5)).toEqual([]);
    expect(parseBlack(parseMetadata("junk"), 5)).toEqual([]);
    expect(parseCuts(parseMetadata(""), 5)).toEqual([]);
  });
});

describe("analysisOf", () => {
  it("reads each chain that ran", () => {
    expect(analysisOf({ audio: AUDIO, video: VIDEO }, 4)).toEqual({
      analysed_sec: 4,
      loudness: { integrated_lufs: -22.1, range_lu: 2.8, true_peak_dbtp: -17.7 },
      silence: [[2, 4]],
      black: [[2, 3]],
      freeze: [[2, 3]],
      cuts: [2, 3],
    });
    expect(analysisOf({ audio: AUDIO }, 4)).toEqual({
      analysed_sec: 4,
      loudness: { integrated_lufs: -22.1, range_lu: 2.8, true_peak_dbtp: -17.7 },
      silence: [[2, 4]],
    });
    expect(analysisOf({ video: "" }, 4)).toEqual({
      analysed_sec: 4,
      black: [],
      freeze: [],
      cuts: [],
    });
  });
});

describe("capped", () => {
  it("keeps the first items and counts the rest", () => {
    expect(capped([1, 2, 3, 4], 3)).toEqual({ kept: [1, 2, 3], more: 1 });
    expect(capped([1], 3)).toEqual({ kept: [1], more: 0 });
  });
});

describe("warningsOf", () => {
  const base = { analysed_sec: 10 };

  it("is quiet for a healthy file", () => {
    const loudness = { integrated_lufs: -20, range_lu: 5, true_peak_dbtp: -3 };
    expect(warningsOf({ ...base, loudness, silence: [[1, 2]] }, 10)).toEqual([]);
  });

  it("warns about clipping, near silence, silent and frozen spans", () => {
    const warnings = warningsOf(
      {
        ...base,
        loudness: { integrated_lufs: -70, range_lu: 0, true_peak_dbtp: 0 },
        silence: [[0, 9.5]],
        freeze: [[0, 6]],
      },
      10,
    );
    expect(warnings).toHaveLength(4);
    expect(warnings.join(" ")).toMatch(/clipping/);
    expect(warnings.join(" ")).toMatch(/silent/);
    expect(warnings.join(" ")).toMatch(/frozen/);
  });

  it("says when only the first 900 s were analysed", () => {
    expect(warningsOf({ analysed_sec: 900 }, 1200)).toEqual([
      "Only the first 900 s were analysed.",
    ]);
    // A file of unknown length that ran to the limit may go on; one that ended earlier was read whole.
    expect(warningsOf({ analysed_sec: 900 }, null)).toEqual([
      "Only the first 900 s were analysed; the file may be longer.",
    ]);
    expect(warningsOf({ analysed_sec: 10 }, null)).toEqual([]);
  });
});

describe("parseProgress", () => {
  it("reads the output time of the last block, in seconds", () => {
    const text = [
      "frame=10",
      "out_time_us=1000000",
      "out_time=00:00:01.000000",
      "progress=continue",
      "frame=40",
      "out_time_us=4000000",
      "out_time_ms=4000000",
      "progress=end",
      "",
    ].join("\n");
    expect(parseProgress(text)).toBe(4);
  });

  it("answers null for a pass that decoded nothing, and ignores a time that is no number", () => {
    expect(parseProgress("")).toBeNull();
    expect(parseProgress("out_time_us=N/A\nprogress=end\n")).toBeNull();
    expect(parseProgress("out_time_us=0\nprogress=end\n")).toBeNull();
    // A key of another name, or one that does not start its line, is not the time.
    expect(parseProgress("x_out_time_us=5\n out_time_us=7\n")).toBeNull();
  });
});
