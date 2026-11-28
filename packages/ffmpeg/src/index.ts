/**
 * The ffmpeg runner as the `csFfmpeg` Cordis service: it runs ffmpeg and ffprobe over files on disk and reads what
 * ffprobe reports. Feature components call it from their operations. The runner never stores anything: a command reads
 * input files by path and writes its declared outputs into a directory the caller gives, usually the operation's
 * scratch directory, and the operation imports the outputs into the asset pool. `lastFrame` takes video bytes instead
 * and works in a temporary directory that it removes.
 *
 * Every input is untrusted: an uploaded file's bytes decide which demuxer ffmpeg picks, and a playlist or manifest
 * (DASH, HLS, ffconcat) makes ffmpeg open the other files it names, even with `-protocol_whitelist file`. So the
 * service itself restricts every input of every ffmpeg and ffprobe command ({@link CsFfmpeg.run}):
 *
 * - an input is an absolute path of an existing regular file, given in `inputs` and named in `argv` only as a whole
 *   `{{in:<n>}}` argument (after `-i` for ffmpeg); no filter may open files itself (`movie`, `amovie`);
 * - ffmpeg reads the input through a link without an extension inside the command's directory, so the demuxer is
 *   chosen by content and never by a name (no `image2` sequence pattern, no extension-triggered playlist);
 * - `-protocol_whitelist file -format_whitelist <formatWhitelist> -max_pixels <maxPixels>` bind to every input: for
 *   ffmpeg immediately before each `-i` (input options bind to the next `-i`, and the last one given wins), for
 *   ffprobe at the end of the arguments (ffprobe has one input and the last option given wins). A demuxer whose name
 *   is not on the list fails the command, so a manifest is refused before it opens anything.
 *
 * At most `concurrency` processes run at once across `run`, `probe`, `lastFrame` and `available`; further calls wait in
 * first-in-first-out order. Commands run through `ctx.subprocess` when that service is mounted (dsh's managed process
 * range), else through Node's `child_process`, so the service also works in a bare Cordis root such as a test. A
 * request's `signal` stops a waiting call before it starts and terminates a running one.
 *
 * Ported from DreamVerse `@dv/ffmpeg`; see THIRD_PARTY_NOTICES.md.
 *
 * @module @cs/ffmpeg
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { Service, type Context } from "@deepseek-ai/cordis";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";
import z from "@deepseek-ai/schemastery";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The ffmpeg runner: ffmpeg and ffprobe over files on disk. */
    csFfmpeg: CsFfmpeg;
  }
}

/**
 * The demuxers an input may use by default: the containers, audio files and still images the studio handles, each
 * checked on ffmpeg 8.0.1 against a sample file without an extension. `mov` covers mp4, m4a and 3gp (ffmpeg matches
 * any one name of a demuxer's comma-separated names, `mov,mp4,m4a,3gp,3g2,mj2`), `matroska` covers webm, `asf` covers
 * wmv and wma, `ogg` covers Opus and Vorbis. Left out on purpose: everything that opens other resources or reads a
 * script (`dash`, `hls`, `concat`, `image2` and its sequence patterns, `lavfi`, `sbg`, `ffmetadata`,
 * `webm_dash_manifest`, `avisynth`, `vapoursynth`) and anything else nobody uploads here.
 */
export const DEFAULT_FORMAT_WHITELIST = [
  "mov",
  "matroska",
  "avi",
  "mpegts",
  "mpeg",
  "flv",
  "asf",
  "ogg",
  "wav",
  "w64",
  "mp3",
  "flac",
  "aac",
  "aiff",
  "caf",
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
  "gif",
  "apng",
  "bmp_pipe",
  "tiff_pipe",
].join(",");

/** The most pixels a decoded picture may have by default: 8192 × 8192, room for large generation outputs. */
export const DEFAULT_MAX_PIXELS = 8192 * 8192;

