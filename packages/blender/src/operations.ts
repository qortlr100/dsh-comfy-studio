/**
 * The three operations of the Blender component: `blender.render` (a background render on the worker whose outputs
 * enter the project as assets), `blender.settings` (whether an agent's render runs at once) and `blender.status` (a
 * read of the worker and of one render). The host registers them only while a worker address is configured. The
 * design is `docs/archive/PLAN_2-7.md` and `docs/archive/PLAN_5-0.md`.
 *
 * Text that reaches the model or a path, and how it is bounded:
 * - The worker's error text and log tail reach the record's error message: capped by the client
 *   (`BLENDER_LIMITS.errorChars`, `logChars`) and stripped of control and invisible characters.
 * - No message names the worker's address, and a local error reaches the record only as a fixed sentence with its
 *   errno code (`localFailure`); its original, with paths, goes to the warning log.
 * - Asset display names reach the script only through the header's JSON literal (`header.ts`), and never a path: the
 *   uploaded names and the local file names are made here.
 * - Output names of the worker are matched against `WORKER_OUTPUT_NAMES` and never used as local paths; the imported
 *   assets are named from the job ID and the frame number.
 *
 * @module @cs/blender/operations
 */
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type {
  AssetFacts,
  AssetId,
  AssetReader,
  OperationContext,
  ProjectRecord,
  ProjectState,
  RunRequest,
} from "@cs/project/types";
import { z as zod } from "zod";
import { REAL_TIMERS, WorkerError, type Timers, type WorkerClient } from "./client.ts";
import { checkpointValue, readBlenderCheckpoint, type BlenderCheckpoint } from "./checkpoint.ts";
import { buildHeader, uploadName, withHeader, type HeaderInput } from "./header.ts";
import {
  localFailure,
  RENDER_FAILURES,
  render,
  RenderRegistry,
  resumeRender,
  type RenderFile,
  type RenderOutcome,
  type RenderTiming,
} from "./render.ts";
import { hasScript, normalize, scriptProblem, toWorker } from "./settings.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  BLENDER_COMPONENT,
  BLENDER_INPUT_ROLES,
  BLENDER_LIMITS,
  BLENDER_OPERATIONS,
  WORKER_SCENE_FILE,
  type RenderParams,
  type RenderProgress,
  type RenderReport,
  type RenderSettings,
  type StatusReport,
} from "./types.ts";

/** Milliseconds each of the two worker reads of `blender.status` may take. */
export const STATUS_TIMEOUT_MS = 5000;

/** What the operations need from the host. */
export interface BlenderDeps {
  worker: WorkerClient;
  /** The asset reader (`csProject.assets()`). */
  assets: Pick<AssetReader, "has" | "get" | "read" | "path">;
  /** The renders of this process, for `blender.status`. */
  registry: RenderRegistry;
  /** For tests. */
  timing?: Partial<RenderTiming>;
  timers?: Timers;
  /** Milliseconds of each worker read of `blender.status`; {@link STATUS_TIMEOUT_MS} by default. */
  statusMs?: number;
  /** Told what went wrong behind a render's own outcome: a failed cleanup call, a local error's details. */
  onWarning?: (message: string) => void;
}

const BASE = {
  component: BLENDER_COMPONENT,
  version: "1",
  deterministic: false,
} as const;

/** The failure message when `blender.render` resumes after a restart with an unreadable checkpoint. */
export const CANNOT_RESUME_RENDER =
  "This render could not be resumed after DSH restarted because its saved checkpoint is unreadable. Start the render again.";

const renderSchema = zod
  .object({
    script: zod.string().optional(),
    frame_start: zod.number().optional(),
    frame_end: zod.number().optional(),
    fps: zod.number().optional(),
    width: zod.number().optional(),
    height: zod.number().optional(),
    samples: zod.number().optional(),
    output: zod.enum(["mp4", "png"]).optional(),
    engine: zod.enum(["cycles", "eevee"]).optional(),
    device: zod.enum(["cpu", "gpu"]).optional(),
  })
  .strict();
