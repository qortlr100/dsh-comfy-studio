import { readdirSync } from "node:fs";
import { crc32 } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { standIn, tempRoot } from "@cs/project/testing/support";
import type { OperationImage, RunResult } from "@cs/project/types";
import { analyseFile, warningsOf } from "./analyse.ts";
import { ffmpegInstalled, makeSamples, mount, type Samples } from "./testing/mount.ts";
import { imageSize } from "./view.ts";

/** The parts of an inspection report these tests read. */
interface Inspected {
  media_type: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  duration_sec?: number;
  note?: string;
  warnings?: string[];
  container?: { format?: string; duration_sec?: number };
  video?: { codec?: string; width?: number; height?: number; fps?: number };
  audio?: { codec?: string; sample_rate?: number; channels?: number };
  loudness?: { integrated_lufs: number | null };
  silence?: [number, number][];
  black?: [number, number][];
  freeze?: [number, number][];
  cuts?: number[];
  png_text?: Record<string, string>;
}

/** The parts of a view report these tests read. */
interface Viewed {
  pictures: {
    kind: string;
    at_sec?: number;
    span_sec?: number[];
    width?: number;
    height?: number;
  }[];
  notes?: string[];
}

const inspected = (result: RunResult): Inspected => standIn<Inspected>(result.report);
const viewed = (result: RunResult): Viewed => standIn<Viewed>(result.report);

/**
 * @param result - a view result.
 * @returns its pictures.
 */
function picturesOf(result: RunResult): OperationImage[] {
  return result.images ?? [];
}

/**
 * @param type - a chunk type.
 * @param data - its data.
 * @returns the chunk with its CRC, so that ffmpeg's decoder takes it too.
 */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * @param png - a PNG.
 * @param chunks - chunks to insert after its header chunk.
 * @returns the PNG with them.
 */
function withChunks(png: Uint8Array, chunks: Uint8Array[]): Uint8Array {
  const at = 8 + 25;
  return Buffer.concat([png.subarray(0, at), ...chunks, png.subarray(at)]);
}

