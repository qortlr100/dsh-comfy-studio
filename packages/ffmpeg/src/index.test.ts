/**
 * Unit tests of the `csFfmpeg` runner: placeholders, errors, probing, the input restrictions, stopping, the managed
 * subprocess path, the defaults, `available()` and the concurrency limit. Cases that need a real ffmpeg skip when none
 * is installed; the rest run on fake binaries written as small node scripts.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import type { SubprocessHandle, SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import CsFfmpeg, {
  Config,
  DEFAULT_FORMAT_WHITELIST,
  DEFAULT_MAX_PIXELS,
  FfmpegError,
  type FfmpegFailure,
} from "./index.ts";

const FFMPEG = process.env["CS_FFMPEG"] ?? "ffmpeg";
const FFPROBE = process.env["CS_FFPROBE"] ?? "ffprobe";
const hasFfmpeg =
  spawnSync(FFMPEG, ["-version"]).status === 0 && spawnSync(FFPROBE, ["-version"]).status === 0;

/** The part of a subprocess handle that `csFfmpeg` reads. */
type FakeHandle = Pick<SubprocessHandle, "collected" | "done" | "terminate" | "waitForExit">;

interface Fixture {
  context: Context;
  ffmpeg: CsFfmpeg;
  dir: string;
}
const fixtures: Fixture[] = [];
const scratch: string[] = [];

/**
 * A stand-in for the harness subprocess service: spawns through `child_process` and exposes the collected streams the
 * way `SubprocessHandle` does, so the managed execution path runs without the real provider.
 */
class FakeSubprocess {
  readonly specs: SubprocessSpawnSpec[] = [];
  terminated = 0;
  /** Whether the handle exposes collected streams, as a provider configured without collection would not. */
  collectStreams = true;

  spawn(spec: SubprocessSpawnSpec): FakeHandle {
    this.specs.push(spec);
    const [program, ...args] = spec.argv;
    const child = spawn(program ?? "", args, { cwd: spec.cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.on("close", (exitCode, signal) => {
          resolve({ exitCode, signal });
        });
        child.on("error", () => {
          resolve({ exitCode: null, signal: null });
        });
      },
    );
    return {
      collected: this.collectStreams
        ? {
            stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
            stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
          }
        : {},
      done,
      terminate: () => {
        this.terminated += 1;
        child.kill("SIGKILL");
      },
      waitForExit: () => done.then(() => true),
    };
  }
}

/**
 * Start the runner in a bare Cordis root.
 * @param config - config values to override; the binaries default to the real ones.
 * @param subprocess - a fake harness subprocess service, when the managed path is under test.
 * @returns the fixture with a scratch directory.
 */
async function start(config: Partial<Config> = {}, subprocess?: FakeSubprocess): Promise<Fixture> {
  const context = new Context();
  if (subprocess !== undefined) context.provide("subprocess", subprocess);
  await context.plugin(CsFfmpeg, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE, ...config }).await();
  const fixture = {
    context,
    ffmpeg: context.csFfmpeg,
    dir: mkdtempSync(join(tmpdir(), "cs-ffmpeg-test-")),
  };
  fixtures.push(fixture);
  return fixture;
}

/**
 * @param prefix - the folder name's start.
 * @returns a new scratch folder, removed after the test.
 */
function folder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

/**
 * Write an executable node script into a scratch directory.
 * @param name - the file name.
 * @param body - the script body after the shebang line.
 * @returns the script's path.
 */