const settingsSchema = zod.object({ agent_run: zod.boolean() }).strict();
const statusSchema = zod.object({ record: zod.string().min(1).optional() }).strict();
const reportSchema = zod.object({
  settings: zod.object({
    width: zod.number(),
    height: zod.number(),
    output: zod.string(),
    frame_start: zod.number().nullable(),
    frame_end: zod.number().nullable(),
  }),
  frames: zod.object({ start: zod.number(), end: zod.number() }).nullable(),
});

/**
 * @param schema - a zod schema.
 * @param params - a call's params.
 * @returns the parsed params.
 * @throws ProjectError `invalid_params` naming the first problem.
 */
function parseParams<T>(schema: zod.ZodType<T>, params: Record<string, unknown>): T {
  const parsed = schema.safeParse(params);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
  throw new ProjectError("invalid_params", `The parameters are not valid${where}.`);
}

/**
 * @param params - a `blender.render` call's params.
 * @returns them as {@link RenderParams}.
 */
function renderParams(params: Record<string, unknown>): RenderParams {
  return parseParams(renderSchema, params);
}

/**
 * @param message - why an input is refused.
 * @returns the refusal of a call before its record exists.
 */
function refuseInput(message: string): Error {
  return new ProjectError("invalid_inputs", message);
}

/**
 * @param message - why an input is refused.
 * @returns the failure of a running record.
 */
function failInput(message: string): Error {
  return new OperationFailure("invalid_inputs", message);
}

/** @returns the refusal for an input reference this component cannot check before the call. */
function unresolvable(): ProjectError {
  return new ProjectError(
    "invalid_inputs",
    "An input does not name an asset this call can check. Name assets by asset ID (from cs_asset_list), or by " +
      "<record>#<n> of a step in the current history.",
  );
}

/**
 * Resolve the assets of one role of a call against the current history.
 * @param request - the call.
 * @param state - the project's current state.
 * @param role - the input role.
 * @returns the assets in input order; null for the output of a step that has not finished yet (`execute` checks it).
 * @throws ProjectError `invalid_inputs` for a reference that names no asset of the current history.
 */
function assetsOfRole(
  request: RunRequest,
  state: ProjectState,
  role: string,
): Array<AssetId | null> {
  const found: Array<AssetId | null> = [];
  for (const input of request.inputs) {
    if (input.role !== role) continue;
    const ref = input.ref;
    if ("asset" in ref) {
      found.push(ref.asset);
    } else if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      if (producer === undefined) throw unresolvable();
      if (producer.status === "pending" || producer.status === "running") {
        found.push(null);
        continue;
      }
      const output = producer.outputs[ref.output];
      if (output === undefined) throw unresolvable();
      found.push(output);
    } else {
      throw unresolvable();
    }
  }
  return found;
}

/**
 * @param deps - the host.
 * @param state - the project's state.
 * @param asset - an asset.
 * @returns whether the asset belongs to the project: a record of it made the asset, or the store keeps a copy in the
 *   project's own folder (the store is shared by all projects).
 */
function belongs(deps: BlenderDeps, state: ProjectState, asset: AssetId): boolean {
  if (Object.hasOwn(state.components.proj.created_by, asset)) return true;
  return deps.assets.path(asset, state.project.id) !== null;
}

/** An input asset after its checks. */
interface CheckedInput {
  asset: AssetId;
  facts: AssetFacts;
  size: number;
}

/**
 * Check one input asset.
 * @param deps - the host.
 * @param state - the project's state.
 * @param asset - the asset.
 * @param role - its role.
 * @param fail - makes the refusal: a `ProjectError` before the record exists, an `OperationFailure` after.
 * @returns the asset with its facts and size.
 */
