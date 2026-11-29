/**
 * The render settings of `blender.render`: the params a caller gives, with defaults and the component's limits
 * (`BLENDER_LIMITS`), and their form in the worker's job request. Pure. A refusal is a `ProjectError`
 * `invalid_params` with a sentence an agent can act on. The design is `docs/archive/PLAN_2-7.md`.
 *
 * @module @cs/blender/settings
 */
import { ProjectError } from "@cs/project";
import {
  BLENDER_LIMITS,
  type RenderParams,
  type RenderSettings,
  type WorkerJobRequest,
} from "./types.ts";

/**
 * @param message - why the params are refused.
 * @returns the refusal.
 */
function refuse(message: string): ProjectError {
  return new ProjectError("invalid_params", message);
}

/**
 * @param name - the param's name.
 * @param value - its value, when given.
 * @param min - the smallest allowed value.
 * @param max - the largest allowed value.
 * @returns the value, or undefined when it was not given.
 * @throws ProjectError `invalid_params` for a value that is not an integer within the bounds.
 */
function integer(name: string, value: unknown, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw refuse(`'${name}' must be a whole number.`);
  }
  if (value < min || value > max) {
    throw refuse(
      max === Number.MAX_SAFE_INTEGER
        ? `'${name}' must be at least ${String(min)}.`
        : `'${name}' must be between ${String(min)} and ${String(max)}.`,
    );
  }
  return value;
}

/**
 * @param script - the `script` param.
 * @returns whether it holds code.
 */
export function hasScript(script: string | undefined): script is string {
  return script !== undefined && script.trim() !== "";
}

/**
 * @param text - a text.
 * @returns its size in UTF-8 bytes.
 */
export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * @param script - the script as the worker receives it, the generated header included.
 * @returns the refusal sentence when it is larger than `BLENDER_LIMITS.scriptBytes`, else null.
 */
export function scriptProblem(script: string): string | null {
  const bytes = utf8Bytes(script);
  if (bytes <= BLENDER_LIMITS.scriptBytes) return null;
  return (
    `The script is ${String(bytes)} bytes with the generated header; at most ${String(BLENDER_LIMITS.scriptBytes)} ` +
    "UTF-8 bytes are sent. Shorten it, or put large data into a file input."
  );
}

/**
 * Apply the defaults and the limits to the params of a render.
 * @param params - the params as a caller gave them.
 * @param hasBlend - whether the call has a `blend` input.
 * @returns the settings.
 * @throws ProjectError `invalid_params` with the first problem.
 */
