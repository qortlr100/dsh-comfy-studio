/**
 * Types of the Blender render feature component: the `blender` state slice (one setting), the params and the report
 * of a render, what the status read answers, and the render worker's protocol as far as the component uses it.
 *
 * The render worker is a separate service that is not in this repository. It runs one render at a time and has no
 * authentication: it belongs on a trusted internal network, and isolating the scripts it runs is its job.
 *
 * This file is the client face `@cs/blender/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_2-7.md`.
 *
 * @module @cs/blender/types
 */
import type { AssetId, RecordId } from "@cs/project/types";

/** The component key, the prefix of every operation name, and the key of the state slice. */
export const BLENDER_COMPONENT = "blender";

/** The operation names of the component. */
export const BLENDER_OPERATIONS = {
  render: "blender.render",
  settings: "blender.settings",
  status: "blender.status",
} as const;

/** The input roles of `blender.render`. */
export const BLENDER_INPUT_ROLES = {
  /** One `.blend` file asset, opened as the scene. */
  blend: "blend",
  /** The files the script reads: images, 3D files. */
  files: "files",
} as const;

/**
 * The limits the component enforces before it asks the worker. They are narrower than the worker's own: a render
 * here is a preview or an input of a generation, not a final render.
 */
export const BLENDER_LIMITS = {
  /** UTF-8 bytes of the script as the worker receives it (the generated header included). */
  scriptBytes: 200 * 1024,
  /** Files of role `files`. */
  files: 16,
  /** Bytes of one input file. */
  fileBytes: 200 * 1024 * 1024,
  minSide: 16,
  longSide: 1920,
  shortSide: 1080,
  defaultWidth: 1280,
  defaultHeight: 720,
  /** Frames of one render. */
  frames: 480,
  /** Frames of one render whose output is `png` (each frame is an asset). */
  pngFrames: 24,
  maxFrame: 1_048_574,
  defaultFrameStart: 1,
  defaultFrameEnd: 48,
  minFps: 1,
  maxFps: 60,
  defaultFps: 24,
  minSamples: 1,
  maxSamples: 256,
  defaultSamples: 32,
  /** Seconds the worker lets one render run (`timeoutSeconds` of the job). */
  jobSeconds: 3600,
  /** Bytes of one output file the component accepts. */
  outputBytes: 2 * 1024 * 1024 * 1024,
  /** Characters of the worker's log tail that a failed render reports. */
  logChars: 1500,
  /** Characters of the worker's error text that a failed render reports. */
  errorChars: 2000,
} as const;

/** The timing of the calls to the worker. */
export const BLENDER_TIMING = {
  /** Milliseconds between two status reads of a running job. */
  pollMs: 2000,
  /** Milliseconds one control call (create, start, status, cancel, delete) may take. */
  controlMs: 15_000,
  /** Milliseconds without any byte before an upload or a download is given up. */
  stallMs: 120_000,
  /**
   * Milliseconds the worker may stay unreachable while a job runs before the render fails; also how long one output's
   * download is tried again after a transient failure, counted from its first failure.
   */
  unreachableMs: 60_000,
  /** Milliseconds between two tries of a download. */
  retryMs: 2000,
  /**
   * Milliseconds a job may run past `BLENDER_LIMITS.jobSeconds`, counted from the first read that says `running`, before
   * the render gives it up (the worker should have timed it out itself).
   */
  runGraceMs: 120_000,
  /** Milliseconds a job may stay `created` or `queued` before the render gives it up. */
  queueMs: 4 * 60 * 60 * 1000,
  /** Milliseconds each cleanup call (cancel, delete) may take. */
  cleanupMs: 5000,
} as const;

/** `csBlender` plugin configuration. */
export interface Config {
  /** The render worker's address (`http://host:port`); absent: no render operations are registered. */
  baseURL?: string;
  /** Milliseconds between worker status polls; defaults to `BLENDER_TIMING.pollMs`. */
  pollMs?: number;
}

/** The `blender` state slice. */
export interface BlenderSlice {
  settings: {
    /** Whether an agent's call of `blender.render` runs at once (true) or writes a proposal (false, the default). */
    agent_run: boolean;
  };
}

declare module "@cs/project/types" {
  interface ComponentStates {
    /** The Blender render settings; absent while the Blender component is not loaded. */
    blender?: BlenderSlice;
  }
}