function checkInput(
  deps: BlenderDeps,
  state: ProjectState,
  asset: AssetId,
  role: string,
  fail: (message: string) => Error,
): CheckedInput {
  if (!deps.assets.has(asset) || !belongs(deps, state, asset)) {
    throw fail(
      `Input ${String(asset).slice(0, 8)} is not an asset of this project. Find assets with cs_asset_list.`,
    );
  }
  const facts = deps.assets.get(asset, state.project.id);
  if (role === BLENDER_INPUT_ROLES.blend && !facts.name.toLowerCase().endsWith(".blend")) {
    throw fail(
      `The blend input ${String(asset).slice(0, 8)} is not a .blend file (its name does not end in .blend).`,
    );
  }
  const size = sizeOf(deps, state, asset, facts);
  if (size > BLENDER_LIMITS.fileBytes) {
    throw fail(
      `Input ${String(asset).slice(0, 8)} is ${String(size)} bytes; a render takes files of at most ` +
        `${String(BLENDER_LIMITS.fileBytes / 1024 / 1024)} MiB.`,
    );
  }
  return { asset, facts, size };
}

/**
 * @param deps - the host.
 * @param state - the project's state.
 * @param asset - an asset of the project.
 * @param facts - its facts.
 * @returns its size: from the facts, else the project's own file, else its bytes.
 */
function sizeOf(deps: BlenderDeps, state: ProjectState, asset: AssetId, facts: AssetFacts): number {
  if (typeof facts.size_bytes === "number" && Number.isSafeInteger(facts.size_bytes)) {
    return facts.size_bytes;
  }
  const path = deps.assets.path(asset, state.project.id);
  if (path !== null) {
    try {
      return statSync(path).size;
    } catch {
      // Read the bytes below.
    }
  }
  return deps.assets.read(asset).byteLength;
}

/** The inputs of a call after their checks, and the header that names them. */
interface Plan {
  settings: RenderSettings;
  scene: CheckedInput | null;
  /** The `files` inputs in input order, each with its uploaded name. */
  files: Array<CheckedInput & { upload: string }>;
  /** The script the worker receives, the header included; null for a render of the blend as it is. */
  script: string | null;
}

/**
 * Check a call and build what the worker receives.
 * @param deps - the host.
 * @param state - the project's state.
 * @param params - the call's params.
 * @param blend - the `blend` assets (null for one not made yet).
 * @param files - the `files` assets in input order (null for one not made yet).
 * @param fail - makes a refusal of the inputs.
 * @returns the plan; the header leaves out an asset not made yet.
 * @throws ProjectError `invalid_params` for settings or a script that does not fit; `fail(...)` for the inputs.
 */
function planOf(
  deps: BlenderDeps,
  state: ProjectState,
  params: RenderParams,
  blend: Array<AssetId | null>,
  files: Array<AssetId | null>,
  fail: (message: string) => Error,
): Plan {
  if (blend.length > 1) throw fail("Give at most one blend input.");
  if (files.length > BLENDER_LIMITS.files) {
    throw fail(`A render takes at most ${String(BLENDER_LIMITS.files)} files inputs.`);
  }
  const settings = normalize(params, blend.length > 0);
  const sceneAsset = blend[0] ?? null;
  const scene =
    sceneAsset === null
      ? null
      : checkInput(deps, state, sceneAsset, BLENDER_INPUT_ROLES.blend, fail);
  const uploads = new Map<AssetId, string>();
  const checked: Plan["files"] = [];
  for (const asset of files) {
    if (asset === null) continue;
    const input = checkInput(deps, state, asset, BLENDER_INPUT_ROLES.files, fail);
    let upload = uploads.get(asset);
    if (upload === undefined) {
      upload = uploadName(uploads.size + 1, input.facts.name);
      uploads.set(asset, upload);
    }
    checked.push({ ...input, upload });
  }
  let script: string | null = null;
  if (hasScript(params.script)) {
    const named = (input: CheckedInput, upload: string): HeaderInput => ({
      asset: input.asset,
      name: input.facts.name,
      upload,
    });
    const header = buildHeader({
      scene: scene === null ? null : named(scene, WORKER_SCENE_FILE),
      files: checked.map((input) => named(input, input.upload)),
    });
    script = withHeader(header, params.script);
    const problem = scriptProblem(script);
    if (problem !== null) throw new ProjectError("invalid_params", problem);
  }
  return { settings, scene, files: checked, script };
}

