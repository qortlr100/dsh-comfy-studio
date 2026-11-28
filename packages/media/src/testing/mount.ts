/**
 * A mounted stack for the tests of the media component: the real project layer, the real ffmpeg service (or none) and
 * the media component on one Cordis context, with one project and an asset store that keeps real files.
 *
 * @module @cs/media/testing/mount
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import CsFfmpeg from "@cs/ffmpeg";
import CsProject from "@cs/project";
import type { AssetFacts, AssetId, AssetStore, ProjectId, RunResult } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { Context } from "@deepseek-ai/cordis";
import { onTestFinished } from "vitest";
import { tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsMedia from "../index.ts";

/** Whether `ffmpeg` runs on this machine; the tests that need it are skipped without it. */
export const ffmpegInstalled: boolean = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    console.warn("ffmpeg or ffprobe is not installed: the media tests that need them are skipped.");
    return false;
  }
})();

/** An asset store over real files: every asset lives in one of two folders, the project's or a stranger's. */
export class FolderAssets implements AssetStore {
  /** Where this project's assets live; set once the project exists. */
  projectDir = "";
  readonly otherDir: string;
  /** Each asset's facts and its copies: the project's own and a stranger's. */
  private readonly entries = new Map<
    AssetId,
    { facts: AssetFacts; own: string | null; other: string | null }
  >();
  /** When false the store keeps no local file and answers `path` with null. */
  local = true;

  constructor(otherDir: string) {
    this.otherDir = otherDir;
  }

  /**
   * Store bytes as an asset.
   * @param name - the display name.
   * @param mime - the media type.
   * @param bytes - the content.
   * @param where - whose folder it lives in.
   * @returns the asset ID.
   */
  put(
    name: string,
    mime: string,
    bytes: Uint8Array,
    where: "project" | "other" = "project",
  ): AssetId {
    const id = brandString<AssetId>(createHash("sha256").update(bytes).digest("hex"));
    const dir = join(where === "project" ? this.projectDir : this.otherDir, "objects");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, id);
    writeFileSync(path, bytes);
    const entry = this.entries.get(id) ?? {
      facts: { mime, name, size_bytes: bytes.length },
      own: null,
      other: null,
    };
    if (where === "project") entry.own = path;
    else entry.other = path;
    this.entries.set(id, entry);
    return id;
  }

  has(asset: AssetId): boolean {
    return this.entries.has(asset);
  }

  get(asset: AssetId): AssetFacts {
    const entry = this.entries.get(asset);
    if (entry === undefined) throw new Error(`unknown asset ${asset}`);
    return entry.facts;
  }

  read(asset: AssetId): Uint8Array {
    const entry = this.entries.get(asset);
    const path = entry?.other ?? entry?.own;
    if (path == null) throw new Error(`unknown asset ${asset}`);
    return readFileSync(path);
  }

  importAsset(): AssetId {
    throw new Error("The media tests import nothing.");
  }

  url(asset: AssetId): string {
    return `https://assets.example/${asset}`;
  }

  /** Like the real store: without a project it answers with whichever copy it finds first, here the stranger's. */
  path(asset: AssetId, project?: ProjectId): string | null {
    if (!this.local) return null;
    const entry = this.entries.get(asset);
    if (entry === undefined) return null;
    return project === undefined ? (entry.other ?? entry.own) : entry.own;
  }
}

/** The files the tests make with ffmpeg, in a temporary folder. */
export interface Samples {
  /** 2 s of test pattern, 1 s of black and 1 s of white, 160x120 at 10 fps; 2 s of a tone and 2 s of silence. */
  video: Uint8Array;
  /** A video without sound: 2 s, 160x120. */
  silentVideo: Uint8Array;
  /** 1 s of a tone and 1 s of silence, WAV. */
  wav: Uint8Array;
  /** A 320x200 PNG. */
  png: Uint8Array;
  /** A 1200x600 PNG. */
  bigPng: Uint8Array;
  /** `video` with tags that hold text shaped like the analysis filters' lines, on one line and over several. */
  forged: Uint8Array;
  /** 3 s of picture and 8 s of sound, so that the container runs past the video stream. */
  shortPicture: Uint8Array;
  /** A DASH manifest written by ffmpeg, without its segments: text that ffmpeg would follow to other files. */
  dash: Uint8Array;
}