/** What a render writes: one video, or one image per frame. */
export type RenderOutput = "mp4" | "png";
export type RenderEngine = "cycles" | "eevee";
export type RenderDevice = "cpu" | "gpu";

/** The params of `blender.render` as a caller gives them. */
export interface RenderParams {
  /**
   * Python the worker runs inside Blender before it renders. Required without a `blend` input. It builds or changes
   * the scene; the render settings below are forced after it ran, so setting them in the script has no effect.
   */
  script?: string;
  /** The first and last frame, given together or not at all. */
  frame_start?: number;
  frame_end?: number;
  fps?: number;
  width?: number;
  height?: number;
  samples?: number;
  /** Default: `png` for one frame, `mp4` for more. */
  output?: RenderOutput;
  engine?: RenderEngine;
  device?: RenderDevice;
}

/** The settings of a render after defaults and limits, as the report states them and the worker receives them. */
export interface RenderSettings {
  /** Null when the range is the `.blend` file's own (no range was given with a `blend` input). */
  frame_start: number | null;
  frame_end: number | null;
  fps: number;
  width: number;
  height: number;
  samples: number;
  output: RenderOutput;
  engine: RenderEngine | null;
  device: RenderDevice | null;
}

/** The report of a `blender.render` record. */
export interface RenderReport {
  /** The worker's job ID; the job is deleted on the worker when the render ended. */
  job: string;
  settings: RenderSettings;
  /** The frames the worker rendered, when it said. */
  frames: { start: number; end: number } | null;
  /** Seconds from the start of the job on the worker to its end, when the worker said. */
  seconds: number | null;
  /** The Blender version of the worker. */
  blender: string | null;
}

/** The progress of one render, as `blender.status` answers it. */
export interface RenderProgress {
  record: RecordId;
  /** The record's own status. */
  status: string;
  /** The worker's job, while the component still knows it (a render of this process that has not ended). */
  job: {
    state: WorkerJobState;
    frame: number | null;
    frame_start: number | null;
    frame_end: number | null;
  } | null;
  /** The record's outputs, once it is done. */
  outputs: AssetId[];
}

/** What `blender.status` answers. */
export interface StatusReport {
  worker: {
    reachable: boolean;
    /** Why not, in a sentence, when it is not. */
    message: string | null;
    blender: string | null;
    busy: boolean | null;
    queued: number | null;
    /** The engine and device pairs the worker renders with (`cycles/cpu`). */
    backends: string[];
  };
  limits: {
    long_side: number;
    short_side: number;
    frames: number;
    png_frames: number;
    samples: number;
    files: number;
    file_bytes: number;
    job_seconds: number;
  };
  /** Whether an agent's render runs at once or waits for the user. */
  agent_run: boolean;
  /** Present when a `record` was asked about. */
  render?: RenderProgress;
}

// --- the worker's protocol ---

/** The states of a job on the worker. */
export type WorkerJobState = "created" | "queued" | "running" | "done" | "failed" | "cancelled";

/** `GET /jobs/{id}` of the worker, as far as the component reads it. */
export interface WorkerJob {
  state: WorkerJobState;
  frame: number | null;
  frameStart: number | null;
  frameEnd: number | null;
  outputs: { name: string; size: number }[];
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  log: string | null;
  /** `"interrupted"` for a job the worker lost to its own restart. */
  recoveryState: string | null;
}

/** `GET /health` of the worker. */
export interface WorkerHealth {
  ok: boolean;
  blender: string | null;
  busy: boolean;
  queued: number;
}

/** The body of `POST /jobs`. */
export interface WorkerJobRequest {
  script?: string;
  settings: {
    fps: number;
    width: number;
    height: number;
    samples: number;
    frameStart?: number;
    frameEnd?: number;
    output: RenderOutput;
    engine?: "CYCLES" | "BLENDER_EEVEE";
    device?: "CPU" | "GPU";
    timeoutSeconds: number;
  };
  /** The names of the files that will be uploaded: `[A-Za-z0-9._-]{1,120}`, no duplicates. */
  files: string[];
}

/** The names the worker gives its outputs; nothing else is fetched. */
export const WORKER_OUTPUT_NAMES = {
  video: /^output\.mp4$/,
  frame: /^frame_(\d{1,7})\.png$/,
} as const;

/** A job ID of the worker. */
export const WORKER_JOB_ID = /^[0-9a-f]{32}$/;

/** The name the scene file is uploaded under; the worker opens it. */
export const WORKER_SCENE_FILE = "scene.blend";