/**
 * @param deps - the host.
 * @param input - a checked input.
 * @param context - the running call.
 * @param index - a number for the copy's name.
 * @returns the project's own file of the asset, or a copy of its bytes in the scratch directory.
 */
function localFile(
  deps: BlenderDeps,
  input: CheckedInput,
  context: OperationContext,
  index: number,
): { path: string; size: number } {
  const own = deps.assets.path(input.asset, context.state.project.id);
  if (own !== null) {
    try {
      return { path: own, size: statSync(own).size };
    } catch {
      // Copy the bytes below.
    }
  }
  const bytes = deps.assets.read(input.asset);
  const path = join(context.scratchDir, `input-${String(index)}`);
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  return { path, size: bytes.byteLength };
}

/**
 * @param text - a message.
 * @returns its first line, at most 200 characters.
 */
function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/**
 * @param count - a count.
 * @param noun - a singular noun.
 * @returns the count with the noun, plural when it is not one.
 */
function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** The tool description of `blender.render`, for the model. */
export const RENDER_DESCRIPTION = [
  "Render a Blender scene on the render worker. Use it for controlled motion, layout or depth that become inputs of a",
  "generation (video-to-video, ControlNet), not for final renders.",
  "The scene comes from the `blend` input, from `script`, or both (the script then changes the opened file); without",
  "a blend the script starts from Blender's default scene. The script must leave an active camera. The render",
  "settings are applied after the script, so set them here, not in the script.",
  "Render one frame first (frame_start = frame_end, output png) and look at it with cs_media_view, then render the",
  "animation.",
  "The call returns at once: wait for the record with cs_proj_wait. The results arrive as assets awaiting the user's",
  "review.",
  "The script sees CS_FILES (input asset ID -> file path), CS_INPUTS (the paths of the `files` inputs in order) and",
  "CS_NAMES (input asset ID -> original file name, for relinking textures by name). Importing a .glb, for example:",
  "`import bpy` then `bpy.ops.import_scene.gltf(filepath=CS_INPUTS[0])`.",
  "There is no internet access and no extra add-ons.",
  `Limits: longer side ${String(BLENDER_LIMITS.longSide)} px and shorter side ${String(BLENDER_LIMITS.shortSide)} px`,
  `(mp4 sides are rounded down to even), ${String(BLENDER_LIMITS.frames)} frames (png: ${String(BLENDER_LIMITS.pngFrames)},`,
  `one image asset each; a .blend's own range counts), samples ${String(BLENDER_LIMITS.minSamples)}-${String(BLENDER_LIMITS.maxSamples)}, fps`,
  `${String(BLENDER_LIMITS.minFps)}-${String(BLENDER_LIMITS.maxFps)}, ${String(BLENDER_LIMITS.files)} files of at most`,
  `${String(BLENDER_LIMITS.fileBytes / 1024 / 1024)} MiB, a script of at most ${String(BLENDER_LIMITS.scriptBytes / 1024)} KiB,`,
  `${String(BLENDER_LIMITS.jobSeconds / 60)} minutes per render.`,
].join(" ");

/**
 * @param deps - what the host provides.
 * @returns `blender.render`, `blender.settings` and `blender.status`.
 */