/** `csFfmpeg` plugin configuration. */
export interface Config {
  /** The ffmpeg binary; a bare name is resolved on `PATH`. */
  ffmpegPath: string;
  /** The ffprobe binary; a bare name is resolved on `PATH`. */
  ffprobePath: string;
  /** Bytes of stdout and stderr kept per command; longer output is truncated to its tail. */
  outputLimitBytes: number;
  /** How many ffmpeg or ffprobe processes may run at once; further calls wait their turn. */
  concurrency: number;
  /**
   * The demuxers an input may use, comma-separated ({@link DEFAULT_FORMAT_WHITELIST} by default); an input whose
   * content picks any other demuxer fails the command. Names are those of `ffmpeg -demuxers`; one name of a demuxer
   * with several (`mov,mp4,…`) admits it. Add a format only if its demuxer reads nothing but the file itself: a
   * playlist or manifest (`dash`, `hls`, `concat`) lets an uploaded file read any media file on this machine.
   */
  formatWhitelist: string;
  /** The most pixels a decoder may produce per picture (`-max_pixels`); a larger picture fails to decode. */
  maxPixels: number;
}

/** Runtime schema of {@link Config}. */
export const Config: z<Partial<Config>, Config> = z.object({
  ffmpegPath: z.string().default("ffmpeg"),
  ffprobePath: z.string().default("ffprobe"),
  outputLimitBytes: z.number().default(1_048_576),
  concurrency: z.natural().min(1).default(2),
  formatWhitelist: z
    .string()
    .pattern(/^[a-z0-9_]+(,[a-z0-9_]+)*$/)
    .default(DEFAULT_FORMAT_WHITELIST),
  maxPixels: z.natural().min(1).default(DEFAULT_MAX_PIXELS),
});

/** One command over files. */
export interface FfmpegRequest {
  /**
   * The program and its arguments. `argv[0]` of `ffmpeg` or `ffprobe` maps to the configured binaries. `{{in:<n>}}`
   * expands to the n-th input and `{{out:<name>}}` to the path of a declared output inside `dir`. An input
   * placeholder is a whole argument: after `-i` for ffmpeg, the positional input for ffprobe.
   */
  argv: readonly string[];
  /** Absolute paths of the input files: existing regular files. */
  inputs: readonly string[];
  /** The file names the command must write into `dir`. */
  outputs: readonly string[];
  /** An existing directory: the command's working directory, where it writes its outputs and `files`. */
  dir: string;
  /**
   * Text files to write into `dir` before the command runs, for programs that read a list file; `{{in:<n>}}` and
   * `{{out:<name>}}` expand inside the content too (an input to the link it is read through, which exists only while
   * the command runs). ffmpeg's own list and playlist demuxers are not on the default format list.
   */
  files?: readonly { name: string; content: string }[];
  /** Milliseconds before the command is terminated; defaults to ten minutes. */
  timeoutMs?: number;
  /** Stops the command: a waiting call never starts, a running process is terminated. */
  signal?: AbortSignal;
}

/** What a command left behind. */
export interface FfmpegResult {
  /** The absolute paths of the declared outputs, in declaration order. */
  outputs: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Whether stderr was longer than `outputLimitBytes`, so that `stderr` holds only its tail. */
  stderrTruncated?: boolean;
}

/** What ffprobe reports about a file. */
export interface ProbeResult {
  durationSec: number | null;
  /** The first video stream's own duration; it can be shorter than `durationSec` when the audio track runs longer. */
  videoDurationSec: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  /** The first video stream's codec name, or null for audio-only files. */
  codec: string | null;
}

/** What {@link CsFfmpeg.probe} takes besides the path. */
export interface ProbeOptions {
  /** Milliseconds before ffprobe is terminated; defaults to ten minutes. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Why a command failed: `refused` (the service refused the request before running anything), `not_allowed` (ffmpeg
 * refused an input's format or protocol), `timeout`, `stopped` (the request's signal), or `failed` (anything else).
 */
export type FfmpegFailure = "refused" | "not_allowed" | "timeout" | "stopped" | "failed";

/** A command exited non-zero, referenced an unknown placeholder, or did not write a declared output. */
export class FfmpegError extends Error {
  /** The command's whole captured stderr; empty when the command did not run. */
  readonly stderr: string;
  /** Why it failed. */
  readonly reason: FfmpegFailure;