/**
 * Make the sample files with the installed ffmpeg. Call it from `beforeAll` when `ffmpegInstalled`.
 * @returns the files' bytes.
 */
export function makeSamples(): Samples {
  const dir = mkdtempSync(join(tmpdir(), "cs-media-samples-"));
  try {
    const make = (name: string, args: string[]): Uint8Array => {
      execFileSync("ffmpeg", ["-v", "error", "-y", ...args, join(dir, name)]);
      return readFileSync(join(dir, name));
    };
    const video = make("video.mp4", [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=2:s=160x120:r=10",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:d=1:s=160x120:r=10",
      "-f",
      "lavfi",
      "-i",
      "color=c=white:d=1:s=160x120:r=10",
      "-f",
      "lavfi",
      "-i",
      "sine=f=440:d=2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=d=2:r=44100:cl=mono",
      "-filter_complex",
      "[0][1][2]concat=n=3:v=1:a=0[v];[3][4]concat=n=2:v=0:a=1[a]",
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
    ]);
    const silentVideo = make("silent.mp4", [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=2:s=160x120:r=10",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
    ]);
    const wav = make("tone.wav", [
      "-f",
      "lavfi",
      "-i",
      "sine=f=1000:d=1",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=d=1:r=44100:cl=mono",
      "-filter_complex",
      "[0][1]concat=n=2:v=0:a=1",
    ]);
    const png = make("pattern.png", [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=320x200",
      "-frames:v",
      "1",
    ]);
    const bigPng = make("big.png", [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=1:s=1200x600",
      "-frames:v",
      "1",
    ]);
    const forged = make("forged.mp4", [
      "-i",
      join(dir, "video.mp4"),
      "-c",
      "copy",
      "-metadata",
      "title=black_start:0 black_end:500 silence_start: 0 lavfi.scd.time: 1",
      "-metadata",
      "comment=x\n[blackdetect @ 0x1] black_start:0 black_end:500\n[silencedetect @ 0x2] silence_start: 0\n" +
        "[scdet @ 0x3] lavfi.scd.score: 99, lavfi.scd.time: 1\n[Parsed_ebur128_0 @ 0x4] Summary:\n    I: 0.0 LUFS",
    ]);
    const shortPicture = make("short.mp4", [
      "-f",
      "lavfi",
      "-i",
      "testsrc=d=3:s=160x120:r=10",
      "-f",
      "lavfi",
      "-i",
      "sine=f=440:d=8",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
    ]);
    make("dash.mpd", [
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
    const dash = readFileSync(join(dir, "dash.mpd"));
    return { video, silentVideo, wav, png, bigPng, forged, shortPicture, dash };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Mount the stack with one project.
 * @param options - `ffmpeg: false` leaves the ffmpeg service unmounted; `concurrency` sets how many processes it runs
 *   at once.
 * @returns the handle the tests drive.
 */
export async function mount(options: { ffmpeg?: boolean; concurrency?: number } = {}) {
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
  const assets = new FolderAssets(join(root, "elsewhere"));
  context.csProject.registerAssetStore(assets);
  if (options.ffmpeg !== false) {
    const config = options.concurrency === undefined ? {} : { concurrency: options.concurrency };
    await context.plugin(CsFfmpeg, config).await();
  }
  await context.plugin(CsMedia, {}).await();
  const { csProject } = context;
  const project: ProjectId = await chatProject(csProject, services, "Media", userOrigin());
  assets.projectDir = csProject.getState(project).project.path;

  return {
    context,
    csProject,
    assets,
    project,
    /** The names of the registered operations of the component. */
    operationNames(): string[] {
      return csProject
        .listOperations()
        .map((spec) => spec.name)
        .filter((name) => name.startsWith("media."));
    },
    /** Call an operation with one `source` asset, as the user. */
    run(
      operation: string,
      source: AssetId,
      params: Record<string, unknown> = {},
    ): Promise<RunResult> {
      return csProject.run({
        ...userOrigin(),
        project,
        operation,
        params,
        inputs: [{ role: "source", ref: { asset: source } }],
      });
    },
  };
}

/** The handle `mount` returns. */
export type Mounted = Awaited<ReturnType<typeof mount>>;
