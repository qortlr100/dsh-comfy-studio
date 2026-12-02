/**
 * All 25 operations of `@cs/timeline`: 24 history-recorded timeline, clip, sound, track, mute, volume, and subtitle
 * edits plus background `timeline.export` (`@cs/ffmpeg`).
 *
 * Follows DreamVerse `@dv/timeline/src/index.ts` (MIT, commit ec0ac62760) with `subtitles`, `inputs.clip` support on
 * `clip_add`/`clip_replace`, `timeline.delete` set to `agent: "propose"`, and `deriveInputs` lineage tracking on
 * `timeline.export`.
 *
 * @module @cs/timeline/operations
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperationFailure, ProjectError, type OperationSpec } from "@cs/project";
import type {
  AssetFacts,
  AssetId,
  HistoryEntry,
  OperationResult,
  ProjectId,
  ProjectRecord,
  ProjectState,
  RecordInput,
  RecordInputRef,
  RunRequest,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { exportTimeline, type TimelineFfmpeg } from "./ffmpeg-export.ts";
import {
  addedClipCount,
  afterCall,
  CLIP_PLACING_OPERATIONS,
  clipLength,
  clipLengthProblem,
  clipProblem,
  laidOutStarts,
  namedTimeline,
  NEW_CLIP,
  OPERATIONS,
  overlapProblem,
  reportedClips,
  reportedSounds,
  soundLengthProblem,
} from "./reducer.ts";
import { formatSrt } from "./srt.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  MIN_VOLUME_DB,
  TIMELINE_COMPONENT,
  TIMELINE_OPERATIONS,
  type Clip,
  type ClipId,
  type SoundId,
  type Timeline,
  type TimelineSlice,
} from "./types.ts";

/** Dependencies supplied to {@link timelineOperations}. */
export interface TimelineOperationDeps {
  ffmpeg(): TimelineFfmpeg | undefined;
  hasAsset(asset: AssetId): boolean;
  facts(asset: AssetId, project?: ProjectId): AssetFacts;
  path(asset: AssetId, project?: ProjectId): string | null;
  read(asset: AssetId): Uint8Array;
  historyOf(project: ProjectId): HistoryEntry[];
}

const SOUND_PARAM = {
  sound: {
    type: "string",
    required: true,
    description: "The sound ID, such as sd2 (see `sounds` of timelines in cs_proj_state).",
  },
} as const;

const CLIP_PARAM = {
  clip: {
    type: "string",
    required: true,
    description: "The clip ID, such as cl3 (see `clips` of video_tracks in cs_proj_state).",
  },
} as const;

const VIDEO_TRACK_PARAM = {
  type: "integer",
  description:
    "The video track: 0 for the top track covering higher numbers (see `video_tracks` in cs_proj_state).",
} as const;

const LAYOUT_INPUTS: OperationSpec["inputs"] = {
  clip: {
    type: "video",
    many: true,
    description:
      "Video clips in order (asset IDs or `<record>#<output>`); pending renders stay placeholders until done.",
  },
};

const SINGLE_CLIP_INPUTS: OperationSpec["inputs"] = {
  clip: {
    type: "video",
    description:
      "One video asset ID or `<record>#<output>`; pending renders stay placeholder clips until done.",
  },
};

const LAYOUT_PARAMS = {
  assets: {
    type: "array",
    items: { type: "string" },
    description: "Video asset IDs in playback order (alternative to `clip` inputs).",
  },
} as const;

function emptySlice(): TimelineSlice {
  return { timelines: [] };
}

function sliceOf(state: ProjectState): TimelineSlice {
  return state.components.timeline ?? emptySlice();
}

function prefix(record: ProjectRecord): string {
  const id = namedTimeline(record.params);
  return id === null ? "" : `${id} `;
}

function shown(value: unknown): string {
  return typeof value === "number" || typeof value === "string" ? String(value) : "?";
}

function laidOutCount(record: ProjectRecord): number {
  return Array.isArray(record.params["assets"])
    ? record.params["assets"].length
    : record.inputs.length;
}

function firstClipOf(record: ProjectRecord): string {
  const id = reportedClips(record)[0];
  return id === undefined ? "" : `${id} `;
}

function muteTarget(record: ProjectRecord): string {
  return `${record.params["target"] === "video_track" ? "video" : "sound"} track ${shown(record.params["track"])}`;
}

function resolveRefAsset(state: ProjectState, ref: RecordInputRef): AssetId | null {
  if ("asset" in ref) return ref.asset;
  if ("record" in ref) {
    const producer = state.components.proj.records.find((entry) => entry.id === ref.record);
    return producer?.outputs[ref.output] ?? null;
  }
  return null;
}