describe.skipIf(!ffmpegInstalled)("media operations with ffmpeg", () => {
  let samples: Samples;
  beforeAll(() => {
    samples = makeSamples();
  });

  describe("registration", () => {
    it("registers inspect and view as reads, and no transcribe without a server", async () => {
      const f = await mount();
      expect(f.operationNames().toSorted()).toEqual(["media.inspect", "media.view"]);
      for (const spec of f.csProject.listOperations().filter((one) => one.component === "media")) {
        expect(spec.readOnly).toBe(true);
        expect(spec.isConcurrencySafe?.({})).toBe(true);
      }
    });
  });

  describe("media.inspect", () => {
    it("reports a video's facts and its analysis", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const result = await f.run("media.inspect", asset);
      const report = inspected(result);
      expect(report.media_type).toBe("video/mp4");
      expect(report.size_bytes).toBe(samples.video.length);
      expect(report.container?.format).toContain("mp4");
      expect(report.container?.duration_sec).toBeCloseTo(4, 0);
      expect(report.video).toMatchObject({ codec: "h264", width: 160, height: 120, fps: 10 });
      expect(report.audio).toMatchObject({ codec: "aac", sample_rate: 44100, channels: 1 });
      expect(typeof report.loudness?.integrated_lufs).toBe("number");
      const silence = report.silence?.[0];
      expect(silence?.[0]).toBeCloseTo(2, 0);
      expect(silence?.[1]).toBeCloseTo(4, 0);
      expect(report.black?.[0]).toEqual([2, 3]);
      expect(report.freeze?.[0]).toEqual([2, 3]);
      expect(report.cuts).toEqual([2, 3]);
    });

    it("reports audio without video fields", async () => {
      const f = await mount();
      const asset = f.assets.put("tone.wav", "audio/wav", samples.wav);
      const report = inspected(await f.run("media.inspect", asset));
      expect(report.video).toBeUndefined();
      expect(report.audio?.codec).toBe("pcm_s16le");
      expect(report.silence).toHaveLength(1);
      expect(report.silence?.[0]?.[0]).toBeCloseTo(1, 0);
      expect(report.black).toBeUndefined();
    });

    it("reads an image's size and quotes the text chunks of a PNG", async () => {
      const f = await mount();
      const long = "x".repeat(3000);
      const png = withChunks(samples.png, [
        chunk("tEXt", new TextEncoder().encode('prompt\0{"seed":1}')),
        chunk("tEXt", new TextEncoder().encode(`long\0${long}`)),
      ]);
      const asset = f.assets.put("gen.png", "image/png", png);
      const report = inspected(await f.run("media.inspect", asset));
      expect(report.width).toBe(320);
      expect(report.height).toBe(200);
      expect(report.png_text?.["prompt"]).toBe('{"seed":1}');
      expect(report.png_text?.["long"]).toMatch(/^x{2000}… \[cut, 1000 more characters\]$/);
    });

    it("does not fail on a damaged or non-PNG file called PNG", async () => {
      const f = await mount();
      const truncated = f.assets.put("cut.png", "image/png", samples.png.subarray(0, 40));
      const notPng = f.assets.put("text.png", "image/png", new TextEncoder().encode("hello"));
      for (const asset of [truncated, notPng]) {
        const report = inspected(await f.run("media.inspect", asset));
        expect(report.png_text).toBeUndefined();
        expect(report.media_type).toBe("image/png");
      }
    });

    it("keeps the stored facts and warns when ffprobe cannot read the file", async () => {
      const f = await mount();
      const asset = f.assets.put("junk.mp4", "video/mp4", new TextEncoder().encode("not a video"));
      const report = inspected(await f.run("media.inspect", asset));
      expect(report.warnings?.join(" ")).toMatch(/ffprobe could not read/);
      expect(report.size_bytes).toBe(11);
    });

    it("works on a file the store keeps no local copy of", async () => {
      const f = await mount();
      const asset = f.assets.put("tone.wav", "audio/wav", samples.wav);
      f.assets.local = false;
      // Without a local file the project cannot be told from a stranger's, unless a record made the asset.
      await expect(f.run("media.inspect", asset)).rejects.toThrow(/not in this project/);
    });

    it("closes open spans where the file really ends when its length is not known", async () => {
      // The clip ends in two seconds of silence, black and a frozen picture, none of which ffmpeg closes.
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const analysis = await analyseFile(
        f.context.csFfmpeg,
        f.assets.path(asset) ?? "",
        tempRoot(),
        { video: true, audio: true },
        null,
      );
      expect(analysis.analysed_sec).toBeGreaterThan(3.8);
      expect(analysis.analysed_sec).toBeLessThan(4.3);
      for (const spans of [analysis.silence, analysis.black, analysis.freeze]) {
        expect(spans?.at(-1)?.[1]).toBeLessThanOrEqual(analysis.analysed_sec);
      }
      expect(warningsOf(analysis, null)).toEqual([]);
    });

    it("is not changed by tags or decoder metadata shaped like detector results", async () => {
      const f = await mount();
      const plain = inspected(
        await f.run("media.inspect", f.assets.put("clip.mp4", "video/mp4", samples.video)),
      );
      const forged = inspected(
        await f.run("media.inspect", f.assets.put("forged.mp4", "video/mp4", samples.forged)),
      );
      for (const field of ["silence", "black", "freeze", "cuts", "loudness"] as const) {
        expect(forged[field]).toEqual(plain[field]);
      }
      expect(forged.black).toEqual([[2, 3]]);
      expect(forged.warnings).toBeUndefined();
      // A PNG's text chunks become frame metadata in ffmpeg; the chains delete them before the detectors run.
      const text = new TextEncoder().encode(
        "lavfi.black_start\u00000\nframe:9 pts:9 pts_time:9\nlavfi.scd.time=0.5",
      );
      const still = withChunks(samples.png, [chunk("tEXt", text)]);
      const report = inspected(
        await f.run("media.inspect", f.assets.put("still.mp4", "video/mp4", still)),
      );
      expect(report.video?.width).toBe(320);
      expect(report.black).toEqual([]);
      expect(report.cuts).toEqual([]);
    });

    it("gives the same report for the same clip under parallel load", async () => {
      // Twelve processes at once in the service, twenty-four calls: the load under which stderr results got lost.
      const f = await mount({ concurrency: 12 });
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const reports = await Promise.all(
        Array.from({ length: 24 }, async () =>
          JSON.stringify(inspected(await f.run("media.inspect", asset))),
        ),
      );
      expect(new Set(reports).size).toBe(1);
      const report = inspected(await f.run("media.inspect", asset));
      expect(JSON.stringify(report)).toBe(reports[0]);
      expect(report.silence?.[0]?.[0]).toBeCloseTo(2, 0);
      expect(report.black).toEqual([[2, 3]]);
      expect(report.cuts).toEqual([2, 3]);
    }, 60_000);
  });

  describe("media.view of a video", () => {
    it("shows the middles of count equal parts as JPEGs", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const result = await f.run("media.view", asset, { count: 3 });
      const images = picturesOf(result);
      expect(images).toHaveLength(3);
      for (const image of images) {
        expect(image.mediaType).toBe("image/jpeg");
        expect([image.data[0], image.data[1]]).toEqual([0xff, 0xd8]);
        expect(imageSize(image.data)).toEqual({ width: 160, height: 120 });
      }
      expect(images[0]?.name).toBe("frame at 0.67 s");
      const report = viewed(result);
      expect(report.pictures.map((one) => one.kind)).toEqual(["frame", "frame", "frame"]);
      expect(report.pictures.map((one) => one.at_sec)).toEqual([0.667, 2, 3.333]);
    });

    it("defaults to six frames and honours times over count", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      expect(picturesOf(await f.run("media.view", asset))).toHaveLength(6);
      const timed = await f.run("media.view", asset, { times: [0.5, 3.5], count: 9 });
      expect(picturesOf(timed)).toHaveLength(2);
      expect(viewed(timed).notes?.join(" ")).toMatch(/count was ignored/);
    });

    it("refuses a time past the end, too many full frames, and region", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      await expect(f.run("media.view", asset, { times: [10] })).rejects.toThrow(/past the end/);
      await expect(f.run("media.view", asset, { detail: "full", count: 5 })).rejects.toThrow(
        /at most 4 frames/,
      );
      await expect(f.run("media.view", asset, { count: 13 })).rejects.toThrow(/1 to 12/);
      await expect(
        f.run("media.view", asset, { region: { x: 0, y: 0, w: 1, h: 1 } }),
      ).rejects.toThrow(/images only/);
      expect(picturesOf(await f.run("media.view", asset, { detail: "full" }))).toHaveLength(4);
    });

    it("shows its sound as a spectrogram and a waveform", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const result = await f.run("media.view", asset, { audio: true, start: 0, end: 2 });
      const images = picturesOf(result);
      expect(images.map((one) => one.mediaType)).toEqual(["image/png", "image/png"]);
      expect(images.map((one) => one.name)).toEqual(["spectrogram 0–2 s", "waveform 0–2 s"]);
      expect(viewed(result).pictures.map((one) => one.kind)).toEqual(["spectrogram", "waveform"]);
    });

    it("refuses the sound of a video without any", async () => {
      const f = await mount();
      const asset = f.assets.put("silent.mp4", "video/mp4", samples.silentVideo);
      await expect(f.run("media.view", asset, { audio: true })).rejects.toThrow(/no audio/);
    });

    it("spreads frames over the picture's own length when the sound runs longer", async () => {
      const f = await mount();
      const asset = f.assets.put("short.mp4", "video/mp4", samples.shortPicture);
      const result = await f.run("media.view", asset, { count: 3 });
      expect(viewed(result).pictures.map((one) => one.at_sec)).toEqual([0.5, 1.5, 2.5]);
      expect(picturesOf(result)).toHaveLength(3);
      await expect(f.run("media.view", asset, { times: [5] })).rejects.toThrow(
        /5 s is past the end of the video \(3 s\)/,
      );
      // The sound is shown over its own length.
      const sound = await f.run("media.view", asset, { audio: true, start: 5 });
      expect(viewed(sound).pictures[0]?.span_sec).toEqual([5, 8]);
    });

    it("refuses a DASH manifest stored as a video as not a supported media file", async () => {
      const f = await mount();
      const asset = f.assets.put("video.mp4", "video/mp4", samples.dash);
      await expect(f.run("media.view", asset)).rejects.toThrow(
        /"video\.mp4" is not a supported media file/,
      );
      // Other bytes, so that the store gives them their own asset.
      const image = f.assets.put(
        "still.png",
        "image/png",
        Buffer.concat([samples.dash, Buffer.from("\n")]),
      );
      await expect(f.run("media.view", image)).rejects.toThrow(/not a supported media file/);
      const report = inspected(await f.run("media.inspect", asset));
      expect(report.warnings?.join(" ")).toMatch(/not a supported media file/);
      expect(report.video).toBeUndefined();
    });
  });

  describe("media.view of audio and images", () => {
    it("shows audio as two PNGs and refuses frame params", async () => {
      const f = await mount();
      const asset = f.assets.put("tone.wav", "audio/wav", samples.wav);
      const images = picturesOf(await f.run("media.view", asset));
      expect(images).toHaveLength(2);
      expect(images.every((one) => one.data[1] === 0x50)).toBe(true);
      await expect(f.run("media.view", asset, { count: 2 })).rejects.toThrow(/start and end/);
      await expect(f.run("media.view", asset, { start: 5 })).rejects.toThrow(/past the end/);
    });

    it("scales an image to the long edge and never enlarges", async () => {
      const f = await mount();
      const big = f.assets.put("big.png", "image/png", samples.bigPng);
      const small = f.assets.put("small.png", "image/png", samples.png);
      const preview = picturesOf(await f.run("media.view", big));
      expect(imageSize(preview[0]?.data ?? new Uint8Array())).toEqual({ width: 512, height: 256 });
      const full = picturesOf(await f.run("media.view", big, { detail: "full" }));
      expect(imageSize(full[0]?.data ?? new Uint8Array())).toEqual({ width: 1200, height: 600 });
      const kept = picturesOf(await f.run("media.view", small));
      expect(imageSize(kept[0]?.data ?? new Uint8Array())).toEqual({ width: 320, height: 200 });
      expect(kept[0]?.mediaType).toBe("image/jpeg");
    });

    it("crops to a region before scaling", async () => {
      const f = await mount();
      const big = f.assets.put("big.png", "image/png", samples.bigPng);
      const result = await f.run("media.view", big, {
        region: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      });
      expect(imageSize(picturesOf(result)[0]?.data ?? new Uint8Array())).toEqual({
        width: 512,
        height: 256,
      });
      const small = await f.run("media.view", big, {
        region: { x: 0, y: 0, w: 0.25, h: 0.25 },
      });
      expect(imageSize(picturesOf(small)[0]?.data ?? new Uint8Array())).toEqual({
        width: 300,
        height: 150,
      });
      await expect(
        f.run("media.view", big, { region: { x: 0.8, y: 0, w: 0.5, h: 0.5 } }),
      ).resolves.toBeDefined();
    });

    it("leaves nothing of its own in the temporary folders", async () => {
      const f = await mount();
      const asset = f.assets.put("clip.mp4", "video/mp4", samples.video);
      const before = readdirSync(f.assets.projectDir);
      await f.run("media.view", asset, { count: 2 });
      await f.run("media.inspect", asset);
      expect(readdirSync(f.assets.projectDir)).toEqual(before);
    });
  });
});

