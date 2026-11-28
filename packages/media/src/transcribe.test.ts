/**
 * `media.transcribe` through the real project layer (the operation registered on `csProject`, called with
 * `csProject.run` as the agent tool calls it), with the real ffmpeg service and a real local HTTP server as the
 * transcription endpoint. Also `resolveApiKey`.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import CsFfmpeg from "@cs/ffmpeg";
import CsProject, { OperationFailure, ProjectError } from "@cs/project";
import type { AssetId, RunResult } from "@cs/project/types";
import {
  MemoryAssets,
  agentOrigin,
  asError,
  defined,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { startTranscribeServer, type ReceivedFile } from "./testing/transcribe-server.ts";
import {
  readCapped,
  redact,
  redactAcross,
  resolveApiKey,
  transcribeOperation,
  TranscriptionKeyError,
  type KeyCredentials,
} from "./transcribe.ts";
import {
  MEDIA_COMPONENT,
  MEDIA_LIMITS,
  MEDIA_OPERATIONS,
  MEDIA_SOURCE_ROLE,
  type TranscribeDeps,
} from "./types.ts";

const hasFfmpeg =
  spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
if (!hasFfmpeg) {
  console.warn(
    "ffmpeg or ffprobe is not installed: the media.transcribe tests that need them are skipped.",
  );
}

/** The API key of the tests; no message or report may hold it. */
const KEY = "sk-test-transcribe-0123456789abcdef";

/** The media files the tests transcribe, made once. */
const files = { tone: "", clip: "", mute: "", long: "" };
let mediaDir = "";

/**
 * @param args - ffmpeg's arguments after the common ones, separated by spaces (none holds a space).
 * @param output - the file to write.
 */