export function blenderOperations(deps: BlenderDeps): OperationSpec[] {
  const timers = deps.timers ?? REAL_TIMERS;

  const renderSpec: OperationSpec = {
    ...BASE,
    name: BLENDER_OPERATIONS.render,
    label: OPERATION_LABELS.render,
    description: RENDER_DESCRIPTION,
    params: {
      script: {
        type: "string",
        description:
          "Python that Blender runs before the render: builds or changes the scene. Required without a blend input.",
      },
      frame_start: {
        type: "integer",
        description: `The first frame, 0 to ${String(BLENDER_LIMITS.maxFrame)}; give it with frame_end, or neither (then the blend's own range, or ${String(BLENDER_LIMITS.defaultFrameStart)}-${String(BLENDER_LIMITS.defaultFrameEnd)} without a blend).`,
      },
      frame_end: {
        type: "integer",
        description: "The last frame; equal to frame_start for one frame.",
      },
      fps: {
        type: "integer",
        description: `Frames per second, ${String(BLENDER_LIMITS.minFps)} to ${String(BLENDER_LIMITS.maxFps)}; default ${String(BLENDER_LIMITS.defaultFps)}.`,
      },
      width: {
        type: "integer",
        description: `Pixels; default ${String(BLENDER_LIMITS.defaultWidth)}.`,
      },
      height: {
        type: "integer",
        description: `Pixels; default ${String(BLENDER_LIMITS.defaultHeight)}.`,
      },
      samples: {
        type: "integer",
        description: `Render samples, ${String(BLENDER_LIMITS.minSamples)} to ${String(BLENDER_LIMITS.maxSamples)}; default ${String(BLENDER_LIMITS.defaultSamples)}.`,
      },
      output: {
        type: "string",
        enum: ["mp4", "png"],
        description:
          "mp4: one video; png: one image per frame. Default png for one frame, else mp4.",
      },
      engine: {
        type: "string",
        enum: ["cycles", "eevee"],
        description: "The render engine; default the worker's (cycles).",
      },
      device: {
        type: "string",
        enum: ["cpu", "gpu"],
        description:
          "Where to render; default the worker's (cpu). cs_blender_status lists what the worker has.",
      },
    },
    inputs: {
      [BLENDER_INPUT_ROLES.blend]: {
        type: "any",
        description: "One .blend file asset, opened as the scene.",
      },
      [BLENDER_INPUT_ROLES.files]: {
        type: "any",
        description: `Files the script reads (3D models, images), at most ${String(BLENDER_LIMITS.files)}; their paths are in CS_INPUTS.`,
        many: true,
      },
    },
    outputs: [{ role: "output", type: "any" }],
    resource: "none",
    // Makes results: the call guards of the drama team (`@cs/roles`) read it.
    pipelineStage: "production",
    background: true,
    resumable: true,
    agent: (state) => (state.components.blender?.settings.agent_run === true ? "run" : "propose"),
    omitParamsFromResult: true,
    summarize(record) {
      if (record.status === "pending" || record.status === "running")
        return "queued a Blender render";
      if (record.status === "cancelled") return "stopped a Blender render before it finished";
      if (record.status === "failed") {
        return `Blender render failed: ${firstLine(record.error?.message ?? "no reason given")}`;
      }
      return summaryOf(record);
    },
    precondition(request, state) {
      const params = renderParams(request.params);
      planOf(
        deps,
        state,
        params,
        assetsOfRole(request, state, BLENDER_INPUT_ROLES.blend),
        assetsOfRole(request, state, BLENDER_INPUT_ROLES.files),
        refuseInput,
      );
      return Promise.resolve();
    },
    async execute(context) {
      const params = renderParams(context.params);
      if (context.checkpoint !== null) {
        const saved = readBlenderCheckpoint(context.checkpoint);
        if (saved === null) {
          throw new OperationFailure(RENDER_FAILURES.cannotResume, CANNOT_RESUME_RENDER);
        }
        const hasBlend = context.inputs.some((input) => input.role === BLENDER_INPUT_ROLES.blend);
        let settings: RenderSettings;
        try {
          settings = normalize(params, hasBlend);
        } catch (error) {
          if (error instanceof ProjectError) throw new OperationFailure(error.code, error.message);
          throw error;
        }
        return await runResumedRender(deps, context, settings, saved, timers);
      }
      const fail = failInput;
      const of = (role: string): AssetId[] =>
        context.inputs
          .filter((input) => input.role === role)
          .map((input) => {
            if (input.resolved_asset === null) throw fail("An input has no asset.");
            return input.resolved_asset;
          });
      let plan: Plan;
      try {
        plan = planOf(
          deps,
          context.state,
          params,
          of(BLENDER_INPUT_ROLES.blend),
          of(BLENDER_INPUT_ROLES.files),
          fail,
        );
      } catch (error) {
        // The precondition passed; an input that was not made then is checked only now.
        if (error instanceof ProjectError) throw new OperationFailure(error.code, error.message);
        throw error;
      }
      return await runRender(deps, context, plan, timers);
    },
  };

  const settingsSpec: OperationSpec = {
    ...BASE,
    name: BLENDER_OPERATIONS.settings,
    label: OPERATION_LABELS.settings,
    description:
      "Set whether an agent's Blender render runs at once (`agent_run` true) or only waits as a proposal for the " +
      "user to accept (false). Only the user does this, in the app.",
    params: {
      agent_run: {
        type: "boolean",
        required: true,
        description: "Whether agents may run Blender renders without asking.",
      },
    },
    inputs: {},
    outputs: [],
    resource: "none",
    agent: "none",
    outsideHistory: true,
    summarize: (record) =>
      record.params["agent_run"] === true
        ? "agents may run Blender renders"
        : "agents propose Blender renders",
    precondition(request) {
      parseParams(settingsSchema, request.params);
      return Promise.resolve();
    },
    execute: () => Promise.resolve({ outputs: [] }),
  };

  const statusSpec: OperationSpec = {
    ...BASE,
    name: BLENDER_OPERATIONS.status,
    label: OPERATION_LABELS.status,
    description:
      "Read the render worker's state (reachable, Blender version, busy, queued jobs, the engine/device pairs it " +
      "renders with), this component's limits, and whether an agent's render runs at once or waits for the user. " +
      "With `record`, also the progress of that render (its status, the worker's state and frame while it runs, " +
      "its outputs once done).",
    params: {
      record: {
        type: "string",
        description: "The record ID of a cs_blender_render call.",
      },
    },
    inputs: {},
    outputs: [],
    resource: "none",
    readOnly: true,
    summarize: () => "read the Blender render worker",
    precondition(request, state) {
      const params = parseParams(statusSchema, request.params);
      if (params.record !== undefined) requireRender(state, params.record);
      return Promise.resolve();
    },
    async execute(context) {
      const params = parseParams(statusSchema, context.params);
      const report = await statusReport(deps, context.state, params.record);
      return { outputs: [], report: { ...report } };
    },
  };

  return [renderSpec, settingsSpec, statusSpec];
}

