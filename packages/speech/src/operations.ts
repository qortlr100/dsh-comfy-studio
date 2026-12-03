/**
 * The three operations of `@cs/speech`: `speech.settings` (project opt-in for immediate agent synthesis),
 * `speech.voices` (read-only listing of registered `speech` catalog targets and voices), and `speech.synthesize`
 * (background dialogue synthesis on `csCatalog` `speech` entries, with character/document/retake lineage and pending
 * audio asset outputs).
 *
 * @module @cs/speech/operations
 */
import { mkdtemp } from "node:fs/promises";
import { extname, join } from "node:path";
import { NOT_QUEUED, RequestRejected, SPEECH_FORMATS } from "@cs/catalog";
import type { CatalogEntry, SpeechRequest, SpeechRunEvent } from "@cs/catalog/types";
import type {} from "@cs/character/types";
import type {} from "@cs/document/types";
import { OperationFailure, ProjectError } from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type {
  AssetId,
  AssetStore,
  ProjectState,
  RecordId,
  RecordStatus,
  RunRequest,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import { OPERATION_LABELS } from "./strings.ts";
import {
  SPEECH_COMPONENT,
  SPEECH_LIMITS,
  SPEECH_OPERATIONS,
  type SpeechSynthesizeParams,
  type SpeechSynthesizeReport,
  type SpeechTarget,
  type SpeechTargetEntry,
  type SpeechVoicesReport,
} from "./types.ts";

/** Host capabilities consumed by speech operations. */
export interface SpeechDeps {
  /** Select the requested `speech` entry or the sole registered `speech` entry. */
  entry(target: SpeechTarget | undefined): CatalogEntry<"speech">;
  /** Summarize all `speech` catalog entries with their facts or reachability problems. */
  targets(): Promise<SpeechTargetEntry[]>;
  /** Project asset store used for reference validation and catalog execution. */
  assets(): Pick<AssetStore, "get" | "read" | "path" | "has">;
  /** Resolve character ID or name to `{ id, version }` for lineage references. */
  characterVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve document ID or name to `{ id, version }` for lineage references. */
  documentVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
}

const BASE = {
  component: SPEECH_COMPONENT,
  version: "1",
  deterministic: false,
} as const;

const REF_AUDIO_ROLE = "reference_audio";
const RUN_FAILED = "run_failed";

const settingsSchema = zod.object({ agent_run: zod.boolean() }).strict();
const targetSchema = zod.strictObject({
  provider: zod.string().min(1),
  target: zod.string().min(1),
});
const synthParamsSchema = zod
  .object({
    text: zod.string(),
    voice: zod.string(),
    speed: zod.number().finite().positive().optional(),
    format: zod.enum(SPEECH_FORMATS).optional(),
    label: zod.string().optional(),
    target: targetSchema.optional(),
    characters: zod.array(zod.string().min(1)).optional(),
    source_docs: zod.array(zod.string().min(1)).optional(),
    retake_of: zod.string().min(1).optional(),
    replace: zod.boolean().optional(),
  })
  .strict();

function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseSynthParams(raw: Record<string, unknown>): SpeechSynthesizeParams {
  const parsed = synthParamsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
    throw new ProjectError("invalid_params", `The speech parameters are not valid${where}.`);
  }
  const data = parsed.data;
  const text = data.text.trim();
  if (text === "") throw new ProjectError("invalid_params", "`text` must not be empty.");
  if (Array.from(data.text).length > SPEECH_LIMITS.textChars) {
    throw new ProjectError(
      "invalid_params",
      `\`text\` must be at most ${String(SPEECH_LIMITS.textChars)} characters.`,
    );
  }
  const voice = data.voice.trim();
  if (voice === "" || hasControlChar(voice)) {
    throw new ProjectError("invalid_params", "`voice` must be one non-empty line.");
  }
  if (Array.from(voice).length > SPEECH_LIMITS.voiceChars) {
    throw new ProjectError(
      "invalid_params",
      `\`voice\` must be at most ${String(SPEECH_LIMITS.voiceChars)} characters.`,
    );
  }
  let label: string | undefined;
  if (data.label !== undefined) {
    const trimmed = data.label.trim();
    if (trimmed !== "") {
      if (hasControlChar(trimmed)) {
        throw new ProjectError("invalid_params", "`label` must be one line.");
      }
      if (Array.from(trimmed).length > SPEECH_LIMITS.labelChars) {
        throw new ProjectError(
          "invalid_params",
          `\`label\` must be at most ${String(SPEECH_LIMITS.labelChars)} characters.`,
        );
      }
      label = trimmed;
    }
  }
  const characters = data.characters ?? [];
  const sourceDocs = data.source_docs ?? [];
  if (characters.length + sourceDocs.length > SPEECH_LIMITS.lineageRefs) {
    throw new ProjectError(
      "invalid_params",
      `Give at most ${String(SPEECH_LIMITS.lineageRefs)} \`characters\` and \`source_docs\` lineage references combined.`,
    );
  }
  if (data.replace === true && data.retake_of === undefined) {
    throw new ProjectError("invalid_params", "`replace: true` requires `retake_of`.");
  }
  return {
    text: data.text,
    voice,
    speed: data.speed,
    format: data.format,
    label,
    target: data.target,
    characters: data.characters,
    source_docs: data.source_docs,
    retake_of: data.retake_of === undefined ? undefined : brandString<RecordId>(data.retake_of),
    replace: data.replace,
  };
}