  /**
   * @param message - what went wrong, with the last lines of stderr for a failed command.
   * @param stderr - the command's whole captured stderr; empty when the command did not run.
   * @param reason - why it failed.
   */
  constructor(message: string, stderr: string, reason: FfmpegFailure = "failed") {
    super(message);
    this.name = "FfmpegError";
    this.stderr = stderr;
    this.reason = reason;
  }
}

const DEFAULT_TIMEOUT_MS = 600_000;
/** How long a `false` answer of `available()` is kept before ffmpeg is checked again. */
const UNAVAILABLE_RETRY_MS = 60_000;
/** How long a terminated process may take to exit before it is killed. */
const KILL_GRACE_MS = 2_000;
const PLACEHOLDER = /\{\{(in|out):([^}]+)\}\}/g;
const INPUT_PLACEHOLDER = /^\{\{in:(\d+)\}\}$/;
/** The ffmpeg options whose value is a filter graph. */
const FILTER_OPTION = /^-(vf|af|lavfi|filter(_complex)?)(:\S*)?$/;
/** ffmpeg's message when an input's format or protocol is not on a whitelist. */
const NOT_ON_WHITELIST = /not on (the )?whitelist/i;

/** The captured outcome of one process. */
interface Outcome {
  stdout: string;
  stderr: string;
  exitCode: number;
  stderrTruncated: boolean;
  timedOut: boolean;
  stopped: boolean;
}

/** The last `limit` bytes of a stream, and whether anything before them was dropped. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  private readonly limit: number;
  truncated = false;

  /** @param limit - the bytes to keep. */
  constructor(limit: number) {
    this.limit = limit;
  }

  /** @param chunk - the next bytes. */
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > this.limit * 2) this.trim();
  }

  /** @returns the kept bytes as text. */
  text(): string {
    this.trim();
    return Buffer.concat(this.chunks).toString("utf8");
  }

  private trim(): void {
    if (this.size <= this.limit) return;
    const all = Buffer.concat(this.chunks);
    const kept = all.subarray(all.length - this.limit);
    this.truncated = true;
    this.chunks = [kept];
    this.size = kept.length;
  }
}

/**
 * @param text - a stream's text.
 * @param lines - how many trailing lines to keep.
 * @returns the last lines of the text, for error messages.
 */
function tail(text: string, lines = 6): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

/**
 * @param value - any value.
 * @returns whether it is a non-null object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * @param value - a JSON value that should be a number.
 * @returns the number, or undefined when it is anything else.
 */