function requestInputsAsRecordInputs(
  request: Pick<RunRequest, "inputs">,
  state: ProjectState,
): RecordInput[] {
  return request.inputs.map((input) => ({
    role: input.role,
    ref: input.ref,
    resolved_asset: resolveRefAsset(state, input.ref),
  }));
}

function targetTimeline(state: ProjectState, idParam: unknown): Timeline | undefined {
  const timelines = sliceOf(state).timelines;
  return typeof idParam === "string" && idParam !== ""
    ? timelines.find((candidate) => candidate.id === idParam)
    : timelines[0];
}

function requireProjectMediaAsset(
  deps: TimelineOperationDeps,
  state: ProjectState,
  asset: AssetId,
  expectedKind: "video" | "audio",
): void {
  if (!deps.hasAsset(asset)) {
    throw new ProjectError("unknown_asset", `Asset ${asset} does not exist.`);
  }
  if (state.components.asset !== undefined && !Object.hasOwn(state.components.asset.items, asset)) {
    throw new ProjectError("invalid_inputs", `Asset ${asset} is not in this project's library.`);
  }
  const owned =
    Object.hasOwn(state.components.proj.created_by, asset) ||
    deps.path(asset, state.project.id) !== null;
  if (!owned) {
    throw new ProjectError("invalid_inputs", `Asset ${asset} does not belong to this project.`);
  }
  const facts = deps.facts(asset, state.project.id);
  const expectedPrefix = `${expectedKind}/`;
  if (!facts.mime.toLowerCase().startsWith(expectedPrefix)) {
    throw new ProjectError(
      "invalid_inputs",
      `Asset ${asset} is ${facts.mime}, not ${expectedKind}.`,
    );
  }
}

function checkCallAssets(
  deps: TimelineOperationDeps,
  state: ProjectState,
  operation: string,
  params: Record<string, unknown>,
  inputs: readonly RecordInput[],
): void {
  if (operation === TIMELINE_OPERATIONS.create || operation === TIMELINE_OPERATIONS.update) {
    const rawAssets = params["assets"];
    if (Array.isArray(rawAssets)) {
      for (const raw of rawAssets) {
        if (typeof raw !== "string" || raw === "") {
          throw new ProjectError("invalid_params", "`assets` entries must be non-empty strings.");
        }
        requireProjectMediaAsset(deps, state, brandString<AssetId>(raw), "video");
      }
      return;
    }
    for (const input of inputs) {
      if (input.role === "clip" && input.resolved_asset !== null) {
        requireProjectMediaAsset(deps, state, input.resolved_asset, "video");
      }
    }
    return;
  }

  if (operation === TIMELINE_OPERATIONS.clipAdd || operation === TIMELINE_OPERATIONS.clipReplace) {
    const rawAsset = params["asset"];
    if (typeof rawAsset === "string" && rawAsset !== "") {
      requireProjectMediaAsset(deps, state, brandString<AssetId>(rawAsset), "video");
      return;
    }
    const clipInput = inputs.find((input) => input.role === "clip");
    if (clipInput !== undefined && clipInput.resolved_asset !== null) {
      requireProjectMediaAsset(deps, state, clipInput.resolved_asset, "video");
    }
    return;
  }

  if (operation === TIMELINE_OPERATIONS.soundAdd) {
    const rawAsset = params["asset"];
    if (typeof rawAsset === "string" && rawAsset !== "") {
      requireProjectMediaAsset(deps, state, brandString<AssetId>(rawAsset), "audio");
    }
  }
}

function checkExportParams(params: Record<string, unknown>, state: ProjectState): Timeline {
  const timeline = targetTimeline(state, params["timeline"]);
  if (timeline === undefined) {
    throw new ProjectError(
      "invalid_params",
      typeof params["timeline"] === "string"
        ? `Unknown timeline "${params["timeline"]}".`
        : "The project has no timeline to export.",
    );
  }
  if (timeline.clips.length === 0) {
    throw new ProjectError("invalid_params", `Timeline ${timeline.id} has no clips to export.`);
  }
  const waiting = timeline.clips.filter((clip) => clip.asset === null).map((clip) => clip.id);
  if (waiting.length > 0) {
    throw new ProjectError(
      "input_not_ready",
      waiting.length === 1
        ? `Clip ${waiting[0] ?? ""} of timeline ${timeline.id} is not ready yet.`
        : `Clips ${waiting.join(", ")} of timeline ${timeline.id} are not ready yet.`,
    );
  }
  for (const dimensionKey of ["width", "height"] as const) {
    const raw = params[dimensionKey];
    if (raw !== undefined) {
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 2) {
        throw new ProjectError("invalid_params", `${dimensionKey} must be an integer >= 2.`);
      }
    }
  }
  if (params["fps"] !== undefined) {
    const rawFps = params["fps"];
    if (typeof rawFps !== "number" || !Number.isFinite(rawFps) || rawFps <= 0 || rawFps > 120) {
      throw new ProjectError("invalid_params", "fps must be a number in (0, 120].");
    }
  }
  if (params["burn_subtitles"] !== undefined && typeof params["burn_subtitles"] !== "boolean") {
    throw new ProjectError("invalid_params", "burn_subtitles must be true or false.");
  }
  return timeline;
}