export function normalize(params: RenderParams, hasBlend: boolean): RenderSettings {
  if (!hasScript(params.script) && !hasBlend) {
    throw refuse(
      "Give a `script` or a `blend` input (or both): without a .blend file the script builds the scene.",
    );
  }
  if (params.script !== undefined && utf8Bytes(params.script) > BLENDER_LIMITS.scriptBytes) {
    throw refuse(
      `The script is longer than ${String(BLENDER_LIMITS.scriptBytes)} UTF-8 bytes. Shorten it, or put large data into a file input.`,
    );
  }
  const start = integer("frame_start", params.frame_start, 0, BLENDER_LIMITS.maxFrame);
  const end = integer("frame_end", params.frame_end, 0, BLENDER_LIMITS.maxFrame);
  if ((start === undefined) !== (end === undefined)) {
    throw refuse("Give `frame_start` and `frame_end` together, or neither.");
  }
  let frameStart: number | null;
  let frameEnd: number | null;
  if (start !== undefined && end !== undefined) {
    if (end < start) throw refuse("`frame_end` must not be before `frame_start`.");
    frameStart = start;
    frameEnd = end;
  } else if (hasBlend) {
    // The .blend file's own range.
    frameStart = null;
    frameEnd = null;
  } else {
    frameStart = BLENDER_LIMITS.defaultFrameStart;
    frameEnd = BLENDER_LIMITS.defaultFrameEnd;
  }
  const span = frameStart === null || frameEnd === null ? null : frameEnd - frameStart + 1;
  if (span !== null && span > BLENDER_LIMITS.frames) {
    throw refuse(`A render has at most ${String(BLENDER_LIMITS.frames)} frames.`);
  }
  const output = params.output ?? (span === 1 ? "png" : "mp4");
  if (output !== "mp4" && output !== "png") throw refuse("`output` must be mp4 or png.");
  if (output === "png") {
    if (span === null) {
      throw refuse(
        "With output png and a blend input, give `frame_start` and `frame_end`: each frame becomes an asset, so " +
          "the file's own range is not used.",
      );
    }
    if (span > BLENDER_LIMITS.pngFrames) {
      throw refuse(
        `Output png makes one image per frame, at most ${String(BLENDER_LIMITS.pngFrames)}. Use mp4 for a longer range.`,
      );
    }
  }
  const fps =
    integer("fps", params.fps, BLENDER_LIMITS.minFps, BLENDER_LIMITS.maxFps) ??
    BLENDER_LIMITS.defaultFps;
  const samples =
    integer("samples", params.samples, BLENDER_LIMITS.minSamples, BLENDER_LIMITS.maxSamples) ??
    BLENDER_LIMITS.defaultSamples;
  // The upper limits depend on the orientation and are checked below.
  let width =
    integer("width", params.width, BLENDER_LIMITS.minSide, Number.MAX_SAFE_INTEGER) ??
    BLENDER_LIMITS.defaultWidth;
  let height =
    integer("height", params.height, BLENDER_LIMITS.minSide, Number.MAX_SAFE_INTEGER) ??
    BLENDER_LIMITS.defaultHeight;
  if (Math.max(width, height) > BLENDER_LIMITS.longSide) {
    throw refuse(`The longer side may be at most ${String(BLENDER_LIMITS.longSide)} pixels.`);
  }
  if (Math.min(width, height) > BLENDER_LIMITS.shortSide) {
    throw refuse(
      `The shorter side may be at most ${String(BLENDER_LIMITS.shortSide)} pixels (for example ` +
        `${String(BLENDER_LIMITS.longSide)}x${String(BLENDER_LIMITS.shortSide)} or the other way round).`,
    );
  }
  if (output === "mp4") {
    // The video encoder needs even sides; an odd side loses one pixel.
    width -= width % 2;
    height -= height % 2;
    if (Math.min(width, height) < BLENDER_LIMITS.minSide) {
      throw refuse(`Each side must be at least ${String(BLENDER_LIMITS.minSide)} pixels.`);
    }
  }
  const engine = params.engine ?? null;
  if (engine !== null && engine !== "cycles" && engine !== "eevee") {
    throw refuse("`engine` must be cycles or eevee.");
  }
  const device = params.device ?? null;
  if (device !== null && device !== "cpu" && device !== "gpu") {
    throw refuse("`device` must be cpu or gpu.");
  }
  return {
    frame_start: frameStart,
    frame_end: frameEnd,
    fps,
    width,
    height,
    samples,
    output,
    engine,
    device,
  };
}

/**
 * @param settings - normalized settings.
 * @returns the `settings` of the worker's job request: the worker's names for the engine and the device, the range
 *   only when it is not the .blend file's own, and the component's time limit.
 */
export function toWorker(settings: RenderSettings): WorkerJobRequest["settings"] {
  return {
    fps: settings.fps,
    width: settings.width,
    height: settings.height,
    samples: settings.samples,
    ...(settings.frame_start === null || settings.frame_end === null
      ? {}
      : { frameStart: settings.frame_start, frameEnd: settings.frame_end }),
    output: settings.output,
    ...(settings.engine === null
      ? {}
      : {
          engine: settings.engine === "cycles" ? ("CYCLES" as const) : ("BLENDER_EEVEE" as const),
        }),
    ...(settings.device === null
      ? {}
      : { device: settings.device === "gpu" ? ("GPU" as const) : ("CPU" as const) }),
    timeoutSeconds: BLENDER_LIMITS.jobSeconds,
  };
}