function fakeBinary(name: string, body: string): string {
  const path = join(folder("cs-ffmpeg-bin-"), name);
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/**
 * Make a file with the ffmpeg binary itself, outside the service (lavfi sources are not service inputs).
 * @param path - where to write it.
 * @param args - the arguments before the output path.
 * @returns the path.
 */
function make(path: string, args: string[]): string {
  const made = spawnSync(FFMPEG, ["-v", "error", "-y", ...args, path]);
  if (made.status !== 0) throw new Error(`could not make ${path}: ${made.stderr.toString()}`);
  return path;
}

/**
 * A solid-color clip made with the binary.
 * @param dir - the folder.
 * @param name - the file name.
 * @param seconds - the length.
 * @returns the clip's path.
 */
function clip(dir: string, name: string, seconds: number): string {
  return make(join(dir, name), [
    "-f",
    "lavfi",
    "-i",
    `color=c=red:s=160x90:d=${String(seconds)}:r=10`,
    "-pix_fmt",
    "yuv420p",
  ]);
}

/**
 * @param items - a list that must not be empty.
 * @returns its first item.
 */
function first<T>(items: readonly T[]): T {
  const [item] = items;
  if (item === undefined) throw new Error("expected at least one item");
  return item;
}

/**
 * @param reason - the expected failure reason.
 * @returns a matcher for an FfmpegError with that reason.
 */
function failedWith(reason: FfmpegFailure): (error: unknown) => boolean {
  return (error) => error instanceof FfmpegError && error.reason === reason;
}

/**
 * @param dir - a folder.
 * @returns the input links the service left in it.
 */
function leftLinks(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith("cs-input-"));
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) {
    await fixture.context.fiber.dispose();
    rmSync(fixture.dir, { recursive: true, force: true });
  }
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!hasFfmpeg)("csFfmpeg with ffmpeg", () => {
  it("runs a command with expanded inputs, outputs and list files, and probes the result", async () => {
    const fixture = await start();
    const red = clip(fixture.dir, "red.mp4", 1);
    const copied = await fixture.ffmpeg.run({
      argv: [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        "{{in:0}}",
        "-c",
        "copy",
        "{{out:copy.mp4}}",
      ],
      inputs: [red],
      outputs: ["copy.mp4"],
      dir: fixture.dir,
      files: [{ name: "list.txt", content: "file '{{in:0}}'\nout '{{out:copy.mp4}}'" }],
    });
    // The input is named through a link without an extension, removed once the command ends.
    expect(readFileSync(join(fixture.dir, "list.txt"), "utf8")).toMatch(
      new RegExp(`^file '${fixture.dir}/cs-input-0-[0-9a-f]{12}'\nout '${fixture.dir}/copy.mp4'$`),
    );
    expect(leftLinks(fixture.dir)).toEqual([]);
    const probe = await fixture.ffmpeg.probe(first(copied.outputs));
    expect(probe).toMatchObject({ width: 160, height: 90, hasAudio: false, codec: "h264" });
    expect(probe.durationSec).toBeCloseTo(1, 0);
  });

  it("rejects placeholder mistakes, non-zero exits, and unwritten outputs with the command output", async () => {
    const fixture = await start();
    const red = clip(fixture.dir, "red.mp4", 1);
    const run = (argv: string[], inputs: string[], outputs: string[]) =>
      fixture.ffmpeg.run({ argv, inputs, outputs, dir: fixture.dir });
    await expect(run(["ffmpeg", "{{in:3}}"], [red], [])).rejects.toThrow("only 1 were given");
    await expect(run(["ffmpeg", "{{out:nope.mp4}}"], [], [])).rejects.toThrow(
      "undeclared output 'nope.mp4'",
    );
    await expect(
      run(["ffmpeg", "-i", "{{in:0}}", "-c:v", "no_such_codec", "{{out:x.mp4}}"], [red], ["x.mp4"]),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof FfmpegError &&
        error.reason === "failed" &&
        error.stderr.length > 0 &&
        error.message.includes("exited with"),
    );
    await expect(run(["ffmpeg", "-version"], [], ["never.mp4"])).rejects.toThrow(
      "did not write declared output 'never.mp4'",
    );
    await expect(run(["/no/such/program"], [], [])).rejects.toThrow(FfmpegError);
    await expect(run([], [], [])).rejects.toThrow();
    const text = join(fixture.dir, "note.txt");
    writeFileSync(text, "not a video");
    await expect(fixture.ffmpeg.probe(text)).rejects.toThrow(FfmpegError);
    expect(leftLinks(fixture.dir)).toEqual([]);
  });

  it("reads the last frame of video bytes as PNG bytes and removes its temporary directory", async () => {
    const fixture = await start();
    const halves = make(join(fixture.dir, "halves.mp4"), [
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=16x16:d=1:r=10",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=16x16:d=1:r=10",
      "-filter_complex",
      "[0:v][1:v]concat=n=2:v=1",
      "-pix_fmt",
      "yuv420p",
    ]);
    const run = vi.spyOn(fixture.ffmpeg, "run");
    const png = await fixture.ffmpeg.lastFrame(readFileSync(halves));
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const temporary = first(run.mock.calls)[0].dir;
    expect(existsSync(temporary)).toBe(false);
    run.mockRestore();
    writeFileSync(join(fixture.dir, "last.png"), png);
    const pixel = await fixture.ffmpeg.run({
      argv: [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        "{{in:0}}",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "{{out:pixel.rgb}}",
      ],
      inputs: [join(fixture.dir, "last.png")],
      outputs: ["pixel.rgb"],
      dir: fixture.dir,
    });
    const [red, , blue] = readFileSync(first(pixel.outputs));
    expect((blue ?? 0) > 200 && (red ?? 255) < 50).toBe(true);
    const failing = vi.spyOn(fixture.ffmpeg, "run");
    await expect(fixture.ffmpeg.lastFrame(Buffer.from("not a video"))).rejects.toThrow(FfmpegError);
    expect(existsSync(first(failing.mock.calls)[0].dir)).toBe(false);
  });

  it("runs through the harness subprocess service when it is mounted, and terminates on timeout", async () => {
    const subprocess = new FakeSubprocess();
    const fixture = await start({}, subprocess);
    const red = clip(fixture.dir, "red.mp4", 1);
    expect((await fixture.ffmpeg.probe(red)).codec).toBe("h264");
    expect(subprocess.specs[0]?.argv[0]).toBe(FFPROBE);
    await expect(
      fixture.ffmpeg.run({
        argv: ["sleep", "5"],
        inputs: [],
        outputs: [],
        dir: fixture.dir,
        timeoutMs: 100,
      }),
    ).rejects.toSatisfy(failedWith("timeout"));
    expect(subprocess.terminated).toBe(1);
    const silent = new FakeSubprocess();
    silent.collectStreams = false;
    const managed = await start({}, silent);
    expect(
      await managed.ffmpeg.run({
        argv: ["ffmpeg", "-version"],
        inputs: [],
        outputs: [],
        dir: managed.dir,
      }),
    ).toMatchObject({ stdout: "", stderr: "", exitCode: 0, stderrTruncated: false });
  });
});