function numberOf(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * @param value - a JSON value that should be a string.
 * @returns the string, or undefined when it is anything else.
 */
function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * @param value - a duration as ffprobe prints it, a decimal string.
 * @returns the seconds, or null when it is absent or not a finite number.
 */
function secondsOf(value: unknown): number | null {
  const text = stringOf(value);
  if (text === undefined) return null;
  const seconds = Number(text);
  return Number.isFinite(seconds) ? seconds : null;
}

/**
 * @param name - `argv[0]` of a command.
 * @returns which of the two programs it names, also as a path; null for any other program.
 */
function toolOf(name: string): "ffmpeg" | "ffprobe" | null {
  const match = /^(ffmpeg|ffprobe)(\.exe)?$/i.exec(basename(name));
  const tool = match?.[1]?.toLowerCase();
  return tool === "ffmpeg" || tool === "ffprobe" ? tool : null;
}

/**
 * @param message - why the request is refused.
 * @throws FfmpegError `refused` always.
 */
function refuse(message: string): never {
  throw new FfmpegError(message, "", "refused");
}

/**
 * Refuse a request whose inputs could reach anything but the given files.
 * @param request - the request.
 * @param tool - the program it runs, when it is ffmpeg or ffprobe.
 * @throws FfmpegError `refused`.
 */
function checkRequest(request: FfmpegRequest, tool: "ffmpeg" | "ffprobe" | null): void {
  request.inputs.forEach((path, index) => {
    let regular = false;
    try {
      regular = isAbsolute(path) && statSync(path).isFile();
    } catch {
      regular = false;
    }
    if (!regular) refuse(`Input ${String(index)} is not an absolute path of an existing file.`);
  });
  request.argv.slice(1).forEach((argument, index, rest) => {
    if (argument.includes("{{in:") && !INPUT_PLACEHOLDER.test(argument)) {
      refuse(
        "An input placeholder must be a whole argument, never part of a filter or another value.",
      );
    }
    if (tool !== "ffmpeg") return;
    if (argument === "-i" && !INPUT_PLACEHOLDER.test(rest[index + 1] ?? "")) {
      refuse("Every -i takes an input placeholder {{in:<n>}}; give the file in `inputs`.");
    }
    // Options that read a file named in the command rather than an input: `-/opt file`, filter scripts, attachments.
    if (/^-\/|^-filter(_complex)?_script\b|^-attach$/.test(argument)) {
      refuse(`${argument} reads a file outside \`inputs\` and is not run.`);
    }
    if (FILTER_OPTION.test(argument) && /\ba?movie\b/i.test(rest[index + 1] ?? "")) {
      refuse("Filters that open files themselves (movie, amovie) are not run.");
    }
  });
}

/** Run ffmpeg and ffprobe over files. */
export default class CsFfmpeg extends Service {
  static Config = Config;

  private readonly config: Config;
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private availability: Promise<boolean> | undefined;
  /** When the cached `false` answer settled, in `Date.now()` milliseconds; null while there is none. */
  private unavailableAt: number | null = null;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csFfmpeg");
    this.config = config;
  }

  /**
   * Whether the ffmpeg binary can be started. The first call runs `ffmpeg -version`; a `true` answer is kept for the
   * life of the service, a `false` one for {@link UNAVAILABLE_RETRY_MS}, so a transient failure heals. Callers use it
   * to skip work when ffmpeg is not installed.
   * @returns true when `ffmpeg -version` ran and exited with zero.
   */
  available(): Promise<boolean> {
    if (this.unavailableAt !== null && Date.now() - this.unavailableAt >= UNAVAILABLE_RETRY_MS) {
      this.availability = undefined;
      this.unavailableAt = null;
    }
    this.availability ??= this.execute(this.config.ffmpegPath, ["-version"], tmpdir(), 10_000).then(
      (outcome) => outcome.exitCode === 0,
      () => false,
    );
    const answer = this.availability;
    void answer.then((available) => {
      if (!available && this.availability === answer) this.unavailableAt ??= Date.now();
      return available;
    });
    return answer;
  }

  /**
   * Run one command in `request.dir` with its placeholders expanded and every input restricted (see the module
   * comment), and check that it wrote every declared output.
   * @param request - the command, its input paths, its declared outputs, and its directory.
   * @returns the output paths and the captured streams.
   * @throws FfmpegError when the request is refused, a placeholder names an unknown input or output, the command
   *   exits non-zero, times out or is stopped, or it leaves a declared output unwritten.
   */
  async run(request: FfmpegRequest): Promise<FfmpegResult> {
    const name = request.argv[0] ?? "";
    const tool = toolOf(name);
    if (request.signal?.aborted === true) {
      throw new FfmpegError(`${name} was stopped before it started.`, "", "stopped");
    }
    checkRequest(request, tool);
    const links = request.inputs.map((path, index) => this.linkInput(request.dir, path, index));
    try {
      const expand = (text: string): string =>
        text.replace(PLACEHOLDER, (_match, kind: string, key: string) => {
          if (kind === "in") {
            const path = links[Number(key)];
            if (path === undefined) {
              throw new FfmpegError(
                `Command references input ${key}, but only ${request.inputs.length} were given.`,
                "",
                "refused",
              );
            }
            return path.use;
          }
          if (!request.outputs.includes(key)) {
            throw new FfmpegError(`Command references undeclared output '${key}'.`, "", "refused");
          }
          return join(request.dir, key);
        });
      const guard = [
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        this.config.formatWhitelist,
        "-max_pixels",
        String(this.config.maxPixels),
      ];
      const args: string[] = [];
      for (const argument of request.argv.slice(1)) {
        // ffmpeg: the input options bind to the next `-i`, and the last one given wins.
        if (tool === "ffmpeg" && argument === "-i") args.push(...guard);
        args.push(expand(argument));
      }
      // ffprobe has one input and the last option given wins, so the guard goes last.
      if (tool === "ffprobe") args.push(...guard);
      for (const file of request.files ?? []) {
        writeFileSync(join(request.dir, file.name), expand(file.content));
      }
      const program = this.resolveProgram(name);
      const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const outcome = await this.execute(program, args, request.dir, timeoutMs, request.signal);
      if (outcome.stopped) {
        throw new FfmpegError(`${name} was stopped.`, outcome.stderr, "stopped");
      }
      if (outcome.timedOut) {
        throw new FfmpegError(
          `${name} took longer than ${String(timeoutMs)} ms and was stopped.`,
          outcome.stderr,
          "timeout",
        );
      }
      if (outcome.exitCode !== 0) {
        if (tool !== null && NOT_ON_WHITELIST.test(outcome.stderr)) {
          throw new FfmpegError(
            `${name} refused an input: it is not a supported media file (its format or protocol is not allowed).`,
            outcome.stderr,
            "not_allowed",
          );
        }
        throw new FfmpegError(
          `${name} exited with ${outcome.exitCode}: ${tail(outcome.stderr)}`,
          outcome.stderr,
        );
      }
      const written = new Set(readdirSync(request.dir));
      const outputs = request.outputs.map((output) => {
        if (!written.has(output)) {
          throw new FfmpegError(
            `${name} did not write declared output '${output}'.`,
            outcome.stderr,
          );
        }
        return join(request.dir, output);
      });
      return {
        outputs,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        exitCode: outcome.exitCode,
        stderrTruncated: outcome.stderrTruncated,
      };
    } finally {
      for (const link of links) if (link.made) rmSync(link.use, { force: true });
    }
  }

  /**
   * Read duration, dimensions, audio presence, and video codec of a file.
   * @param path - the file.
   * @param options - a time limit and a stop signal.
   * @returns the probe result; fields ffprobe cannot determine are null.
   * @throws FfmpegError when ffprobe fails, for example on a file that is not audio, video or an image, or on one
   *   whose format is not on the list (`not_allowed`).
   */
  async probe(path: string, options: ProbeOptions = {}): Promise<ProbeResult> {
    const result = await this.run({
      argv: [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "{{in:0}}",
      ],
      inputs: [path],
      outputs: [],
      dir: tmpdir(),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    let json: unknown;
    try {
      json = JSON.parse(result.stdout);
    } catch {
      throw new FfmpegError(
        `ffprobe printed output that is not JSON: ${tail(result.stdout)}`,
        result.stderr,
      );
    }
    const root = isRecord(json) ? json : {};
    const streams = Array.isArray(root["streams"]) ? root["streams"].filter(isRecord) : [];
    const video = streams.find((stream) => stream["codec_type"] === "video");
    const format = isRecord(root["format"]) ? root["format"] : undefined;
    const duration = secondsOf(format?.["duration"]) ?? secondsOf(video?.["duration"]);
    return {
      durationSec: duration,
      videoDurationSec: secondsOf(video?.["duration"]),
      width: numberOf(video?.["width"]) ?? null,
      height: numberOf(video?.["height"]) ?? null,
      hasAudio: streams.some((stream) => stream["codec_type"] === "audio"),
      codec: stringOf(video?.["codec_name"]) ?? null,
    };
  }

  /**
   * Read the last frame of a video given as bytes. The video goes to a temporary directory that the method removes
   * before it settles, so the caller gives no directory and keeps no file.
   * @param video - the MP4 bytes.
   * @returns the last frame as PNG bytes.
   * @throws FfmpegError when ffmpeg cannot read the video or writes no frame.
   */
  async lastFrame(video: Buffer): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), "cs-ffmpeg-"));
    try {
      const input = join(dir, "video.mp4");
      await writeFile(input, video);
      // -sseof seeks into the final second, and -update keeps overwriting the one output frame until the last.
      const argv = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-sseof",
        "-1",
        "-i",
        "{{in:0}}",
        "-update",
        "1",
        "{{out:last.png}}",
      ];
      const result = await this.run({ argv, inputs: [input], outputs: ["last.png"], dir });
      const [still] = result.outputs;
      if (still === undefined) throw new FfmpegError("ffmpeg wrote no frame.", result.stderr);
      return await readFile(still);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Give an input a name without an extension in the command's directory, so that ffmpeg picks the demuxer by the
   * file's content alone. Where links cannot be made, the input's own path is used; the format list still holds, but
   * an image's extension (`.jpg`) then picks `image2`, which is not on the default list.
   * @param dir - the command's directory.
   * @param path - the input.
   * @param index - its position.
   * @returns the path the command uses and whether it is a link to remove afterwards.
   */
  private linkInput(dir: string, path: string, index: number): { use: string; made: boolean } {
    // No dot anywhere in the name: ffmpeg reads the text after the last dot as the extension.
    const link = join(dir, `cs-input-${String(index)}-${randomBytes(6).toString("hex")}`);
    try {
      symlinkSync(path, link);
      return { use: link, made: true };
    } catch {
      return { use: path, made: false };
    }
  }

  /**
   * @param name - the program named in a command.
   * @returns the configured binary for `ffmpeg` or `ffprobe`; any other program runs as named.
   */
  private resolveProgram(name: string): string {
    if (name === "ffmpeg") return this.config.ffmpegPath;
    if (name === "ffprobe") return this.config.ffprobePath;
    return name;
  }

  /**
   * Take a process slot, waiting in first-in-first-out order while `concurrency` processes run.
   * @param signal - stops the wait.
   * @returns a function that gives the slot back to the next waiting call.
   * @throws FfmpegError `stopped` when the signal aborts while the call waits.
   */
  private async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.running >= this.config.concurrency) {
      // The slot is handed over by `release` without being given up, so `running` stays counted.
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          const at = this.waiting.indexOf(resume);
          if (at !== -1) this.waiting.splice(at, 1);
          reject(new FfmpegError("The command was stopped before it started.", "", "stopped"));
        };
        const resume = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        this.waiting.push(resume);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    } else {
      this.running += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next === undefined) this.running -= 1;
      else next();
    };
  }

  /**
   * Run one process within the concurrency limit: through the harness subprocess service when it is mounted, else
   * through `child_process`.
   */
  private async execute(
    program: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    const release = await this.acquire(signal);
    try {
      if (signal?.aborted === true) {
        return {
          stdout: "",
          stderr: "",
          exitCode: 1,
          stderrTruncated: false,
          timedOut: false,
          stopped: true,
        };
      }
      const subprocess = this.ctx.get("subprocess");
      if (subprocess !== undefined) {
        return await this.executeManaged(subprocess, program, args, cwd, timeoutMs, signal);
      }
      return await this.executeLocal(program, args, cwd, timeoutMs, signal);
    } finally {
      release();
    }
  }

  /** Spawn through `child_process`, keeping the tail of each stream, with a timeout and the stop signal. */
  private executeLocal(
    program: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    return new Promise<Outcome>((resolve) => {
      const stdout = new Tail(this.config.outputLimitBytes);
      const stderr = new Tail(this.config.outputLimitBytes);
      let timedOut = false;
      let stopped = false;
      let settled = false;
      let killer: NodeJS.Timeout | undefined;
      const child = spawn(program, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      const terminate = (): void => {
        child.kill("SIGTERM");
        killer ??= setTimeout(() => {
          child.kill("SIGKILL");
        }, KILL_GRACE_MS);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, timeoutMs);
      const onAbort = (): void => {
        stopped = true;
        terminate();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        stdout.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr.push(chunk);
      });
      const finish = (exitCode: number, note: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killer !== undefined) clearTimeout(killer);
        signal?.removeEventListener("abort", onAbort);
        resolve({
          stdout: stdout.text(),
          stderr: `${stderr.text()}${note === "" ? "" : `\n${note}`}`.trim(),
          exitCode,
          stderrTruncated: stderr.truncated,
          timedOut,
          stopped,
        });
      };
      child.on("error", (error) => {
        finish(1, error.message);
      });
      child.on("close", (code) => {
        finish(code ?? 1, "");
      });
    });
  }

  /** Spawn through `ctx.subprocess` with collected output, a timeout and the stop signal terminating the range. */
  private async executeManaged(
    subprocess: SubprocessRuntime,
    program: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    const limit = { maxBytes: this.config.outputLimitBytes };
    const handle = subprocess.spawn({
      argv: [program, ...args],
      cwd,
      stdio: { stdin: "ignore", stdout: limit, stderr: limit },
      graceMs: 5_000,
      ...(signal === undefined ? {} : { signal }),
    });
    let timedOut = false;
    let stopped = false;
    const timer = setTimeout(() => {
      timedOut = true;
      handle.terminate();
    }, timeoutMs);
    const onAbort = (): void => {
      stopped = true;
      handle.terminate();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const outcome = await handle.done;
      const err = handle.collected.stderr?.readFrom(0);
      return {
        stdout: handle.collected.stdout?.readFrom(0).text ?? "",
        stderr: err?.text ?? "",
        exitCode: outcome.exitCode ?? 1,
        stderrTruncated: err?.lossy ?? false,
        timedOut,
        stopped,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}