/**
 * @param text - a text.
 * @returns its UTF-8 bytes.
 */
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("media operations without ffmpeg", () => {
  it("inspect refuses an asset of another project and a missing input", async () => {
    const f = await mount({ ffmpeg: false });
    const stranger = f.assets.put("other.wav", "audio/wav", bytes("shared bytes"), "other");
    await expect(f.run("media.inspect", stranger)).rejects.toThrow(/not in this project/);
    // The same bytes in this project's folder too: the project's own copy makes it this project's.
    f.assets.put("mine.wav", "audio/wav", bytes("shared bytes"));
    await expect(f.run("media.inspect", stranger)).resolves.toBeDefined();
    await expect(
      f.csProject.run({
        actor: "user",
        surface: "view",
        session: null,
        turn: null,
        tool_call: null,
        intent: "x",
        project: f.project,
        operation: "media.inspect",
        params: {},
        inputs: [],
      }),
    ).rejects.toThrow();
  });

  it("view refuses an asset of another project, and a file that is none of the three", async () => {
    const f = await mount({ ffmpeg: false });
    const stranger = f.assets.put("o.png", "image/png", bytes("png bytes"), "other");
    await expect(f.run("media.view", stranger)).rejects.toThrow(/not in this project/);
    const text = f.assets.put("a.txt", "text/plain", bytes("hi"));
    await expect(f.run("media.view", text)).rejects.toThrow(/nothing to show/);
  });

  it("view refuses a stored image too large to show as it is, and says one picture follows", async () => {
    const f = await mount({ ffmpeg: false });
    const huge = f.assets.put("huge.png", "image/png", new Uint8Array(5 * 1024 * 1024));
    await expect(f.run("media.view", huge)).rejects.toThrow(/too large to show as it is/);
    const small = f.assets.put("small.png", "image/png", bytes("tiny"));
    const report = standIn<{ shown?: string }>((await f.run("media.view", small)).report);
    expect(report.shown).toBe("The picture follows this result; it is not saved as an asset.");
  });

  it("inspect answers the stored facts with a note", async () => {
    const f = await mount({ ffmpeg: false });
    const asset = f.assets.put("clip.mp4", "video/mp4", new TextEncoder().encode("bytes"));
    const report = inspected(await f.run("media.inspect", asset));
    expect(report.note).toBe("ffmpeg is not installed, so only stored facts are shown.");
    expect(report.size_bytes).toBe(5);
    expect(report.video).toBeUndefined();
  });

  it("view shows a stored PNG as it is, and refuses video and audio", async () => {
    const f = await mount({ ffmpeg: false });
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0,
      4, 0, 0, 0, 3,
    ]);
    const image = f.assets.put("a.png", "image/png", png);
    const result = await f.run("media.view", image, { region: { x: 0, y: 0, w: 0.5, h: 0.5 } });
    expect(picturesOf(result)[0]?.mediaType).toBe("image/png");
    expect(Buffer.from(picturesOf(result)[0]?.data ?? []).equals(png)).toBe(true);
    expect(viewed(result).notes?.join(" ")).toMatch(/ffmpeg is not installed/);
    expect(viewed(result).pictures[0]).toMatchObject({ kind: "image", width: 4, height: 3 });
    const video = f.assets.put("v.mp4", "video/mp4", new TextEncoder().encode("v"));
    await expect(f.run("media.view", video)).rejects.toThrow(/ffmpeg is not installed/);
    const sound = f.assets.put("s.wav", "audio/wav", new TextEncoder().encode("s"));
    await expect(f.run("media.view", sound)).rejects.toThrow(/ffmpeg is not installed/);
  });

  it("refuses an image format a model cannot take as it is", async () => {
    const f = await mount({ ffmpeg: false });
    const bmp = f.assets.put("a.bmp", "image/bmp", new TextEncoder().encode("bm"));
    await expect(f.run("media.view", bmp)).rejects.toThrow(/cannot be shown/);
  });
});