function ffmpeg(args: string, output: string): void {
  const argv = ["-y", "-hide_banner", "-loglevel", "error", ...args.split(" "), output];
  const result = spawnSync("ffmpeg", argv);
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr.toString()}`);
}

beforeAll(() => {
  mediaDir = mkdtempSync(join(tmpdir(), "cs-media-transcribe-"));
  if (!hasFfmpeg) return;
  files.tone = join(mediaDir, "tone.wav");
  files.clip = join(mediaDir, "clip.mp4");
  files.mute = join(mediaDir, "mute.mp4");
  files.long = join(mediaDir, "long.flac");
  // Stereo at 44.1 kHz, so that the upload proves the conversion to mono 16 kHz.
  ffmpeg("-f lavfi -i sine=frequency=440:duration=2:sample_rate=44100 -ac 2", files.tone);
  ffmpeg(
    "-f lavfi -i testsrc=size=64x64:rate=10:duration=2 -f lavfi -i sine=frequency=330:duration=2 " +
      "-c:v mpeg4 -c:a aac -shortest",
    files.clip,
  );
  ffmpeg("-f lavfi -i testsrc=size=64x64:rate=10:duration=2 -c:v mpeg4", files.mute);
  ffmpeg("-f lavfi -i anullsrc=r=8000:cl=mono -t 950 -c:a flac", files.long);
}, 30_000);

afterAll(() => {
  rmSync(mediaDir, { recursive: true, force: true });
});

/**
 * @param seconds - the length.
 * @returns a silent 8 kHz mono 16-bit WAV, made without ffmpeg.
 */
function silentWav(seconds: number): Buffer {
  const data = Math.round(seconds * 8000) * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data, 40);
  return Buffer.concat([header, Buffer.alloc(data)]);
}

/** What a test reads from the header of an uploaded WAV. */
interface WavHeader {
  riff: string;
  wave: string;
  format: number;
  channels: number;
  sampleRate: number;
  bits: number;
  seconds: number;
}

/**
 * @param file - the uploaded file part.
 * @returns its WAV header, read chunk by chunk.
 */
function wavHeader(file: ReceivedFile): WavHeader {
  const bytes = Buffer.from(file.bytes);
  const header: WavHeader = {
    riff: bytes.toString("latin1", 0, 4),
    wave: bytes.toString("latin1", 8, 12),
    format: 0,
    channels: 0,
    sampleRate: 0,
    bits: 0,
    seconds: 0,
  };
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      header.format = bytes.readUInt16LE(offset + 8);
      header.channels = bytes.readUInt16LE(offset + 10);
      header.sampleRate = bytes.readUInt32LE(offset + 12);
      header.bits = bytes.readUInt16LE(offset + 22);
    }
    if (id === "data") {
      header.seconds = size / (header.sampleRate * header.channels * (header.bits / 8));
    }
    offset += 8 + size + (size % 2);
  }
  return header;
}

/** What a test says about the stack. */
interface MountOptions {
  /** Leave the ffmpeg service out. */
  noFfmpeg?: boolean;
  /** The key `apiKey` gives; none by default. */
  key?: string;
  /** Replace `apiKey`. */
  apiKey?: () => Promise<string | undefined>;
  /** The server address; the fake server's by default. */
  baseURL?: string;
  /** The store keeps no local files: `path` answers null. */
  noLocalFiles?: boolean;
}

/**
 * Mount the project layer and the ffmpeg service with one project, a fake transcription server, and
 * `media.transcribe` registered over a memory asset store whose files lie in the project's folder.
 * @param options - what the test says.
 * @returns the handle the tests drive.
 */
async function mount(options: MountOptions = {}) {
  const server = await startTranscribeServer();
  onTestFinished(() => server.close());
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  await context.plugin(CsFfmpeg, {}).await();
  const { csProject } = context;
  const assets = new MemoryAssets();
  csProject.registerAssetStore(assets);
  csProject.registerComponent(MEDIA_COMPONENT);
  const project = await chatProject(csProject, services, "Media", userOrigin());
  const folder = csProject.getState(project).project.path;
  const paths = new Map<AssetId, string>();
  const fetches: string[] = [];
  const deps: TranscribeDeps = {
    ffmpeg: () => (options.noFfmpeg === true ? undefined : context.csFfmpeg),
    facts: (asset) => assets.get(asset),
    path: (asset) => (options.noLocalFiles === true ? null : (paths.get(asset) ?? null)),
    // The project's own folder holds the asset: told apart from where the bytes are read.
    owns: (asset) => paths.get(asset)?.startsWith(`${folder}/`) === true,
    read: (asset) => assets.read(asset),
    transcription: { baseURL: options.baseURL ?? server.baseURL, model: "test-model" },
    apiKey: options.apiKey ?? (() => Promise.resolve(options.key)),
    fetch: (input, init) => {
      fetches.push(input instanceof Request ? input.url : input.toString());
      return fetch(input, init);
    },
  };
  csProject.registerOperation(transcribeOperation(deps));
  return {
    server,
    fetches,
    /**
     * Add a file as an asset of the project.
     * @param file - the file to copy into the project's folder (or into `outside`).
     * @param mime - its media type.
     * @param outside - a folder outside the project to keep it in instead.
     * @returns the asset.
     */
    add(file: string | { name: string; bytes: Buffer }, mime: string, outside?: string): AssetId {
      const name = typeof file === "string" ? basename(file) : file.name;
      const dir = outside ?? join(folder, "assets");
      mkdirSync(dir, { recursive: true });
      const path = join(dir, name);
      if (typeof file === "string") copyFileSync(file, path);
      else writeFileSync(path, file.bytes);
      const asset = assets.importAsset(project, readFileSync(path), { mime, name });
      paths.set(asset, path);
      return asset;
    },
    /** Call the operation as the agent's tool does. */
    run(
      asset: AssetId,
      params: Record<string, unknown> = {},
      signal?: AbortSignal,
    ): Promise<RunResult> {
      return csProject.run({
        ...agentOrigin(),
        project,
        operation: MEDIA_OPERATIONS.transcribe,
        params,
        inputs: [{ role: MEDIA_SOURCE_ROLE, ref: { asset } }],
        ...(signal === undefined ? {} : { signal }),
      });
    },
  };
}

/** The handle `mount` returns. */
type Mounted = Awaited<ReturnType<typeof mount>>;

/** What a successful call reports. */
interface Report {
  asset: string;
  span_sec: [number, number];
  language: string | null;
  duration_sec?: number;
  segments: number;
  transcript: string;
  note?: string;
  truncated?: boolean;
  omitted_chars?: number;
}

/**
 * @param result - a call's result.
 * @returns its report, which holds no key.
 */
function reportOf(result: RunResult): Report {
  const report = defined(result.report, "the report");
  expect(JSON.stringify(report)).not.toContain(KEY);
  return standIn<Report>(report);
}

/**
 * @param call - a call that fails.
 * @returns its error, whose message holds no key.
 */
async function failure(call: Promise<unknown>): Promise<Error> {
  let caught: unknown = null;
  try {
    await call;
  } catch (error) {
    caught = error;
  }
  const error = asError(defined(caught, "a failure"), Error);
  expect(error.message).not.toContain(KEY);
  expect(error.message).not.toMatch(/Bearer (?!\[redacted\])/);
  return error;
}

/**
 * @param stack - the mounted stack.
 * @returns the file of the only request the server received.
 */
function uploaded(stack: Mounted): ReceivedFile {
  expect(stack.server.requests).toHaveLength(1);
  return defined(stack.server.requests[0]?.file, "the uploaded file");
}

describe.skipIf(!hasFfmpeg)("media.transcribe with ffmpeg and a fake server", () => {
  it("posts the span as mono 16 kHz WAV with the fields and the key, and formats the shifted segments", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({
      body: {
        language: "korean",
        duration: 1,
        text: "hello world",
        segments: [
          { start: 0, end: 0.6, text: "  hello \n" },
          { start: 0.6, end: 1, text: "world" },
          { start: 1, end: 1, text: "   " },
          { start: "bad", end: 2, text: "skipped" },
        ],
      },
    });
    const result = await stack.run(tone, {
      language: "ko",
      prompt: "names: Mina",
      start: 0.5,
      end: 1.5,
    });
    const report = reportOf(result);
    expect(report.transcript).toBe("[0:00.5–0:01.1] hello\n[0:01.1–0:01.5] world");
    expect(report.span_sec).toEqual([0.5, 1.5]);
    expect(report.language).toBe("korean");
    expect(report.duration_sec).toBeCloseTo(2, 1);
    expect(report.segments).toBe(3);
    expect(report.truncated).toBeUndefined();

    const request = defined(stack.server.requests[0], "the request");
    expect(request.method).toBe("POST");
    expect(request.path).toBe("/v1/audio/transcriptions");
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(request.fields).toEqual({
      model: "test-model",
      response_format: "verbose_json",
      language: "ko",
      prompt: "names: Mina",
    });
    const file = uploaded(stack);
    expect(file.name).toBe("audio.wav");
    expect(file.type).toBe("audio/wav");
    const wav = wavHeader(file);
    expect(wav).toMatchObject({
      riff: "RIFF",
      wave: "WAVE",
      format: 1,
      channels: 1,
      sampleRate: 16000,
      bits: 16,
    });
    // `-ss`/`-t` cut the 2 s file to the 1 s span.
    expect(wav.seconds).toBeGreaterThan(0.9);
    expect(wav.seconds).toBeLessThan(1.1);
  });

  it("sends the whole file without a key header when no key is configured, and reads a text-only answer", async () => {
    const stack = await mount();
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: { text: "  just   the text  " } });
    const report = reportOf(await stack.run(tone));
    expect(report.transcript).toBe("just the text");
    expect(report.segments).toBe(0);
    expect(report.language).toBeNull();
    expect(report.span_sec[0]).toBe(0);
    expect(report.span_sec[1]).toBeCloseTo(2, 1);
    const request = defined(stack.server.requests[0], "the request");
    expect(request.headers.authorization).toBeUndefined();
    expect(request.fields).toEqual({ model: "test-model", response_format: "verbose_json" });
    expect(wavHeader(uploaded(stack)).seconds).toBeCloseTo(2, 1);
  });

  it("joins the base address without doubling the slash", async () => {
    // The second stack is configured with the first stack's server address and two trailing slashes.
    const first = await mount();
    const stack = await mount({ baseURL: `${first.server.baseURL}//` });
    await stack.run(stack.add(files.tone, "audio/wav"));
    expect(first.server.requests.map((request) => request.path)).toEqual([
      "/v1/audio/transcriptions",
    ]);
  });

  it("takes the audio of a video, and refuses a video without audio before sending anything", async () => {
    const stack = await mount();
    const clip = stack.add(files.clip, "video/mp4");
    stack.server.answer = () => ({ body: { segments: [{ start: 0.2, end: 1.8, text: "tone" }] } });
    const report = reportOf(await stack.run(clip, { language: "en" }));
    expect(report.transcript).toBe("[0:00.2–0:01.8] tone");
    expect(report.language).toBe("en");
    const wav = wavHeader(uploaded(stack));
    expect([wav.channels, wav.sampleRate, wav.bits]).toEqual([1, 16000, 16]);

    const mute = stack.add(files.mute, "video/mp4");
    const error = asError(await failure(stack.run(mute)), OperationFailure);
    expect(error.code).toBe("no_audio");
    expect(error.message).toContain("has no audio track");
    expect(stack.server.requests).toHaveLength(1);
  });

  it("copies the bytes into the scratch directory when the store keeps no local file", async () => {
    const stack = await mount({ noLocalFiles: true });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: { text: "from bytes" } });
    expect(reportOf(await stack.run(tone)).transcript).toBe("from bytes");
    expect(wavHeader(uploaded(stack)).seconds).toBeCloseTo(2, 1);
  });

  it("answers an empty transcript as no speech, not as a failure", async () => {
    const stack = await mount();
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: { text: "", segments: [] } });
    const report = reportOf(await stack.run(tone));
    expect(report.transcript).toBe("");
    expect(report.segments).toBe(0);
    expect(report.note).toBe("No speech was recognised in this span.");
  });

  it("cuts a long transcript at the limit with a mark that says what was left out", async () => {
    const stack = await mount();
    const tone = stack.add(files.tone, "audio/wav");
    const segments = Array.from({ length: 2000 }, (_, index) => ({
      start: index / 1000,
      end: (index + 1) / 1000,
      text: `segment ${String(index)} with some words in it`,
    }));
    stack.server.answer = () => ({ body: { segments } });
    const report = reportOf(await stack.run(tone));
    expect(report.transcript.length).toBeLessThanOrEqual(MEDIA_LIMITS.transcriptChars);
    expect(report.transcript).toMatch(
      /\[transcript cut: \d+ more characters left out; transcribe a shorter span/,
    );
    expect(report.transcript.startsWith("[0:00.0–0:00.0] segment 0 with some words in it\n")).toBe(
      true,
    );
    expect(report.truncated).toBe(true);
    expect(report.omitted_chars).toBeGreaterThan(0);
    expect(report.segments).toBe(2000);
  });

  it("refuses a span over the limit before sending anything, and shifts a later span of a long file", async () => {
    const stack = await mount();
    const long = stack.add(files.long, "audio/flac");
    const whole = await failure(stack.run(long));
    expect(asError(whole, ProjectError).code).toBe("invalid_params");
    expect(whole.message).toContain("at most 900 s");
    expect(whole.message).toContain("The file is 950 s long");
    expect(whole.message).toContain("`start` and `end`");
    const asked = await failure(stack.run(long, { start: 10, end: 911 }));
    expect(asked.message).toContain("this span is 901 s");
    expect(stack.server.requests).toHaveLength(0);
    expect(stack.fetches).toHaveLength(0);

    stack.server.answer = () => ({ body: { segments: [{ start: 1, end: 2.5, text: "late" }] } });
    const report = reportOf(await stack.run(long, { start: 900 }));
    expect(report.transcript).toBe("[15:01.0–15:02.5] late");
    expect(report.span_sec).toEqual([900, 950]);
    expect(report.duration_sec).toBe(950);
    expect(wavHeader(uploaded(stack)).seconds).toBeCloseTo(50, 0);
  }, 20_000);

  it("refuses a start after the end of the file", async () => {
    const stack = await mount();
    const tone = stack.add(files.tone, "audio/wav");
    const error = await failure(stack.run(tone, { start: 5 }));
    expect(error.message).toContain("at or after the end of the file");
    expect(stack.server.requests).toHaveLength(0);
  });

  it("states only the status and the hint for a 401 or 403, never the body", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    for (const status of [401, 403]) {
      stack.server.answer = () => ({
        status,
        body: { error: { message: `Incorrect API key provided: ${KEY.slice(0, 9)}…` } },
      });
      const error = asError(await failure(stack.run(tone)), OperationFailure);
      expect(error.code).toBe("transcription_failed");
      expect(error.message).toBe(
        `The transcription server at ${new URL(stack.server.baseURL).host} answered ${String(status)}. ` +
          "Check the API key that `apiKeyEnv` in the cs-media settings names.",
      );
    }
  });

  it("does not follow a redirect, so the key never reaches another address", async () => {
    const elsewhere = await startTranscribeServer();
    onTestFinished(() => elsewhere.close());
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    for (const status of [302, 307, 308]) {
      stack.server.answer = () => ({
        status,
        headers: { location: `${elsewhere.baseURL}/audio/transcriptions` },
        body: "moved",
      });
      const error = asError(await failure(stack.run(tone)), OperationFailure);
      expect(error.code).toBe("transcription_failed");
      expect(error.message).toContain("answered with a redirect, which is not followed");
    }
    expect(elsewhere.requests).toHaveLength(0);
  });

  it("reads at most 2 MiB of an answer", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: { text: "a".repeat(3 * 1024 * 1024) } });
    const error = asError(await failure(stack.run(tone)), OperationFailure);
    expect(error.code).toBe("transcription_bad_answer");
    expect(error.message).toContain("more than 2 MiB");
    // An error body is read only as far as the quote needs.
    stack.server.answer = () => ({ status: 500, body: "x".repeat(3 * 1024 * 1024) });
    const big = await failure(stack.run(tone));
    expect(big.message).toContain("answered 500");
  });

  it("keeps the key out in the forms a server may echo it in", async () => {
    const odd = "sk/test+key=abc/0123456789";
    const stack = await mount({ key: odd });
    const tone = stack.add(files.tone, "audio/wav");
    const forms = [
      JSON.stringify(odd).slice(1, -1).replaceAll("/", "\\/"),
      encodeURIComponent(odd),
      encodeURIComponent(odd).toLowerCase(),
    ];
    stack.server.answer = () => ({ status: 500, body: `echo ${forms.join(" ")}` });
    const error = await failure(stack.run(tone));
    expect(error.message).toBe(
      `The transcription server at ${new URL(stack.server.baseURL).host} answered 500: echo [redacted] [redacted] [redacted].`,
    );
  });

  it("keeps a key cut over segments, or with spaces in it, out of the transcript", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({
      body: {
        segments: [
          { start: 0, end: 1, text: `the key is ${KEY.slice(0, 12)}` },
          { start: 1, end: 2, text: `${KEY.slice(12, 20)} ${KEY.slice(20)} and more` },
        ],
      },
    });
    const report = reportOf(await stack.run(tone));
    expect(report.transcript).toBe(
      "[0:00.0–0:01.0] the key is [redacted]\n[0:01.0–0:02.0] [redacted] and more",
    );
    expect(report.transcript).not.toContain(KEY.slice(12, 20));
    stack.server.answer = () => ({ body: { text: `say ${KEY.slice(0, 5)} ${KEY.slice(5)} now` } });
    expect(reportOf(await stack.run(tone)).transcript).toBe("say [redacted] now");
  });

  it("quotes at most 200 characters of an error body", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ status: 500, body: `${"x".repeat(5000)} ${KEY}` });
    const error = await failure(stack.run(tone));
    expect(error.message).toContain("answered 500");
    expect(error.message.match(/x+/)?.[0]).toHaveLength(200);
    expect(error.message.length).toBeLessThan(400);
  });

  it("says when the answer is not JSON or holds no transcript", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: `<html>${KEY}</html>` });
    const html = asError(await failure(stack.run(tone)), OperationFailure);
    expect(html.code).toBe("transcription_bad_answer");
    expect(html.message).toContain("not JSON");
    stack.server.answer = () => ({ body: { result: "nothing" } });
    const empty = await failure(stack.run(tone));
    expect(empty.message).toContain("neither `segments` nor `text`");
  });

  it("keeps a key the server echoes out of the transcript", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => ({ body: { text: `the key is ${KEY}` } });
    expect(reportOf(await stack.run(tone)).transcript).toBe("the key is [redacted]");
  });

  it("says a closed server could not be reached, without the key", async () => {
    const closed = await startTranscribeServer();
    const baseURL = closed.baseURL;
    await closed.close();
    const stack = await mount({ key: KEY, baseURL: `${baseURL}?token=${KEY}` });
    const tone = stack.add(files.tone, "audio/wav");
    const error = asError(await failure(stack.run(tone)), OperationFailure);
    expect(error.code).toBe("transcription_unreachable");
    expect(error.message).toContain(
      `The transcription server at ${new URL(baseURL).host} could not be reached`,
    );
  });

  it("ends promptly when the caller stops a call the server never answers, and clears its timer", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => "hang";
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    onTestFinished(() => {
      setTimer.mockRestore();
      clearTimer.mockRestore();
    });
    const stop = new AbortController();
    const call = stack.run(tone, {}, stop.signal);
    await stack.server.received();
    const stoppedAt = Date.now();
    stop.abort();
    const error = asError(await failure(call), OperationFailure);
    expect(Date.now() - stoppedAt).toBeLessThan(1000);
    expect(error.code).toBe("transcription_stopped");
    const index = setTimer.mock.calls.findIndex((args) => args[1] === MEDIA_LIMITS.transcribeMs);
    expect(index).toBeGreaterThanOrEqual(0);
    const timer: unknown = setTimer.mock.results[index]?.value;
    expect(clearTimer.mock.calls.some((args) => args[0] === timer)).toBe(true);
  });

  it("gives up when the server does not answer within the budget", async () => {
    const stack = await mount({ key: KEY });
    const tone = stack.add(files.tone, "audio/wav");
    stack.server.answer = () => "hang";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const call = stack.run(tone);
    await stack.server.received();
    vi.advanceTimersByTime(MEDIA_LIMITS.transcribeMs);
    const error = asError(await failure(call), OperationFailure);
    expect(error.code).toBe("transcription_timeout");
    expect(error.message).toContain("longer than 600 s");
  });

  it("refuses an image asset and bad params before sending anything", async () => {
    const stack = await mount();
    const tone = stack.add(files.tone, "audio/wav");
    const image = stack.add(
      { name: "still.png", bytes: Buffer.from("not really a png") },
      "image/png",
    );
    const refused = asError(await failure(stack.run(image)), ProjectError);
    expect(refused.code).toBe("invalid_inputs");
    expect(refused.message).toContain("not audio or video");
    expect(refused.message).toContain("cs_media_view");
    for (const [params, sentence] of [
      [{ language: "en_US" }, "short language code"],
      [{ language: "abcdefghijklm" }, "short language code"],
      [{ prompt: "p".repeat(MEDIA_LIMITS.promptChars + 1) }, "`prompt` is at most 500"],
      [{ start: -1 }, "`start` is a number of seconds"],
      [{ start: 1, end: 1 }, "`end` must be after `start`"],
      [{ start: 0, end: 901 }, "at most 900 s"],
    ] as const) {
      const error = await failure(stack.run(tone, params));
      expect(error.message).toContain(sentence);
    }
    expect(stack.server.requests).toHaveLength(0);
  });
});