class TimelineIdAllocator {
  private readonly deps: TimelineOperationDeps;
  private readonly assignedClips = new Map<ProjectId, number>();
  private readonly assignedSounds = new Map<ProjectId, number>();

  constructor(deps: TimelineOperationDeps) {
    this.deps = deps;
  }

  clips(project: ProjectId, count: number): ClipId[] {
    let highest = this.assignedClips.get(project) ?? 0;
    for (const entry of this.deps.historyOf(project)) {
      for (const id of reportedClips(entry.record)) {
        highest = Math.max(highest, Number(/^cl(\d+)$/.exec(id)?.[1] ?? 0));
      }
    }
    const ids = Array.from({ length: count }, (_, index) =>
      brandString<ClipId>(`cl${String(highest + index + 1)}`),
    );
    this.assignedClips.set(project, highest + count);
    return ids;
  }

  sound(project: ProjectId): SoundId {
    let highest = this.assignedSounds.get(project) ?? 0;
    for (const entry of this.deps.historyOf(project)) {
      for (const id of reportedSounds(entry.record)) {
        highest = Math.max(highest, Number(/^sd(\d+)$/.exec(id)?.[1] ?? 0));
      }
    }
    this.assignedSounds.set(project, highest + 1);
    return brandString<SoundId>(`sd${String(highest + 1)}`);
  }
}

function durationResolver(
  deps: TimelineOperationDeps,
  project: ProjectId,
): (asset: AssetId) => number | null {
  return (asset) => {
    if (!deps.hasAsset(asset)) return null;
    try {
      return deps.facts(asset, project).duration_sec ?? null;
    } catch {
      return null;
    }
  };
}

function validateAndCheckOverlap(
  deps: TimelineOperationDeps,
  state: ProjectState,
  operation: string,
  params: Record<string, unknown>,
  inputs: readonly RecordInput[],
): void {
  const slice = sliceOf(state);
  const call = { operation, params, inputs: [...inputs] };
  const problem = clipProblem(slice, call);
  if (problem !== null) {
    throw new ProjectError("invalid_params", problem);
  }
  const durationOf = durationResolver(deps, state.project.id);
  const lengthErr =
    operation === OPERATIONS.soundSplit || operation === OPERATIONS.soundTrim
      ? soundLengthProblem(slice, call, durationOf)
      : operation === OPERATIONS.clipSplit || operation === OPERATIONS.clipTrim
        ? clipLengthProblem(slice, call, durationOf)
        : null;
  if (lengthErr !== null) {
    throw new ProjectError("invalid_params", lengthErr);
  }
  checkCallAssets(deps, state, operation, params, inputs);

  if (CLIP_PLACING_OPERATIONS.has(operation)) {
    const changed =
      operation === OPERATIONS.clipAdd ? NEW_CLIP : brandString<ClipId>(String(params["clip"]));
    const after = afterCall(slice, { ...call, operation, report: { clips: [NEW_CLIP] } });
    const afterTimeline = after.timelines.find((entry) =>
      entry.clips.some((clip) => clip.id === changed),
    );
    if (afterTimeline === undefined) {
      throw new ProjectError("invalid_params", `Clip ${changed} does not exist.`);
    }
    const beforeTimeline = slice.timelines.find((entry) => entry.id === afterTimeline.id);
    if (beforeTimeline === undefined) {
      throw new ProjectError("invalid_params", `Timeline ${afterTimeline.id} does not exist.`);
    }
    const records = state.components.proj.records;
    const lengthOf = (clip: Clip): number => clipLength(clip, durationOf, records);
    const overlap = overlapProblem(beforeTimeline, afterTimeline, lengthOf, changed);
    if (overlap !== null) {
      throw new ProjectError("invalid_params", overlap);
    }
  }
}