/**
 * @param record - a finished `blender.render` record.
 * @returns its summary line.
 */
function summaryOf(record: ProjectRecord): string {
  const report = reportSchema.safeParse(record.report);
  if (!report.success) return `rendered ${counted(record.outputs.length, "output")}`;
  const { settings, frames } = report.data;
  const size = `${String(settings.width)}x${String(settings.height)}`;
  const count =
    frames !== null
      ? frames.end - frames.start + 1
      : settings.frame_start !== null && settings.frame_end !== null
        ? settings.frame_end - settings.frame_start + 1
        : settings.output === "png"
          ? record.outputs.length
          : null;
  const what = count === null ? "the blend's frames" : counted(count, "frame");
  return `rendered ${what} ${size} as ${settings.output}`;
}

/**
 * Read the worker's Blender version for the render report; returns null when unreachable.
 * @param deps - the host.
 */
async function readBlenderVersion(deps: BlenderDeps): Promise<string | null> {
  try {
    return (await deps.worker.health({ timeoutMs: deps.statusMs ?? STATUS_TIMEOUT_MS })).blender;
  } catch {
    return null;
  }
}

/**
 * Import the rendered files into the project and build the final render report.
 * @param deps - the host.
 * @param context - the running call.
 * @param settings - normalized render settings.
 * @param blender - the Blender version string from `/health`, or null.
 * @param outcome - downloaded outputs and worker timing.
 * @returns the outputs and the report.
 */