describe("media.transcribe without ffmpeg or a key", () => {
  it("refuses an asset outside the project's folder before anything else", async () => {
    const stack = await mount({ noFfmpeg: true });
    const outside = mkdtempSync(join(tmpdir(), "cs-media-outside-"));
    onTestFinished(() => {
      rmSync(outside, { recursive: true, force: true });
    });
    const foreign = stack.add({ name: "other.wav", bytes: silentWav(1) }, "audio/wav", outside);
    const error = asError(await failure(stack.run(foreign)), ProjectError);
    expect(error.code).toBe("invalid_inputs");
    expect(error.message).toContain("not in this project");
    expect(stack.server.requests).toHaveLength(0);
  });

  it("declares a short read-only tool that says where the audio goes", () => {
    const spec = transcribeOperation(
      standIn<TranscribeDeps>({ transcription: { baseURL: "http://x/v1", model: "m" } }),
    );
    expect(spec).toMatchObject({ name: "media.transcribe", component: "media", readOnly: true });
    expect(spec.isConcurrencySafe?.({})).toBe(true);
    expect(spec.description.length).toBeLessThanOrEqual(600);
    expect(spec.description).toContain("leaves this machine");
    expect(spec.description).toContain("900 s");
    expect(spec.description).toContain("Writes nothing to the project");
  });

  it("refuses when ffmpeg is not there", async () => {
    const stack = await mount({ noFfmpeg: true });
    const wav = stack.add({ name: "silence.wav", bytes: silentWav(1) }, "audio/wav");
    const error = asError(await failure(stack.run(wav)), OperationFailure);
    expect(error.code).toBe("ffmpeg_missing");
    expect(error.message).toBe(
      "ffmpeg is not installed on this machine, so audio cannot be prepared for transcription.",
    );
    expect(stack.server.requests).toHaveLength(0);
  });

  it("names the missing reference and sends nothing", async () => {
    const stack = await mount({
      apiKey: () => resolveApiKey(undefined, "CS_TEST_MISSING_KEY", { get: () => undefined }),
    });
    const wav = stack.add({ name: "silence.wav", bytes: silentWav(1) }, "audio/wav");
    const error = asError(await failure(stack.run(wav)), OperationFailure);
    expect(error.code).toBe(hasFfmpeg ? "transcription_key_missing" : "ffmpeg_missing");
    if (hasFfmpeg) expect(error.message).toContain("CS_TEST_MISSING_KEY");
    expect(stack.fetches).toHaveLength(0);
  });

  it("never passes on the message of another error of the key's resolver", async () => {
    const stack = await mount({ apiKey: () => Promise.reject(new Error(`store broke: ${KEY}`)) });
    const wav = stack.add({ name: "silence.wav", bytes: silentWav(1) }, "audio/wav");
    const error = await failure(stack.run(wav));
    if (hasFfmpeg) expect(error.message).toContain("could not be read from DSH's credential store");
  });
});