function appendDerivedRefs(
  derived: RunRequest["inputs"],
  items: readonly string[],
  resolve:
    ((state: ProjectState, idOrName: string) => { id: RecordId; version: number }) | undefined,
  missingMessage: string,
  state: ProjectState,
  makeRef: (id: RecordId, version: number) => RunRequest["inputs"][number]["ref"],
): void {
  for (const idOrName of items) {
    if (resolve === undefined) throw new ProjectError("invalid_params", missingMessage);
    const resolved = resolve(state, idOrName);
    derived.push({ role: "reference", ref: makeRef(resolved.id, resolved.version) });
  }
}

function isInAssetSlice(state: ProjectState, asset: AssetId): boolean {
  const slice: unknown = Reflect.get(state.components, "asset");
  if (typeof slice !== "object" || slice === null) return true;
  const items: unknown = Reflect.get(slice, "items");
  if (typeof items !== "object" || items === null) return true;
  return Object.hasOwn(items, asset);
}

function verifyReferenceAudioAsset(
  deps: Pick<SpeechDeps, "assets">,
  state: ProjectState,
  asset: AssetId,
  fail: (message: string) => Error,
): void {
  const store = deps.assets();
  if (!store.has(asset)) {
    throw fail(`Audio asset ${String(asset).slice(0, 8)} does not exist.`);
  }
  if (!isInAssetSlice(state, asset)) {
    throw fail("That audio asset is not in this project's asset library.");
  }
  const owned =
    Object.hasOwn(state.components.proj.created_by, asset) ||
    (store.path?.(asset, state.project.id) ?? null) !== null;
  if (!owned) {
    throw fail("That audio asset does not belong to this project.");
  }
  const facts = store.get(asset);
  if (!facts.mime.toLowerCase().startsWith("audio/")) {
    throw fail(`Input \`${REF_AUDIO_ROLE}\` is ${facts.mime}, not audio.`);
  }
}

function checkPreconditionReferenceAudio(
  request: RunRequest,
  state: ProjectState,
  deps: Pick<SpeechDeps, "assets">,
): boolean {
  const refs = request.inputs.filter((input) => input.role === REF_AUDIO_ROLE);
  if (refs.length === 0) return false;
  if (refs.length > 1) {
    throw new ProjectError("invalid_inputs", `Give at most one \`${REF_AUDIO_ROLE}\` input.`);
  }
  const only = refs[0];
  if (only === undefined) return false;
  const ref = only.ref;
  if ("asset" in ref) {
    verifyReferenceAudioAsset(deps, state, ref.asset, (m) => new ProjectError("invalid_inputs", m));
    return true;
  }
  if ("record" in ref) {
    const producer = state.components.proj.records.find((record) => record.id === ref.record);
    if (producer === undefined) {
      throw new ProjectError(
        "invalid_inputs",
        `Input \`${REF_AUDIO_ROLE}\` names a step outside the current history.`,
      );
    }
    if (producer.status === "pending" || producer.status === "running") {
      return true;
    }
    const output = producer.outputs[ref.output];
    if (output === undefined) {
      throw new ProjectError(
        "invalid_inputs",
        `Input \`${REF_AUDIO_ROLE}\` names a missing output of step ${String(ref.record)}.`,
      );
    }
    verifyReferenceAudioAsset(deps, state, output, (m) => new ProjectError("invalid_inputs", m));
    return true;
  }
  throw new ProjectError(
    "invalid_inputs",
    `Input \`${REF_AUDIO_ROLE}\` must name an audio asset ID or <record>#<n>.`,
  );
}