function importRenderOutcome(
  deps: BlenderDeps,
  context: OperationContext,
  settings: RenderSettings,
  blender: string | null,
  outcome: RenderOutcome,
): { outputs: AssetId[]; report: Record<string, unknown> } {
  const short = outcome.job.slice(0, 8);
  const frames =
    outcome.frames ??
    (settings.frame_start === null || settings.frame_end === null
      ? null
      : { start: settings.frame_start, end: settings.frame_end });
  const outputs: AssetId[] = [];
  for (const file of outcome.files) {
    let asset: AssetId;
    try {
      if (file.frame === null) {
        const count = frames === null ? null : frames.end - frames.start + 1;
        asset = context.importAsset(
          { path: file.path },
          {
            mime: "video/mp4",
            name: `render-${short}.mp4`,
            width: settings.width,
            height: settings.height,
            ...(count === null || count <= 0 ? {} : { durationSec: count / settings.fps }),
          },
        );
      } else {
        asset = context.importAsset(
          { path: file.path },
          {
            mime: "image/png",
            name: `render-${short}-${String(file.frame).padStart(4, "0")}.png`,
            width: settings.width,
            height: settings.height,
          },
        );
      }
    } catch (error) {
      throw localFailure("import", error, deps.onWarning);
    }
    // The store is content-addressed: identical frames are one asset, listed once.
    if (!outputs.includes(asset)) outputs.push(asset);
  }
  const report: RenderReport = {
    job: outcome.job,
    settings,
    frames: outcome.frames,
    seconds: outcome.seconds,
    blender,
  };
  return { outputs, report: { ...report } };
}

/**
 * Run a checked render, save its checkpoint once started, and import its outputs.
 * @param deps - the host.
 * @param context - the running call.
 * @param plan - the checked call.
 * @param timers - the timers.
 * @returns the outputs and the report.
 */
async function runRender(
  deps: BlenderDeps,
  context: OperationContext,
  plan: Plan,
  timers: Timers,
): Promise<{ outputs: AssetId[]; report: Record<string, unknown> }> {
  const files: RenderFile[] = [];
  try {
    if (plan.scene !== null) {
      files.push({ upload: WORKER_SCENE_FILE, ...localFile(deps, plan.scene, context, 0) });
    }
    const uploaded = new Set<string>();
    for (const input of plan.files) {
      if (uploaded.has(input.upload)) continue;
      uploaded.add(input.upload);
      files.push({ upload: input.upload, ...localFile(deps, input, context, uploaded.size) });
    }
  } catch (error) {
    throw localFailure("write", error, deps.onWarning);
  }
  for (const file of files) {
    if (file.size > BLENDER_LIMITS.fileBytes) {
      throw new OperationFailure(
        "invalid_inputs",
        `An input file is larger than ${String(BLENDER_LIMITS.fileBytes / 1024 / 1024)} MiB.`,
      );
    }
  }
  // The Blender version for the report; a worker that does not answer here fails at the job's creation.
  const blender = await readBlenderVersion(deps);

  const record = context.record?.id ?? "read";
  deps.registry.start(record);
  let outcome: RenderOutcome;
  try {
    outcome = await render({
      worker: deps.worker,
      request: {
        ...(plan.script === null ? {} : { script: plan.script }),
        settings: toWorker(plan.settings),
        files: files.map((file) => file.upload),
      },
      files,
      signal: context.signal,
      scratchDir: context.scratchDir,
      ...(deps.timing === undefined ? {} : { timing: deps.timing }),
      timers,
      onJob: (job) => {
        deps.registry.setJob(record, job);
      },
      onStarted: (job) => {
        context.saveCheckpoint(checkpointValue(job, new Date().toISOString()));
      },
      onStatus: (job) => {
        deps.registry.update(record, job);
      },
      ...(deps.onWarning === undefined ? {} : { onWarning: deps.onWarning }),
    });
  } finally {
    deps.registry.end(record);
  }

  return importRenderOutcome(deps, context, plan.settings, blender, outcome);
}

/**
 * Resume a render started before a host restart from its checkpoint and import its outputs.
 * @param deps - the host.
 * @param context - the running call.
 * @param settings - normalized render settings.
 * @param saved - validated checkpoint containing job ID and start time.
 * @param timers - the timers.
 * @returns the outputs and the report.
 */