/**
 * @param values - reference → stored value.
 * @returns a credential service stand-in and the references it was asked for.
 */
function credentials(values: Record<string, string>): {
  service: KeyCredentials;
  asked: string[];
} {
  const asked: string[] = [];
  const service: KeyCredentials = {
    resolve: (ref) => {
      asked.push(ref);
      const value = values[ref];
      return Promise.resolve(value === undefined ? undefined : { value, source: "file" });
    },
  };
  return { service, asked };
}

/**
 * @param call - a resolution that fails.
 * @param values - texts the message must not hold.
 * @returns its message, which holds none of the values and not the test key.
 */
async function refusal(call: Promise<unknown>, ...values: string[]): Promise<string> {
  const error = asError(await failure(call), TranscriptionKeyError);
  for (const value of values) expect(error.message).not.toContain(value);
  return error.message;
}

describe("resolveApiKey", () => {
  it("answers undefined without a reference and asks nothing", async () => {
    const { service, asked } = credentials({});
    expect(await resolveApiKey(service, undefined)).toBeUndefined();
    expect(await resolveApiKey(service, "")).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("resolves through the credential service and trims the value", async () => {
    const { service, asked } = credentials({ TRANSCRIBE_KEY: `  ${KEY}\n` });
    expect(await resolveApiKey(service, "TRANSCRIBE_KEY")).toBe(KEY);
    expect(asked).toEqual(["TRANSCRIBE_KEY"]);
  });

  it("reads the launch environment, else the process environment, only without the service", async () => {
    expect(
      await resolveApiKey(undefined, "TRANSCRIBE_KEY", {
        get: (name) => (name === "TRANSCRIBE_KEY" ? { value: KEY } : undefined),
      }),
    ).toBe(KEY);
    vi.stubEnv("CS_TEST_TRANSCRIBE_KEY", KEY);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(await resolveApiKey(undefined, "CS_TEST_TRANSCRIBE_KEY")).toBe(KEY);
    // With the service, the service answers alone: it owns the environment fallbacks.
    const { service } = credentials({});
    const message = await refusal(resolveApiKey(service, "CS_TEST_TRANSCRIBE_KEY"), KEY);
    expect(message).toContain("No API key is stored for CS_TEST_TRANSCRIBE_KEY");
  });

  it("names the missing reference and where to set it", async () => {
    const message = await refusal(
      resolveApiKey(undefined, "NOT_SET_ANYWHERE", { get: () => undefined }),
    );
    expect(message).toContain("NOT_SET_ANYWHERE");
    expect(message).toContain("credential store");
    expect(message).toContain("`apiKeyEnv`");
  });

  it("refuses a blank value and one an HTTP header cannot carry, without the value", async () => {
    const { service } = credentials({ BLANK: "   ", BROKEN: "abc defé" });
    expect(await refusal(resolveApiKey(service, "BLANK"))).toContain("is blank");
    expect(await refusal(resolveApiKey(service, "BROKEN"), "abc def")).toContain("cannot carry");
  });

  it("refuses a setting that is not a reference name without repeating it", async () => {
    const message = await refusal(resolveApiKey(undefined, KEY), KEY);
    expect(message).toContain("not a credential reference name");
  });
});

describe("redact", () => {
  it("removes the key, bearer credentials, user-info and query strings", () => {
    expect(
      redact(`k=${KEY} Bearer abc https://user:pw@host.example/v1/x?token=${KEY}#frag end`, KEY),
    ).toBe("k=[redacted] Bearer [redacted] https://host.example/v1/x end");
  });

  it("removes the JSON-escaped and percent-encoded forms of the key", () => {
    const odd = 'sk/a+b="c"\\d';
    const json = JSON.stringify(odd).slice(1, -1);
    expect(
      redact(
        [
          json,
          json.replaceAll("/", "\\/"),
          encodeURIComponent(odd),
          encodeURIComponent(odd).toLowerCase(),
        ].join(" | "),
        odd,
      ),
    ).toBe("[redacted] | [redacted] | [redacted] | [redacted]");
  });
});

describe("redactAcross", () => {
  it("finds a key cut over texts or with spaces in it, and leaves other texts alone", () => {
    expect(redactAcross(["a sk-12", "34 b", "c"], "sk-1234")).toEqual([
      "a [redacted]",
      "[redacted] b",
      "c",
    ]);
    expect(redactAcross(["x sk - 12 34 y"], "sk-1234")).toEqual(["x [redacted] y"]);
    expect(redactAcross(["sk-1234sk-1234"], "sk-1234")).toEqual(["[redacted]"]);
    expect(redactAcross(["nothing"], "sk-1234")).toEqual(["nothing"]);
    expect(redactAcross(["kept"], undefined)).toEqual(["kept"]);
  });
});

describe("readCapped", () => {
  it("stops at the limit and says the body was longer", async () => {
    const chunks = ["abc", "defg", "hij"];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next === undefined) controller.close();
        else controller.enqueue(new TextEncoder().encode(next));
      },
    });
    expect(await readCapped(new Response(body), 5)).toEqual({ text: "abcde", over: true });
    expect(await readCapped(new Response("short"), 5)).toEqual({ text: "short", over: false });
    expect(await readCapped(new Response(null), 5)).toEqual({ text: "", over: false });
  });
});