function sanitizeOutputName(
  label: string | undefined,
  voice: string,
  providerFileName: string,
  index: number,
  total: number,
): string {
  const rawExt = extname(providerFileName);
  const ext = rawExt !== "" ? rawExt : ".wav";
  const stripped = Array.from(label ?? `speech-${voice}`, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f || '\\/:*?"<>|'.includes(ch) ? "-" : ch;
  }).join("");
  const stemBase = stripped.replace(/\s+/g, " ").trim();
  const stem = stemBase === "" ? "speech" : stemBase;
  const suffix = total > 1 ? `-${String(index + 1)}` : "";
  return `${stem}${suffix}${ext}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unfinished(status: RecordStatus): boolean {
  return status === "pending" || status === "running";
}

function summarizeLabel(params: Record<string, unknown>): { label: string; voice: string } {
  const rawLabel = typeof params["label"] === "string" ? params["label"].trim() : "";
  const rawVoice = typeof params["voice"] === "string" ? params["voice"].trim() : "";
  return {
    label: rawLabel !== "" ? rawLabel : rawVoice !== "" ? rawVoice : "speech",
    voice: rawVoice,
  };
}

/**
 * Operations that stay registered regardless of whether a speech catalog entry is active (`speech.settings`).
 */
export function speechSettingsOperations(): OperationSpec[] {
  const settings: OperationSpec = {
    ...BASE,
    name: SPEECH_OPERATIONS.settings,
    label: OPERATION_LABELS.settings,
    description:
      "Allow or disallow an agent to run speech syntheses at once without waiting for the user to accept a proposal. " +
      "Only the user changes this in the app; agents have no tool for it.",
    params: {
      agent_run: {
        type: "boolean",
        required: true,
        description:
          "True to run agent speech syntheses at once, false (default) to propose them first.",
      },
    },
    inputs: {},
    outputs: [],
    deterministic: true,
    resource: "none",
    agent: "none",
    outsideHistory: true,
    summarize: (record) =>
      record.params["agent_run"] === true
        ? "allowed agent to synthesize speech at once"
        : "required approval for agent speech synthesis",
    precondition(request) {
      const parsed = settingsSchema.safeParse(request.params);
      if (!parsed.success) {
        throw new ProjectError("invalid_params", "`agent_run` must be a boolean.");
      }
      return Promise.resolve();
    },
    execute(context) {
      const parsed = settingsSchema.safeParse(context.params);
      if (!parsed.success) {
        throw new ProjectError("invalid_params", "`agent_run` must be a boolean.");
      }
      return Promise.resolve({ outputs: [], report: { agent_run: parsed.data.agent_run } });
    },
  };
  return [settings];
}

/**
 * Operations exposed only while `csCatalog` serves at least one `speech` entry (`speech.voices`, `speech.synthesize`).
 * @param deps - catalog, asset, and entity lookup dependencies.
 * @returns `[voices, synthesize]`.
 */
export function speechCatalogOperations(deps: SpeechDeps): OperationSpec[] {
  const voices: OperationSpec = {
    ...BASE,
    name: SPEECH_OPERATIONS.voices,
    label: OPERATION_LABELS.voices,
    description:
      "List available TTS speech synthesis targets, models, voice IDs, output formats, and capabilities.",
    params: {},
    inputs: {},
    outputs: [],
    readOnly: true,
    resource: "none",
    isConcurrencySafe: () => true,
    summarize: (record) => {
      const targets = record.report?.["targets"];
      const count = Array.isArray(targets) ? targets.length : 0;
      return `listed ${String(count)} speech ${count === 1 ? "target" : "targets"}`;
    },
    async execute() {
      const report: SpeechVoicesReport = { targets: await deps.targets() };
      return { outputs: [], report: { ...report } };
    },
  };

  const synthesize: OperationSpec = {
    ...BASE,
    name: SPEECH_OPERATIONS.synthesize,
    label: OPERATION_LABELS.synthesize,
    description:
      "Synthesize spoken dialogue audio on a registered TTS server (`cs_speech_voices` lists voices and targets). " +
      "Queues in the background; wait with cs_proj_wait. Outputs enter the library as pending audio assets. " +
      "Optionally link speaking `characters`, `source_docs`, `reference_audio`, or `retake_of` (`replace: true` supersedes).",
    params: {
      text: { type: "string", required: true, description: "Spoken dialogue or narration text." },
      voice: {
        type: "string",
        required: true,
        description: "Voice ID from cs_speech_voices or character voice_hint.",
      },
      speed: {
        type: "number",
        description: "Optional speaking speed multiplier (e.g. 0.25 to 4).",
      },
      format: {
        type: "string",
        enum: [...SPEECH_FORMATS],
        description: "Output audio format (`wav` default).",
      },
      label: {
        type: "string",
        description: `Short label for this line, up to ${String(SPEECH_LIMITS.labelChars)} characters.`,
      },
      target: {
        type: "object",
        properties: {
          provider: { type: "string", required: true, description: "Speech provider ID." },
          target: { type: "string", required: true, description: "Speech target ID." },
        },
        additionalProperties: false,
        description: "Speech catalog target; omit when only one target exists.",
      },
      characters: {
        type: "array",
        items: { type: "string" },
        description: "Speaking character IDs or names recorded in lineage.",
      },
      source_docs: {
        type: "array",
        items: { type: "string" },
        description: "Source script/document IDs or names recorded in lineage.",
      },
      retake_of: {
        type: "string",
        description: "Earlier `speech.synthesize` record ID this retake builds on.",
      },
      replace: {
        type: "boolean",
        description:
          "When true with `retake_of`, supersedes that record so downstream turns stale.",
      },
    },
    inputs: {
      [REF_AUDIO_ROLE]: {
        type: "audio",
        description:
          "Optional single reference audio asset in this project for voice cloning targets.",
      },
      reference: {
        type: "any",
        description: "Lineage references (character or document versions) without media upload.",
        many: true,
        versioned: true,
      },
    },
    outputs: [{ role: "audio", type: "audio" }],
    basedOn(rawParams) {
      try {
        return parseSynthParams(rawParams).retake_of ?? null;
      } catch {
        return null;
      }
    },
    supersedes(rawParams) {
      try {
        const parsed = parseSynthParams(rawParams);
        return parsed.replace === true && parsed.retake_of !== undefined ? [parsed.retake_of] : [];
      } catch {
        return [];
      }
    },
    deriveInputs(rawParams, state) {
      const parsed = parseSynthParams(rawParams);
      const derived: RunRequest["inputs"] = [];
      appendDerivedRefs(
        derived,
        parsed.characters ?? [],
        deps.characterVersion,
        "Characters are not available in this project.",
        state,
        (id, version) => ({ character: id, version }),
      );
      appendDerivedRefs(
        derived,
        parsed.source_docs ?? [],
        deps.documentVersion,
        "Documents are not available in this project.",
        state,
        (id, version) => ({ document: id, version }),
      );
      return derived;
    },
    resource: "gpu",
    // Makes results: the call guards of the drama team (`@cs/roles`) read it.
    pipelineStage: "production",
    resourceKey(rawRequest, _state) {
      try {
        const parsed = parseSynthParams(rawRequest.params);
        const entry = deps.entry(parsed.target);
        return `gpu:${entry.provider}/${entry.target}`;
      } catch {
        return null;
      }
    },
    background: true,
    agent: (state) => (state.components.speech?.settings.agent_run === true ? "run" : "propose"),
    summarize(record) {
      const { label, voice } = summarizeLabel(record.params);
      if (unfinished(record.status)) return `queued speech "${label}"`;
      if (record.status === "cancelled") return `stopped speech "${label}" before finishing`;
      if (record.status !== "done") return `failed speech "${label}"`;
      const voicePart = voice === "" ? "" : ` (${voice})`;
      return `synthesized "${label}"${voicePart}: ${String(record.outputs.length)} audio ${record.outputs.length === 1 ? "asset" : "assets"}`;
    },
    async precondition(request, state) {
      const params = parseSynthParams(request.params);
      if (params.retake_of !== undefined) {
        const targetRecord = state.components.proj.records.find(
          (record) =>
            record.id === params.retake_of && record.operation === SPEECH_OPERATIONS.synthesize,
        );
        if (targetRecord === undefined) {
          throw new ProjectError(
            "invalid_params",
            `\`retake_of\` (${String(params.retake_of)}) is not a speech synthesis record of this project.`,
          );
        }
      }
      for (const input of request.inputs) {
        if (input.role !== "reference" || !("record" in input.ref)) continue;
        const targetId = input.ref.record;
        if (!state.components.proj.records.some((record) => record.id === targetId)) {
          throw new ProjectError(
            "invalid_inputs",
            "A reference input names a record outside the current history.",
          );
        }
      }
      const hasRefAudio = checkPreconditionReferenceAudio(request, state, deps);
      const entry = deps.entry(params.target);
      const problems = await entry.validate({
        text: params.text,
        voice: params.voice,
        speed: params.speed,
        format: params.format,
        hasReferenceAudio: hasRefAudio,
      });
      if (problems.length > 0) throw new ProjectError("invalid_params", problems.join(" "));
    },
    async execute(context) {
      const params = parseSynthParams(context.params);
      const refInputs = context.inputs.filter((input) => input.role === REF_AUDIO_ROLE);
      if (refInputs.length > 1) {
        throw new OperationFailure(
          "invalid_inputs",
          `Give at most one \`${REF_AUDIO_ROLE}\` input.`,
        );
      }
      let referenceAudio: AssetId | undefined;
      if (refInputs[0] !== undefined) {
        const resolved = refInputs[0].resolved_asset;
        if (resolved === null) {
          throw new OperationFailure("invalid_inputs", `Input \`${REF_AUDIO_ROLE}\` has no asset.`);
        }
        verifyReferenceAudioAsset(
          deps,
          context.state,
          resolved,
          (m) => new OperationFailure("invalid_inputs", m),
        );
        referenceAudio = resolved;
      }

      let entry: CatalogEntry<"speech"> | undefined;
      let entryErrorMessage: string | null = null;
      try {
        entry = deps.entry(params.target);
      } catch (error) {
        entryErrorMessage = messageOf(error);
      }
      if (entry === undefined) {
        throw new OperationFailure(
          RUN_FAILED,
          entryErrorMessage ?? "Speech synthesis backend is unavailable.",
        );
      }

      const workDir = await mkdtemp(join(context.scratchDir, "speech-"));
      const speechRequest: SpeechRequest = {
        text: params.text,
        voice: params.voice,
        ...(params.speed === undefined ? {} : { speed: params.speed }),
        ...(params.format === undefined ? {} : { format: params.format }),
        ...(referenceAudio === undefined ? {} : { referenceAudio }),
      };

      const files: Array<Extract<SpeechRunEvent, { kind: "output" }>> = [];
      let done = false;
      let rejectedMessage: string | null = null;
      let runErrorMessage: string | null = null;
      try {
        for await (const event of entry.run(speechRequest, {
          dir: workDir,
          assets: deps.assets(),
          signal: context.signal,
        })) {
          if (event.kind === "queued") {
            context.progress({ label: params.label ?? params.voice, step: null, part: null });
          } else if (event.kind === "progress") {
            if (event.value !== null && event.max !== null && event.max > 0) {
              context.progress({
                label: params.label ?? params.voice,
                step: { value: event.value, max: event.max },
                part: null,
              });
            }
          } else if (event.kind === "output") {
            files.push(event);
          } else if (event.kind === "done") {
            done = true;
          }
        }
      } catch (error) {
        if (error instanceof RequestRejected) {
          rejectedMessage = error.message;
        } else if (context.signal.aborted) {
          throw error instanceof Error
            ? error
            : new Error("Speech synthesis was stopped.", { cause: error });
        } else {
          runErrorMessage = messageOf(error);
        }
      }
      if (rejectedMessage !== null) {
        throw new OperationFailure(NOT_QUEUED, rejectedMessage);
      }
      if (runErrorMessage !== null) {
        throw new OperationFailure(RUN_FAILED, runErrorMessage);
      }

      if (!done || files.length === 0) {
        throw new OperationFailure(
          RUN_FAILED,
          "Speech synthesis finished without producing an audio file.",
        );
      }

      const outputNames: string[] = [];
      const outputs: AssetId[] = [];
      for (const [index, file] of files.entries()) {
        const displayName = sanitizeOutputName(
          params.label,
          params.voice,
          file.name,
          index,
          files.length,
        );
        outputNames.push(displayName);
        outputs.push(
          context.importAsset({ path: file.path }, { mime: file.mime, name: displayName }),
        );
      }

      const report: SpeechSynthesizeReport = {
        target: { provider: entry.provider, target: entry.target },
        voice: params.voice,
        format: params.format ?? "wav",
        ...(params.speed === undefined ? {} : { speed: params.speed }),
        ...(params.label === undefined ? {} : { label: params.label }),
        output_names: outputNames,
      };
      return { outputs, report: { ...report } };
    },
  };

  return [voices, synthesize];
}