describe.skipIf(!hasFfmpeg)("csFfmpeg input restrictions with ffmpeg", () => {
  /** Media the studio handles, and the folder of files a manifest must not reach. */
  let media: string;
  let other: string;
  let mp4: string;
  let wav: string;
  let png: string;
  let jpg: string;
  let secretTs: string;
  let dashDir: string;

  beforeAll(() => {
    media = mkdtempSync(join(tmpdir(), "cs-ffmpeg-media-"));
    other = mkdtempSync(join(tmpdir(), "cs-ffmpeg-other-"));
    mp4 = clip(media, "clip.mp4", 1);
    wav = make(join(media, "tone.wav"), ["-f", "lavfi", "-i", "sine=f=440:d=1"]);
    png = make(join(media, "still.png"), [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=64x48",
      "-frames:v",
      "1",
    ]);
    jpg = make(join(media, "still.jpg"), [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=64x48",
      "-frames:v",
      "1",
    ]);
    secretTs = make(join(other, "secret.ts"), [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=64x64:r=10",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "mpegts",
    ]);
    dashDir = join(other, "dash");
    mkdirSync(dashDir);
    make(join(dashDir, "out.mpd"), [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=64x64:r=10",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "dash",
    ]);
    return () => {
      rmSync(media, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    };
  });

  /**
   * The three manifests, each naming a video in another folder, in a folder of uploads.
   * @returns the uploads folder and the manifest paths.
   */
  function manifests(): { uploads: string; dash: string; hls: string; concat: string } {
    const uploads = folder("cs-ffmpeg-uploads-");
    const mpd = readFileSync(join(dashDir, "out.mpd"), "utf8").replace(
      "<Period",
      `<BaseURL>${dashDir}/</BaseURL>\n<Period`,
    );
    const dash = join(uploads, "video");
    writeFileSync(dash, mpd);
    // HLS is detected only with a playlist extension, so this one has it: the worst case.
    const hls = join(uploads, "playlist.m3u8");
    writeFileSync(
      hls,
      `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXTINF:1.0,\n${secretTs}\n#EXT-X-ENDLIST\n`,
    );
    // ffconcat's default safe mode refuses absolute paths, but not a relative path into a subfolder.
    mkdirSync(join(uploads, "sub"));
    writeFileSync(join(uploads, "sub", "secret.ts"), readFileSync(secretTs));
    const concat = join(uploads, "list");
    writeFileSync(concat, "ffconcat version 1.0\nfile sub/secret.ts\n");
    return { uploads, dash, hls, concat };
  }

  it("reads mp4, wav, png and an image called .jpg through probe and a command", async () => {
    const fixture = await start();
    expect(await fixture.ffmpeg.probe(mp4)).toMatchObject({ codec: "h264", width: 160 });
    expect(await fixture.ffmpeg.probe(wav)).toMatchObject({ hasAudio: true, codec: null });
    expect(await fixture.ffmpeg.probe(png)).toMatchObject({ width: 64, height: 48 });
    expect(await fixture.ffmpeg.probe(jpg)).toMatchObject({ width: 64, height: 48 });
    const frame = (input: string, output: string) =>
      fixture.ffmpeg.run({
        argv: [
          "ffmpeg",
          "-y",
          "-v",
          "error",
          "-i",
          "{{in:0}}",
          "-frames:v",
          "1",
          `{{out:${output}}}`,
        ],
        inputs: [input],
        outputs: [output],
        dir: fixture.dir,
      });
    await expect(frame(mp4, "a.png")).resolves.toBeDefined();
    await expect(frame(png, "b.png")).resolves.toBeDefined();
    await expect(frame(jpg, "c.png")).resolves.toBeDefined();
    await expect(
      fixture.ffmpeg.run({
        argv: ["ffmpeg", "-y", "-v", "error", "-i", "{{in:0}}", "-t", "0.5", "{{out:d.wav}}"],
        inputs: [wav],
        outputs: ["d.wav"],
        dir: fixture.dir,
      }),
    ).resolves.toBeDefined();
    expect(leftLinks(fixture.dir)).toEqual([]);
  });

  it("refuses DASH, HLS and ffconcat files that name another video, in probe and in a frame extraction", async () => {
    const { uploads, dash, hls, concat } = manifests();
    // Each file is a real attack: the plain binary follows it to the other video.
    expect(plainBinaryReadsFrame(dash)).toBe(true);
    expect(plainBinaryReadsFrame(hls)).toBe(true);
    expect(plainBinaryReadsFrame(concat)).toBe(true);
    const fixture = await start();
    for (const manifest of [dash, hls, concat]) {
      await expect(fixture.ffmpeg.probe(manifest)).rejects.toThrow(FfmpegError);
      await expect(
        fixture.ffmpeg.run({
          argv: [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            "{{in:0}}",
            "-frames:v",
            "1",
            "{{out:frame.png}}",
          ],
          inputs: [manifest],
          outputs: ["frame.png"],
          dir: uploads,
        }),
      ).rejects.toThrow(FfmpegError);
      expect(existsSync(join(uploads, "frame.png"))).toBe(false);
    }
    // DASH and ffconcat are detected and refused by name; HLS is not even detected without its extension.
    await expect(fixture.ffmpeg.probe(dash)).rejects.toSatisfy(failedWith("not_allowed"));
    await expect(fixture.ffmpeg.probe(concat)).rejects.toSatisfy(failedWith("not_allowed"));
    await expect(fixture.ffmpeg.probe(dash)).rejects.toThrow(/not a supported media file/);
    // A forced demuxer meets the same list.
    for (const [format, manifest] of [
      ["hls", hls],
      ["concat", concat],
      ["dash", dash],
    ] as const) {
      await expect(
        fixture.ffmpeg.run({
          argv: [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-f",
            format,
            "-i",
            "{{in:0}}",
            "{{out:frame.png}}",
          ],
          inputs: [manifest],
          outputs: ["frame.png"],
          dir: uploads,
        }),
      ).rejects.toSatisfy(failedWith("not_allowed"));
    }
    expect(existsSync(join(uploads, "frame.png"))).toBe(false);
    expect(leftLinks(uploads)).toEqual([]);
  });

  it("refuses a picture larger than maxPixels", async () => {
    const fixture = await start({ maxPixels: 100 });
    await expect(
      fixture.ffmpeg.run({
        argv: ["ffmpeg", "-y", "-v", "error", "-i", "{{in:0}}", "{{out:big.png}}"],
        inputs: [png],
        outputs: ["big.png"],
        dir: fixture.dir,
      }),
    ).rejects.toThrow(FfmpegError);
    expect(existsSync(join(fixture.dir, "big.png"))).toBe(false);
  });
});

/**
 * @param path - a file.
 * @returns whether the plain binary, with only `-protocol_whitelist file`, decodes a 64x64 frame from it: the pixels
 *   of the other video the file names.
 */
function plainBinaryReadsFrame(path: string): boolean {
  const out = join(folder("cs-ffmpeg-plain-"), "frame.rgb");
  const extract = spawnSync(FFMPEG, [
    "-v",
    "error",
    "-protocol_whitelist",
    "file",
    "-i",
    path,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "gray",
    out,
  ]);
  return extract.status === 0 && existsSync(out) && readFileSync(out).length === 64 * 64;
}

/** A fake ffmpeg that records its arguments and what each input link points to. */
const RECORDER = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const targets = args.filter((arg) => arg.includes("cs-input-")).map((arg) => fs.realpathSync(arg));
fs.writeFileSync("argv.json", JSON.stringify({ args, targets }));
`;

/**
 * @param pixels - the configured pixel limit.
 * @returns the options the service puts before every input with the default format list.
 */
function guardOf(pixels: number): string[] {
  return [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    DEFAULT_FORMAT_WHITELIST,
    "-max_pixels",
    String(pixels),
  ];
}

/**
 * @param value - a JSON value.
 * @returns its items as strings when it is an array, else none.
 */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/**
 * @param dir - the command's folder.
 * @returns what the recorder wrote.
 */
function recorded(dir: string): { args: string[]; targets: string[] } {
  const parsed: unknown = JSON.parse(readFileSync(join(dir, "argv.json"), "utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("no record");
  return {
    args: strings(Reflect.get(parsed, "args")),
    targets: strings(Reflect.get(parsed, "targets")),
  };
}

describe("csFfmpeg input restrictions", () => {
  it("puts the options immediately before every -i of ffmpeg, and at the end for ffprobe", async () => {
    const ffmpegPath = fakeBinary("ffmpeg", RECORDER);
    const ffprobePath = fakeBinary("ffprobe", RECORDER);
    const fixture = await start({ ffmpegPath, ffprobePath, maxPixels: 4096 });
    const one = join(fixture.dir, "one.mp4");
    const two = join(fixture.dir, "two.jpg");
    writeFileSync(one, "1");
    writeFileSync(two, "2");
    await fixture.ffmpeg.run({
      argv: [
        "ffmpeg",
        "-y",
        "-protocol_whitelist",
        "file,http",
        "-ss",
        "1",
        "-i",
        "{{in:0}}",
        "-i",
        "{{in:1}}",
        "-f",
        "null",
        "-",
      ],
      inputs: [one, two],
      outputs: [],
      dir: fixture.dir,
    });
    const { args, targets } = recorded(fixture.dir);
    const guard = guardOf(4096);
    const inputs = args.flatMap((arg, at) => (arg === "-i" ? [at] : []));
    expect(inputs).toHaveLength(2);
    for (const at of inputs) {
      expect(args.slice(at - guard.length, at)).toEqual(guard);
      expect(args[at + 1]).toMatch(/\/cs-input-\d-[0-9a-f]{12}$/);
    }
    // The caller's options stay, before ours, so ours are the ones ffmpeg uses.
    expect(args.slice(0, 5)).toEqual(["-y", "-protocol_whitelist", "file,http", "-ss", "1"]);
    expect(targets).toEqual([one, two]);
    expect(leftLinks(fixture.dir)).toEqual([]);

    await fixture.ffmpeg.run({
      argv: ["ffprobe", "-v", "error", "{{in:0}}"],
      inputs: [one],
      outputs: [],
      dir: fixture.dir,
    });
    const probed = recorded(fixture.dir).args;
    expect(probed.slice(-guard.length)).toEqual(guard);
    expect(probed[2]).toMatch(/\/cs-input-0-/);
  });

  it("refuses inputs that are not absolute paths of existing files, and arguments that reach other files", async () => {
    const fixture = await start({ ffmpegPath: fakeBinary("ffmpeg", RECORDER) });
    const file = join(fixture.dir, "in.mp4");
    writeFileSync(file, "x");
    const run = (argv: string[], inputs: string[] = [file]) =>
      fixture.ffmpeg.run({ argv, inputs, outputs: [], dir: fixture.dir });
    const plain = ["ffmpeg", "-i", "{{in:0}}"];
    for (const input of [
      "in.mp4",
      join(fixture.dir, "missing.mp4"),
      fixture.dir,
      "http://example.invalid/a.mp4",
      "-i",
      "file:/etc/passwd",
    ]) {
      await expect(run(plain, [input])).rejects.toSatisfy(failedWith("refused"));
    }
    for (const argv of [
      ["ffmpeg", "-i", "/etc/hostname"],
      ["ffmpeg", "-i", "file:{{in:0}}"],
      ["ffmpeg", "-i", "{{in:0}}", "-vf", "movie=/etc/x.mp4[m];[in][m]overlay"],
      ["ffmpeg", "-i", "{{in:0}}", "-filter_complex", "amovie@a=x.wav"],
      ["ffmpeg", "-i", "{{in:0}}", "-filter_complex_script", "graph.txt"],
      ["ffmpeg", "-i", "{{in:0}}", "-/vf", "graph.txt"],
      ["ffmpeg", "-i", "{{in:0}}", "-attach", "/etc/hostname"],
      ["ffprobe", "-i", "concat:{{in:0}}"],
    ]) {
      await expect(run(argv)).rejects.toSatisfy(failedWith("refused"));
    }
    expect(existsSync(join(fixture.dir, "argv.json"))).toBe(false);
    // An output called movie is fine; only a filter graph that opens one is refused.
    await expect(run([...plain, "-metadata", "title=movie=1"])).resolves.toBeDefined();
  });

  it("stops a running command promptly when its signal aborts, and a waiting one before it starts", async () => {
    const ffmpegPath = fakeBinary(
      "ffmpeg",
      `require("node:fs").appendFileSync("started.txt", "x"); setTimeout(() => {}, 30_000);`,
    );
    const fixture = await start({ ffmpegPath, concurrency: 1 });
    const running = new AbortController();
    const waiting = new AbortController();
    const began = Date.now();
    const head = fixture.ffmpeg.run({
      argv: ["ffmpeg"],
      inputs: [],
      outputs: [],
      dir: fixture.dir,
      signal: running.signal,
    });
    const second = fixture.ffmpeg.run({
      argv: ["ffmpeg"],
      inputs: [],
      outputs: [],
      dir: fixture.dir,
      signal: waiting.signal,
    });
    const settled = Promise.allSettled([head, second]);
    await vi.waitFor(() => {
      expect(existsSync(join(fixture.dir, "started.txt"))).toBe(true);
    });
    waiting.abort();
    running.abort();
    const [one, two] = await settled;
    expect(Date.now() - began).toBeLessThan(5_000);
    expect(one?.status === "rejected" && failedWith("stopped")(one.reason)).toBe(true);
    expect(two?.status === "rejected" && failedWith("stopped")(two.reason)).toBe(true);
    expect(readFileSync(join(fixture.dir, "started.txt"), "utf8")).toBe("x");
    // The slot was given back.
    const done = new AbortController();
    done.abort();
    await expect(
      fixture.ffmpeg.run({
        argv: ["ffmpeg"],
        inputs: [],
        outputs: [],
        dir: fixture.dir,
        signal: done.signal,
      }),
    ).rejects.toSatisfy(failedWith("stopped"));
    const quick = await start({ ffmpegPath: fakeBinary("ffmpeg", ""), concurrency: 1 });
    await expect(
      quick.ffmpeg.run({ argv: ["ffmpeg"], inputs: [], outputs: [], dir: quick.dir }),
    ).resolves.toBeDefined();
  });

  it("stops a managed command when its signal aborts", async () => {
    const subprocess = new FakeSubprocess();
    const ffmpegPath = fakeBinary("ffmpeg", "setTimeout(() => {}, 30_000);");
    const fixture = await start({ ffmpegPath }, subprocess);
    const controller = new AbortController();
    const run = fixture.ffmpeg.run({
      argv: ["ffmpeg"],
      inputs: [],
      outputs: [],
      dir: fixture.dir,
      signal: controller.signal,
    });
    await vi.waitFor(() => {
      expect(subprocess.specs).toHaveLength(1);
    });
    controller.abort();
    await expect(run).rejects.toSatisfy(failedWith("stopped"));
    expect(subprocess.specs[0]?.signal).toBe(controller.signal);
    expect(subprocess.terminated).toBeGreaterThan(0);
  });

  it("keeps the tail of a long stderr and says it was cut", async () => {
    const ffmpegPath = fakeBinary(
      "ffmpeg",
      `process.stderr.write("a".repeat(5000) + "THE END"); process.stdout.write("ok");`,
    );
    const fixture = await start({ ffmpegPath, outputLimitBytes: 1000 });
    const result = await fixture.ffmpeg.run({
      argv: ["ffmpeg"],
      inputs: [],
      outputs: [],
      dir: fixture.dir,
    });
    expect(result.stderrTruncated).toBe(true);
    expect(result.stderr).toHaveLength(1000);
    expect(result.stderr.endsWith("THE END")).toBe(true);
    expect(result.stdout).toBe("ok");
    const short = await start({ ffmpegPath: fakeBinary("ffmpeg", `process.stderr.write("hi");`) });
    expect(
      await short.ffmpeg.run({ argv: ["ffmpeg"], inputs: [], outputs: [], dir: short.dir }),
    ).toMatchObject({ stderr: "hi", stderrTruncated: false });
  });

  it("passes a probe's time limit to the command", async () => {
    const fixture = await start({
      ffprobePath: fakeBinary("ffprobe", "setTimeout(() => {}, 30_000);"),
    });
    const file = join(fixture.dir, "in.mp4");
    writeFileSync(file, "x");
    const began = Date.now();
    await expect(fixture.ffmpeg.probe(file, { timeoutMs: 100 })).rejects.toSatisfy(
      failedWith("timeout"),
    );
    expect(Date.now() - began).toBeLessThan(5_000);
  });
});

describe("csFfmpeg probe parsing and configuration", () => {
  it("reports nulls for fields ffprobe does not know, and the video stream duration", async () => {
    const fixture = await start();
    vi.spyOn(fixture.ffmpeg, "run").mockResolvedValueOnce({
      outputs: [],
      stdout: "{}",
      stderr: "",
      exitCode: 0,
    });
    expect(await fixture.ffmpeg.probe("/any")).toEqual({
      durationSec: null,
      videoDurationSec: null,
      width: null,
      height: null,
      hasAudio: false,
      codec: null,
    });
    vi.spyOn(fixture.ffmpeg, "run").mockResolvedValueOnce({
      outputs: [],
      stdout: JSON.stringify({
        streams: [
          { codec_type: "video", duration: "2.5", codec_name: "vp9" },
          { codec_type: "audio" },
        ],
      }),
      stderr: "",
      exitCode: 0,
    });
    expect(await fixture.ffmpeg.probe("/any")).toEqual({
      durationSec: 2.5,
      videoDurationSec: 2.5,
      width: null,
      height: null,
      hasAudio: true,
      codec: "vp9",
    });
  });

  it("rejects probe output that is not JSON with an FfmpegError", async () => {
    const fixture = await start();
    vi.spyOn(fixture.ffmpeg, "run").mockResolvedValueOnce({
      outputs: [],
      stdout: "oops",
      stderr: "",
      exitCode: 0,
    });
    await expect(fixture.ffmpeg.probe("/any")).rejects.toThrow(FfmpegError);
  });

  it("defaults the binaries, the output limit, a concurrency of two, the format list and the pixel limit", () => {
    expect(Config({})).toEqual({
      ffmpegPath: "ffmpeg",
      ffprobePath: "ffprobe",
      outputLimitBytes: 1_048_576,
      concurrency: 2,
      formatWhitelist: DEFAULT_FORMAT_WHITELIST,
      maxPixels: DEFAULT_MAX_PIXELS,
    });
    expect(DEFAULT_MAX_PIXELS).toBe(67_108_864);
    for (const unsafe of ["dash", "hls", "concat", "image2", "lavfi", "ffmetadata"]) {
      expect(DEFAULT_FORMAT_WHITELIST.split(",")).not.toContain(unsafe);
    }
    expect(Config({ ffmpegPath: "x", ffprobePath: "y" })).toMatchObject({
      ffmpegPath: "x",
      ffprobePath: "y",
    });
    expect(() => Config({ concurrency: 0 })).toThrow();
    expect(() => Config({ formatWhitelist: "mov, matroska" })).toThrow();
    expect(() => Config({ maxPixels: 0 })).toThrow();
  });
});

describe("csFfmpeg with fake binaries", () => {
  it("reports availability from a binary that starts, and caches the answer", async () => {
    const counter = join(folder("cs-ffmpeg-cnt-"), "count.txt");
    const fake = fakeBinary(
      "ffmpeg",
      `require("node:fs").appendFileSync(${JSON.stringify(counter)}, "x");`,
    );
    const fixture = await start({ ffmpegPath: fake });
    expect(await fixture.ffmpeg.available()).toBe(true);
    expect(await fixture.ffmpeg.available()).toBe(true);
    expect(readFileSync(counter, "utf8")).toBe("x");
  });

  it("reports unavailable for a missing binary or one that exits non-zero", async () => {
    const missing = await start({ ffmpegPath: join(tmpdir(), "cs-ffmpeg-no-such-binary") });
    expect(await missing.ffmpeg.available()).toBe(false);
    const broken = await start({ ffmpegPath: fakeBinary("ffmpeg", "process.exit(3);") });
    expect(await broken.ffmpeg.available()).toBe(false);
  });

  it("caches a false answer for 60 seconds only, then checks again", async () => {
    // Only Date is faked, so child processes and their timeouts run on real time.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const late = join(folder("cs-ffmpeg-late-"), "ffmpeg");
      const fixture = await start({ ffmpegPath: late });
      expect(await fixture.ffmpeg.available()).toBe(false);
      writeFileSync(late, "#!/usr/bin/env node\n");
      chmodSync(late, 0o755);
      vi.advanceTimersByTime(59_000);
      // Within the window the answer stays false: the binary is not started again.
      expect(await fixture.ffmpeg.available()).toBe(false);
      vi.advanceTimersByTime(2_000);
      expect(await fixture.ffmpeg.available()).toBe(true);
      vi.advanceTimersByTime(3_600_000);
      expect(await fixture.ffmpeg.available()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a fake command and maps argv[0] to the configured binary", async () => {
    const fake = fakeBinary(
      "ffmpeg",
      `require("node:fs").writeFileSync(process.argv[2], process.argv.slice(3).join(","));`,
    );
    const fixture = await start({ ffmpegPath: fake });
    const result = await fixture.ffmpeg.run({
      argv: ["ffmpeg", "{{out:a.txt}}", "one", "two"],
      inputs: [],
      outputs: ["a.txt"],
      dir: fixture.dir,
    });
    expect(readFileSync(first(result.outputs), "utf8")).toBe("one,two");
  });

  it("runs at most `concurrency` processes at once", async () => {
    const fake = fakeBinary(
      "ffmpeg",
      `
const fs = require("node:fs");
const id = process.argv[2];
fs.appendFileSync("log.txt", "start " + id + "\\n");
setTimeout(() => { fs.appendFileSync("log.txt", "end " + id + "\\n"); }, 150);
`,
    );
    const fixture = await start({ ffmpegPath: fake, concurrency: 2 });
    const calls = ["a", "b", "c", "d", "e"].map((id) =>
      fixture.ffmpeg.run({ argv: ["ffmpeg", id], inputs: [], outputs: [], dir: fixture.dir }),
    );
    await Promise.all(calls);
    const lines = readFileSync(join(fixture.dir, "log.txt"), "utf8").trim().split("\n");
    let running = 0;
    let peak = 0;
    for (const line of lines) {
      running += line.startsWith("start") ? 1 : -1;
      peak = Math.max(peak, running);
    }
    expect(peak).toBe(2);
  });

  it("serves waiting calls in first-in-first-out order", async () => {
    const fake = fakeBinary(
      "ffmpeg",
      `
const fs = require("node:fs");
fs.appendFileSync("log.txt", process.argv[2] + "\\n");
`,
    );
    const fixture = await start({ ffmpegPath: fake, concurrency: 1 });
    const ids = ["a", "b", "c", "d", "e"];
    await Promise.all(
      ids.map((id) =>
        fixture.ffmpeg.run({ argv: ["ffmpeg", id], inputs: [], outputs: [], dir: fixture.dir }),
      ),
    );
    expect(readFileSync(join(fixture.dir, "log.txt"), "utf8").trim().split("\n")).toEqual(ids);
  });

  it("frees a slot when a command fails, so waiting calls still run", async () => {
    const fake = fakeBinary("ffmpeg", "process.exit(1);");
    const fixture = await start({ ffmpegPath: fake, concurrency: 1 });
    const run = () =>
      fixture.ffmpeg.run({ argv: ["ffmpeg"], inputs: [], outputs: [], dir: fixture.dir });
    const results = await Promise.allSettled([run(), run(), run()]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    const ok = await start({ ffmpegPath: fakeBinary("ffmpeg", "") });
    expect(await ok.ffmpeg.available()).toBe(true);
  });
});