async function runResumedRender(
  deps: BlenderDeps,
  context: OperationContext,
  settings: RenderSettings,
  saved: BlenderCheckpoint,
  timers: Timers,
): Promise<{ outputs: AssetId[]; report: Record<string, unknown> }> {
  const blender = context.signal.aborted ? null : await readBlenderVersion(deps);
  const record = context.record?.id ?? "read";
  deps.registry.start(record);
  deps.registry.setJob(record, saved.job);
  let outcome: RenderOutcome;
  try {
    outcome = await resumeRender({
      worker: deps.worker,
      job: saved.job,
      startedAt: saved.started_at,
      settings: toWorker(settings),
      signal: context.signal,
      scratchDir: context.scratchDir,
      ...(deps.timing === undefined ? {} : { timing: deps.timing }),
      timers,
      onStatus: (job) => {
        deps.registry.update(record, job);
      },
      ...(deps.onWarning === undefined ? {} : { onWarning: deps.onWarning }),
    });
  } finally {
    deps.registry.end(record);
  }

  return importRenderOutcome(deps, context, settings, blender, outcome);
}

/**
 * @param state - a project's state.
 * @param id - a record ID a call names.
 * @returns the `blender.render` record of the history list.
 * @throws ProjectError `invalid_params` when there is none.
 */
function requireRender(state: ProjectState, id: string): ProjectRecord {
  const record = state.components.proj.records.find(
    (candidate) => candidate.id === id && candidate.operation === BLENDER_OPERATIONS.render,
  );
  if (record === undefined) {
    throw new ProjectError(
      "invalid_params",
      `Unknown Blender render '${id.slice(0, 64)}'. Give the record ID of a cs_blender_render call.`,
    );
  }
  return record;
}

/**
 * @param reason - why a worker read of `blender.status` failed.
 * @returns the sentence for the report.
 */
function messageOf(reason: unknown): string {
  return reason instanceof WorkerError ? reason.message : "The render worker could not be read.";
}

/**
 * Read the worker and, when asked, one render.
 * @param deps - the host.
 * @param state - the project's state.
 * @param record - the render to report on, if any.
 * @returns the report; a worker that does not answer is `reachable: false` with a sentence, never a throw.
 */
async function statusReport(
  deps: BlenderDeps,
  state: ProjectState,
  record: string | undefined,
): Promise<StatusReport> {
  const timeoutMs = deps.statusMs ?? STATUS_TIMEOUT_MS;
  const [health, capabilities] = await Promise.allSettled([
    deps.worker.health({ timeoutMs }),
    deps.worker.capabilities({ timeoutMs }),
  ]);
  let worker: StatusReport["worker"];
  if (health.status === "fulfilled") {
    const backends = capabilities.status === "fulfilled" ? capabilities.value.backends : [];
    worker = {
      reachable: true,
      message: health.value.ok
        ? capabilities.status === "rejected"
          ? `The worker's capabilities could not be read: ${messageOf(capabilities.reason)}`
          : null
        : "The render worker answers but says it is not ready.",
      blender:
        health.value.blender ??
        (capabilities.status === "fulfilled" ? capabilities.value.blender : null),
      busy: health.value.busy,
      queued: health.value.queued,
      backends,
    };
  } else {
    worker = {
      reachable: false,
      message: messageOf(health.reason),
      blender: null,
      busy: null,
      queued: null,
      backends: [],
    };
  }
  const report: StatusReport = {
    worker,
    limits: {
      long_side: BLENDER_LIMITS.longSide,
      short_side: BLENDER_LIMITS.shortSide,
      frames: BLENDER_LIMITS.frames,
      png_frames: BLENDER_LIMITS.pngFrames,
      samples: BLENDER_LIMITS.maxSamples,
      files: BLENDER_LIMITS.files,
      file_bytes: BLENDER_LIMITS.fileBytes,
      job_seconds: BLENDER_LIMITS.jobSeconds,
    },
    agent_run: state.components.blender?.settings.agent_run === true,
  };
  if (record !== undefined) {
    const found = requireRender(state, record);
    const running = deps.registry.get(found.id);
    const last = running?.last ?? null;
    const progress: RenderProgress = {
      record: found.id,
      status: found.status,
      job:
        last === null
          ? null
          : {
              state: last.state,
              frame: last.frame,
              frame_start: last.frameStart,
              frame_end: last.frameEnd,
            },
      outputs: found.outputs,
    };
    report.render = progress;
  }
  return report;
}