function editSpec(
  deps: TimelineOperationDeps,
  allocator: TimelineIdAllocator,
  spec: Pick<OperationSpec, "name" | "description" | "params" | "summarize" | "label"> &
    Partial<Pick<OperationSpec, "inputs" | "pendingInputRoles" | "agent" | "version">>,
): OperationSpec {
  return {
    inputs: {},
    version: "3",
    ...spec,
    component: TIMELINE_COMPONENT,
    outputs: [],
    deterministic: false,
    resource: "none",
    precondition(request, state) {
      const inputs = requestInputsAsRecordInputs(request, state);
      validateAndCheckOverlap(deps, state, request.operation, request.params, inputs);
      return Promise.resolve();
    },
    execute(context): Promise<OperationResult> {
      const operation = context.record?.operation ?? "";
      validateAndCheckOverlap(deps, context.state, operation, context.params, context.inputs);
      if (operation === OPERATIONS.soundAdd || operation === OPERATIONS.soundSplit) {
        return Promise.resolve({
          outputs: [],
          report: { sounds: [allocator.sound(context.project)] },
        });
      }
      const count = addedClipCount({ operation, params: context.params, inputs: context.inputs });
      if (count === 0) return Promise.resolve({ outputs: [] });
      const durationOf = durationResolver(deps, context.project);
      const records = context.state.components.proj.records;
      const clips = allocator.clips(context.project, count);
      const laysOut = operation === OPERATIONS.create || operation === OPERATIONS.update;
      return Promise.resolve({
        outputs: [],
        report: laysOut
          ? {
              clips,
              starts: laidOutStarts(
                { operation, params: context.params, inputs: context.inputs },
                durationOf,
                records,
              ),
            }
          : { clips },
      });
    },
  };
}

function materializeAssetPath(
  deps: TimelineOperationDeps,
  project: ProjectId,
  asset: AssetId,
  scratchDir: string,
  staged: Map<AssetId, string>,
): string {
  const existing = staged.get(asset);
  if (existing !== undefined) return existing;
  const local = deps.path(asset, project) ?? deps.path(asset);
  if (local !== null) {
    staged.set(asset, local);
    return local;
  }
  const dest = join(scratchDir, `input-${asset.slice(0, 16)}`);
  writeFileSync(dest, deps.read(asset));
  staged.set(asset, dest);
  return dest;
}

/**
 * Create all 25 `@cs/timeline` operation specs.
 */
export function timelineOperations(deps: TimelineOperationDeps): OperationSpec[] {
  const allocator = new TimelineIdAllocator(deps);

  const edits: OperationSpec[] = [
    editSpec(deps, allocator, {
      name: OPERATIONS.create,
      label: OPERATION_LABELS.create,
      description:
        "Create a timeline with video clips placed sequentially on track 0 from 0s. Pass `timeline` ID (t2, t3, ...) " +
        "and `name` (defaults to `t1`). Pass either `assets` IDs or `clip` inputs (`<record>#<output>`); an empty list creates an empty timeline.",
      inputs: LAYOUT_INPUTS,
      pendingInputRoles: ["clip"],
      params: {
        timeline: {
          type: "string",
          description: "Timeline ID to create, e.g. t2. Defaults to t1.",
        },
        name: { type: "string", description: "Display title such as EP01." },
        ...LAYOUT_PARAMS,
      },
      summarize: (record) => `${prefix(record)}timeline of ${String(laidOutCount(record))} clips`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.update,
      label: OPERATION_LABELS.update,
      description:
        "Replace all clips on video track 0 of an existing timeline sequentially from 0s while keeping its name, subtitles, sound tracks, and lower video tracks.",
      inputs: LAYOUT_INPUTS,
      pendingInputRoles: ["clip"],
      params: {
        timeline: {
          type: "string",
          required: true,
          description: "Timeline ID to update, e.g. t1.",
        },
        ...LAYOUT_PARAMS,
      },
      summarize: (record) =>
        `${prefix(record)}timeline updated (${String(laidOutCount(record))} clips)`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.rename,
      label: OPERATION_LABELS.rename,
      version: "1",
      description: "Change the display name of an existing timeline.",
      params: {
        timeline: {
          type: "string",
          required: true,
          description: "Timeline ID to rename, e.g. t1.",
        },
        name: { type: "string", required: true, description: "New timeline name." },
      },
      summarize: (record) => `${prefix(record)}renamed to ${shown(record.params["name"])}`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.delete,
      label: OPERATION_LABELS.delete,
      version: "1",
      agent: "propose",
      description:
        "Delete an entire timeline from the project (clip and sound assets remain in the library). Agent calls become proposals requiring user confirmation.",
      params: {
        timeline: {
          type: "string",
          required: true,
          description: "Timeline ID to delete, e.g. t2.",
        },
      },
      summarize: (record) => `${prefix(record)}deleted`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipAdd,
      label: OPERATION_LABELS.clipAdd,
      description:
        "Add one video clip (via `asset` param or one `clip` input `<record>#<output>`) to a video track at `start_sec`. " +
        "Lower track numbers cover higher tracks; track 0 is topmost. Refuses overlaps on the same track.",
      inputs: SINGLE_CLIP_INPUTS,
      pendingInputRoles: ["clip"],
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        asset: {
          type: "string",
          description: "Video asset ID (alternative to passing one `clip` input).",
        },
        track: { ...VIDEO_TRACK_PARAM, required: true },
        start_sec: {
          type: "number",
          required: true,
          description: "Timeline start time >= 0 seconds.",
        },
      },
      summarize: (record) =>
        `${prefix(record)}clip ${firstClipOf(record)}added to video track ${shown(record.params["track"])} at ${shown(record.params["start_sec"])}s`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipMove,
      label: OPERATION_LABELS.clipMove,
      description:
        "Move an existing clip to another `start_sec` and optionally another `track`. Other clips keep their positions; overlaps on the target track are refused.",
      params: {
        ...CLIP_PARAM,
        start_sec: {
          type: "number",
          required: true,
          description: "Timeline start time >= 0 seconds.",
        },
        track: {
          ...VIDEO_TRACK_PARAM,
          description: `${VIDEO_TRACK_PARAM.description} Defaults to the clip's current track.`,
        },
      },
      summarize: (record) =>
        `clip ${shown(record.params["clip"])} moved to ${shown(record.params["start_sec"])}s${
          record.params["track"] === undefined
            ? ""
            : ` on video track ${shown(record.params["track"])}`
        }`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipRemove,
      label: OPERATION_LABELS.clipRemove,
      agent: "propose",
      description:
        "Remove a clip from its timeline while leaving other clips at their times (leaving a gap). The underlying asset stays in the project. Agent calls become proposals requiring user confirmation.",
      params: { ...CLIP_PARAM },
      summarize: (record) => `clip ${shown(record.params["clip"])} removed`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipSplit,
      label: OPERATION_LABELS.clipSplit,
      description:
        "Split one clip into two adjacent clips at `at_sec` inside its source asset (between its in and out points). " +
        "The first keeps the clip ID and the second gets a new clip ID.",
      params: {
        ...CLIP_PARAM,
        at_sec: {
          type: "number",
          required: true,
          description: "Split offset in seconds inside the clip's source asset.",
        },
      },
      summarize: (record) =>
        `clip ${shown(record.params["clip"])} split at ${shown(record.params["at_sec"])}s`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipTrim,
      label: OPERATION_LABELS.clipTrim,
      description:
        "Set `in_sec` and `out_sec` points (seconds inside the source asset) for a clip without creating a new file. " +
        "Adjusting `in_sec` shifts `start_sec` by the same delta so downstream cut timing aligns; overlaps are refused.",
      params: {
        ...CLIP_PARAM,
        in_sec: { type: "number", description: "Source start offset in seconds (omit for start)." },
        out_sec: { type: "number", description: "Source end offset in seconds (omit for end)." },
      },
      summarize: (record) => `clip ${shown(record.params["clip"])} trimmed`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.clipReplace,
      label: OPERATION_LABELS.clipReplace,
      description:
        "Replace a clip's video source (`asset` param or one `clip` input) while keeping its clip ID, track, and start time (in/out points reset). Overlaps are refused.",
      inputs: SINGLE_CLIP_INPUTS,
      pendingInputRoles: ["clip"],
      params: {
        ...CLIP_PARAM,
        asset: {
          type: "string",
          description: "Replacement video asset ID (alternative to passing one `clip` input).",
        },
      },
      summarize: (record) => `clip ${shown(record.params["clip"])} replaced`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundAdd,
      label: OPERATION_LABELS.soundAdd,
      version: "1",
      description:
        "Add an audio asset (dialogue, SFX, or BGM) to a sound track starting at `start_sec` seconds. Overlaps are allowed and the sound gets a new `sd<n>` ID.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        asset: { type: "string", required: true, description: "Audio asset ID." },
        start_sec: {
          type: "number",
          required: true,
          description: "Timeline start time >= 0 seconds.",
        },
        track: {
          type: "integer",
          description: "Sound track index >= 0 (default 0; see `sound_tracks` in cs_proj_state).",
        },
      },
      summarize: (record) =>
        `${prefix(record)}sound ${reportedSounds(record)[0] ?? ""} added at ${shown(record.params["start_sec"])}s`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundRemove,
      label: OPERATION_LABELS.soundRemove,
      version: "1",
      agent: "propose",
      description:
        "Remove a sound clip from its timeline. The underlying audio asset remains in the project. Agent calls become proposals requiring user confirmation.",
      params: { ...SOUND_PARAM },
      summarize: (record) => `sound ${shown(record.params["sound"])} removed`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundSplit,
      label: OPERATION_LABELS.soundSplit,
      version: "1",
      description:
        "Split a sound clip into two at `at_sec` seconds inside its audio asset. The first part keeps its ID and the second gets a new `sd<n>` ID.",
      params: {
        ...SOUND_PARAM,
        at_sec: {
          type: "number",
          required: true,
          description: "Split offset in seconds inside the sound's audio asset.",
        },
      },
      summarize: (record) =>
        `sound ${shown(record.params["sound"])} split at ${shown(record.params["at_sec"])}s`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundMove,
      label: OPERATION_LABELS.soundMove,
      version: "1",
      description:
        "Move a sound clip to a new `start_sec` and optionally to another sound `track`. Sounds on the same track may overlap.",
      params: {
        ...SOUND_PARAM,
        start_sec: {
          type: "number",
          required: true,
          description: "Timeline start time >= 0 seconds.",
        },
        track: {
          type: "integer",
          description: "Target sound track index >= 0; omit to keep current track.",
        },
      },
      summarize: (record) =>
        `sound ${shown(record.params["sound"])} moved to ${shown(record.params["start_sec"])}s${
          record.params["track"] === undefined
            ? ""
            : ` on sound track ${shown(record.params["track"])}`
        }`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundTrim,
      label: OPERATION_LABELS.soundTrim,
      version: "1",
      description:
        "Set `in_sec` and `out_sec` trim points inside a sound's audio asset. Moving `in_sec` shifts `start_sec` by the same delta.",
      params: {
        ...SOUND_PARAM,
        in_sec: { type: "number", description: "Source start offset in seconds (omit for start)." },
        out_sec: { type: "number", description: "Source end offset in seconds (omit for end)." },
      },
      summarize: (record) => `sound ${shown(record.params["sound"])} trimmed`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundTrackRemove,
      label: OPERATION_LABELS.soundTrackRemove,
      version: "1",
      agent: "propose",
      description:
        "Delete an entire sound track with its sounds; subsequent sound tracks shift up by one index. Audio assets stay in the project. Agent calls become proposals requiring user confirmation.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        track: { type: "integer", required: true, description: "Sound track index >= 0." },
      },
      summarize: (record) =>
        `${prefix(record)}sound track ${shown(record.params["track"])} deleted`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.soundTrackRename,
      label: OPERATION_LABELS.soundTrackRename,
      version: "1",
      description:
        "Rename a sound track (e.g. Dialogue, BGM, SFX) or pass an empty string to clear its name.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        track: { type: "integer", required: true, description: "Sound track index >= 0." },
        name: {
          type: "string",
          required: true,
          description: "Track label, e.g. Narration or BGM.",
        },
      },
      summarize: (record) =>
        `${prefix(record)}sound track ${shown(record.params["track"])} renamed to ${shown(record.params["name"])}`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.mute,
      label: OPERATION_LABELS.mute,
      version: "3",
      description:
        "Mute or unmute one `video_track` (embedded clip audio) or `sound` track on a timeline; muted tracks are omitted during export.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        target: {
          type: "string",
          enum: ["video_track", "sound"],
          required: true,
          description: "`video_track` or `sound`.",
        },
        track: { type: "integer", required: true, description: "Zero-based track index." },
        muted: { type: "boolean", required: true, description: "true mutes, false unmutes." },
      },
      summarize: (record) =>
        `${prefix(record)}${muteTarget(record)} ${record.params["muted"] === true ? "muted" : "unmuted"}`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.volume,
      label: OPERATION_LABELS.volume,
      version: "1",
      description: `Set gain in dB (${String(MIN_VOLUME_DB)} to 0) on a video track or sound track. Use -18 to -12 dB to duck BGM under dialogue; use cs_timeline_mute to silence completely.`,
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        target: {
          type: "string",
          enum: ["video_track", "sound"],
          required: true,
          description: "`video_track` or `sound`.",
        },
        track: { type: "integer", required: true, description: "Zero-based track index." },
        volume_db: {
          type: "number",
          required: true,
          description: `Track gain from ${String(MIN_VOLUME_DB)} to 0 dB (0 = original level).`,
        },
      },
      summarize: (record) =>
        `${prefix(record)}${muteTarget(record)} volume ${shown(record.params["volume_db"])} dB`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.trackAdd,
      label: OPERATION_LABELS.trackAdd,
      version: "1",
      description:
        "Append an empty video or sound track to a timeline. Only needed for creating an empty track ahead of placing clips.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        kind: {
          type: "string",
          required: true,
          enum: ["video", "sound"],
          description: "`video` or `sound`.",
        },
      },
      summarize: (record) => `${prefix(record)}${shown(record.params["kind"])} track added`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.videoTrackRemove,
      label: OPERATION_LABELS.videoTrackRemove,
      version: "2",
      agent: "propose",
      description:
        "Delete one video track and all its clips; higher track numbers shift up by one index. Assets remain in the project. Agent calls become proposals requiring user confirmation.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        track: { ...VIDEO_TRACK_PARAM, required: true },
      },
      summarize: (record) =>
        `${prefix(record)}video track ${shown(record.params["track"])} deleted`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.videoTrackMove,
      label: OPERATION_LABELS.videoTrackMove,
      version: "2",
      description:
        "Move a video track with its clips, mute state, and volume to index `to` (`0` = topmost layer covering all higher numbers).",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        track: { ...VIDEO_TRACK_PARAM, required: true },
        to: {
          ...VIDEO_TRACK_PARAM,
          required: true,
          description: "Destination zero-based video track index.",
        },
      },
      summarize: (record) =>
        `${prefix(record)}video track ${shown(record.params["track"])} moved to ${shown(record.params["to"])}`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.subtitleSet,
      label: OPERATION_LABELS.subtitleSet,
      version: "1",
      description:
        "Set timed subtitle cues (`speaker`, `text`, `start_sec`, `end_sec`) on a timeline, sorted chronologically. Replaces any existing subtitle cues on that timeline.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
        subtitles: {
          type: "array",
          required: true,
          description: "Ordered subtitle cues (speaker, text, start_sec, end_sec > start_sec).",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              speaker: {
                type: "string",
                description: "Optional speaker name (can be empty string).",
              },
              text: { type: "string", required: true, description: "Non-empty subtitle text." },
              start_sec: {
                type: "number",
                required: true,
                description: "Start time >= 0 seconds.",
              },
              end_sec: {
                type: "number",
                required: true,
                description: "End time > start_sec seconds.",
              },
            },
          },
        },
      },
      summarize: (record) =>
        `${prefix(record)}subtitles set (${String(Array.isArray(record.params["subtitles"]) ? record.params["subtitles"].length : 0)})`,
    }),
    editSpec(deps, allocator, {
      name: OPERATIONS.subtitleClear,
      label: OPERATION_LABELS.subtitleClear,
      version: "1",
      description: "Clear all subtitle cues from a timeline.",
      params: {
        timeline: { type: "string", required: true, description: "Timeline ID, e.g. t1." },
      },
      summarize: (record) => `${prefix(record)}subtitles cleared`,
    }),
  ];

  const exportSpec: OperationSpec = {
    component: TIMELINE_COMPONENT,
    version: "1",
    name: TIMELINE_OPERATIONS.export,
    label: OPERATION_LABELS.export,
    description:
      "Render a timeline into an H.264/AAC MP4 episode (normalizing mixed video resolutions, layering track 0 on top, " +
      "ducking lower clip audio, mixing sound tracks with mute/dB gain, and outputting `.srt` subtitles when present). Wait for completion with cs_proj_wait.",
    inputs: {
      source: {
        type: "any",
        many: true,
        description: "Derived clip and sound assets included in the exported timeline.",
      },
    },
    deriveInputs(params, state) {
      const timeline = targetTimeline(state, params["timeline"]);
      if (timeline === undefined) return [];
      const seenKeys = new Set<string>();
      const refs: Array<{ role: string; ref: RecordInputRef }> = [];
      const pushRef = (key: string, ref: RecordInputRef): void => {
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        refs.push({ role: "source", ref });
      };
      for (const clip of timeline.clips) {
        if (clip.source !== null) {
          pushRef(`rec:${clip.source.record}:${String(clip.source.output)}`, {
            record: clip.source.record,
            output: clip.source.output,
          });
        } else if (clip.asset !== null) {
          pushRef(`asset:${clip.asset}`, { asset: clip.asset });
        }
      }
      for (const sound of timeline.sounds) {
        if (!timeline.muted_sound_tracks.includes(sound.track)) {
          pushRef(`asset:${sound.asset}`, { asset: sound.asset });
        }
      }
      return refs;
    },
    params: {
      timeline: {
        type: "string",
        description: "Timeline ID to export, e.g. t1 (defaults to the first timeline).",
      },
      width: {
        type: "integer",
        description:
          "Target frame width >= 2 (rounded to even pixels; defaults to lead clip width).",
      },
      height: {
        type: "integer",
        description:
          "Target frame height >= 2 (rounded to even pixels; defaults to lead clip height).",
      },
      fps: {
        type: "number",
        description: "Target frame rate in (0, 120] (defaults to lead clip rate or 30).",
      },
      burn_subtitles: {
        type: "boolean",
        description:
          "Set true to burn subtitles onto the exported video frames in addition to the `.srt` output.",
      },
    },
    outputs: [
      { role: "video", type: "video" },
      { role: "subtitles", type: "text" },
    ],
    deterministic: false,
    resource: "cpu",
    background: true,
    agent: "run",
    summarize: (record) =>
      typeof record.params["timeline"] === "string"
        ? `exported timeline ${record.params["timeline"]}`
        : "exported the first timeline",
    precondition(request, state) {
      const timeline = checkExportParams(request.params, state);
      for (const clip of timeline.clips) {
        if (clip.asset !== null) requireProjectMediaAsset(deps, state, clip.asset, "video");
      }
      for (const sound of timeline.sounds) {
        if (!timeline.muted_sound_tracks.includes(sound.track)) {
          requireProjectMediaAsset(deps, state, sound.asset, "audio");
        }
      }
      return Promise.resolve();
    },
    async execute(context): Promise<OperationResult> {
      const timeline = checkExportParams(context.params, context.state);
      for (const clip of timeline.clips) {
        if (clip.asset !== null) {
          requireProjectMediaAsset(deps, context.state, clip.asset, "video");
        }
      }
      for (const sound of timeline.sounds) {
        if (!timeline.muted_sound_tracks.includes(sound.track)) {
          requireProjectMediaAsset(deps, context.state, sound.asset, "audio");
        }
      }

      const ffmpeg = deps.ffmpeg();
      if (ffmpeg === undefined || !(await ffmpeg.available())) {
        throw new OperationFailure(
          "ffmpeg_unavailable",
          "ffmpeg is required to export timelines, but no usable ffmpeg binary was found.",
        );
      }

      const staged = new Map<AssetId, string>();
      const durationOf = durationResolver(deps, context.project);
      const burnSubtitles = context.params["burn_subtitles"] === true;
      const width =
        typeof context.params["width"] === "number" ? context.params["width"] : undefined;
      const height =
        typeof context.params["height"] === "number" ? context.params["height"] : undefined;
      const fps = typeof context.params["fps"] === "number" ? context.params["fps"] : undefined;

      try {
        const rendered = await exportTimeline(
          {
            ffmpeg: () => ffmpeg,
            assetPath: (asset) =>
              materializeAssetPath(deps, context.project, asset, context.scratchDir, staged),
            durationOf,
            records: context.state.components.proj.records,
          },
          timeline,
          context.scratchDir,
          { width, height, fps, burnSubtitles, signal: context.signal },
        );

        const baseName = timeline.name.trim() !== "" ? timeline.name.trim() : timeline.id;
        const videoAsset = context.importAsset(
          { path: rendered.path },
          {
            mime: "video/mp4",
            name: `${baseName}.mp4`,
            durationSec: rendered.durationSec,
            width: rendered.width,
            height: rendered.height,
          },
        );
        const outputs: AssetId[] = [videoAsset];
        if (timeline.subtitles.length > 0) {
          const srtBytes = new TextEncoder().encode(formatSrt(timeline.subtitles));
          const srtAsset = context.importAsset(srtBytes, {
            mime: "text/srt",
            name: `${baseName}.srt`,
          });
          outputs.push(srtAsset);
        }

        return {
          outputs,
          report: {
            timeline: timeline.id,
            name: timeline.name,
            duration_sec: rendered.durationSec,
            width: rendered.width,
            height: rendered.height,
            subtitles_count: timeline.subtitles.length,
            burned_subtitles: burnSubtitles && timeline.subtitles.length > 0,
          },
        };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        throw error;
      }
    },
  };

  return [...edits, exportSpec];
}
