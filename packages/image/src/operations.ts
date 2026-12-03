/**
 * The three operations of `@cs/image`: `image.settings` (project opt-in for immediate agent image generation),
 * `image.targets` (read-only listing of registered `image` catalog targets and capabilities), and `image.generate`
 * (background generation/editing on `csCatalog` `image` entries with character/location/style/document/retake
 * lineage and pending image asset outputs).
 *
 * @module @cs/image/operations
 */
import { mkdtemp } from "node:fs/promises";
import { extname, join } from "node:path";
import {
  IMAGE_BACKGROUNDS,
  IMAGE_FORMATS,
  IMAGE_QUALITIES,
  NOT_QUEUED,
  RequestRejected,
} from "@cs/catalog";
import type { CatalogEntry, ImageRequest, ImageRunEvent } from "@cs/catalog/types";
import type {} from "@cs/character/types";
import type {} from "@cs/document/types";
import type {} from "@cs/location/types";
import type {} from "@cs/style/types";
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
  IMAGE_COMPONENT,
  IMAGE_LIMITS,
  IMAGE_OPERATIONS,
  type ImageGenerateParams,
  type ImageGenerateReport,
  type ImageTarget,
  type ImageTargetEntry,
  type ImageTargetsReport,
} from "./types.ts";

/** Host capabilities consumed by `@cs/image` operations. */
export interface ImageDeps {
  /** Select the requested `image` entry or the sole registered `image` entry. */
  entry(target: ImageTarget | undefined): CatalogEntry<"image">;
  /** Summarize all `image` catalog entries with their facts or reachability problems. */
  targets(): Promise<ImageTargetEntry[]>;
  /** Project asset store used for reference validation and catalog execution. */
  assets(): Pick<AssetStore, "get" | "read" | "path" | "has">;
  /** Resolve character ID or name to `{ id, version }` for lineage references. */
  characterVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve location ID or name to `{ id, version }` for lineage references. */
  locationVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve style ID or name to `{ id, version }` for lineage references. */
  styleVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
  /** Resolve document ID or name to `{ id, version }` for lineage references. */
  documentVersion?: (state: ProjectState, idOrName: string) => { id: RecordId; version: number };
}

const BASE = {
  component: IMAGE_COMPONENT,
  version: "1",
  deterministic: false,
} as const;

const IMAGES_ROLE = "images";
const MASK_ROLE = "mask";
const RUN_FAILED = "run_failed";

const settingsSchema = zod.object({ agent_run: zod.boolean() }).strict();
const targetSchema = zod.strictObject({
  provider: zod.string().min(1),
  target: zod.string().min(1),
});
const generateParamsSchema = zod
  .object({
    prompt: zod.string(),
    model: zod.string().optional(),
    size: zod.string().optional(),
    quality: zod.enum(IMAGE_QUALITIES).optional(),
    background: zod.enum(IMAGE_BACKGROUNDS).optional(),
    output_format: zod.enum(IMAGE_FORMATS).optional(),
    count: zod.number().int().min(1).max(IMAGE_LIMITS.maxCount).optional(),
    label: zod.string().optional(),
    target: targetSchema.optional(),
    characters: zod.array(zod.string().min(1)).optional(),
    locations: zod.array(zod.string().min(1)).optional(),
    styles: zod.array(zod.string().min(1)).optional(),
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

function parseGenerateParams(raw: Record<string, unknown>): ImageGenerateParams {
  const parsed = generateParamsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
    throw new ProjectError(
      "invalid_params",
      `The image generation parameters are not valid${where}.`,
    );
  }
  const data = parsed.data;
  if (data.prompt.trim() === "") {
    throw new ProjectError("invalid_params", "`prompt` must not be empty.");
  }
  if (Array.from(data.prompt).length > IMAGE_LIMITS.promptChars) {
    throw new ProjectError(
      "invalid_params",
      `\`prompt\` must be at most ${String(IMAGE_LIMITS.promptChars)} characters.`,
    );
  }
  let model: string | undefined;
  if (data.model !== undefined) {
    const trimmed = data.model.trim();
    if (trimmed === "" || hasControlChar(trimmed)) {
      throw new ProjectError("invalid_params", "`model` must be one non-empty line.");
    }
    if (Array.from(trimmed).length > IMAGE_LIMITS.modelChars) {
      throw new ProjectError(
        "invalid_params",
        `\`model\` must be at most ${String(IMAGE_LIMITS.modelChars)} characters.`,
      );
    }
    model = trimmed;
  }
  let size: string | undefined;
  if (data.size !== undefined) {
    const trimmed = data.size.trim();
    if (
      trimmed === "" ||
      hasControlChar(trimmed) ||
      Array.from(trimmed).length > IMAGE_LIMITS.sizeChars
    ) {
      throw new ProjectError(
        "invalid_params",
        `\`size\` must be up to ${String(IMAGE_LIMITS.sizeChars)} characters.`,
      );
    }
    size = trimmed;
  }
  let label: string | undefined;
  if (data.label !== undefined) {
    const trimmed = data.label.trim();
    if (trimmed !== "") {
      if (hasControlChar(trimmed)) {
        throw new ProjectError("invalid_params", "`label` must be one line.");
      }
      if (Array.from(trimmed).length > IMAGE_LIMITS.labelChars) {
        throw new ProjectError(
          "invalid_params",
          `\`label\` must be at most ${String(IMAGE_LIMITS.labelChars)} characters.`,
        );
      }
      label = trimmed;
    }
  }
  const lineageCount =
    (data.characters?.length ?? 0) +
    (data.locations?.length ?? 0) +
    (data.styles?.length ?? 0) +
    (data.source_docs?.length ?? 0);
  if (lineageCount > IMAGE_LIMITS.lineageRefs) {
    throw new ProjectError(
      "invalid_params",
      `Give at most ${String(IMAGE_LIMITS.lineageRefs)} lineage references combined.`,
    );
  }
  if (data.replace === true && data.retake_of === undefined) {
    throw new ProjectError("invalid_params", "`replace: true` requires `retake_of`.");
  }
  return {
    prompt: data.prompt,
    model,
    size,
    quality: data.quality,
    background: data.background,
    output_format: data.output_format,
    count: data.count,
    label,
    target: data.target,
    characters: data.characters,
    locations: data.locations,
    styles: data.styles,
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

function verifyImageInputAsset(
  deps: Pick<ImageDeps, "assets">,
  state: ProjectState,
  asset: AssetId,
  role: "images" | "mask",
  fail: (message: string) => Error,
): void {
  const store = deps.assets();
  if (!store.has(asset)) {
    throw fail(`Image asset ${String(asset).slice(0, 8)} does not exist.`);
  }
  if (!isInAssetSlice(state, asset)) {
    throw fail("That image asset is not in this project's asset library.");
  }
  const owned =
    Object.hasOwn(state.components.proj.created_by, asset) ||
    (store.path?.(asset, state.project.id) ?? null) !== null;
  if (!owned) {
    throw fail("That image asset does not belong to this project.");
  }
  const facts = store.get(asset);
  const lowerMime = facts.mime.toLowerCase();
  if (role === MASK_ROLE) {
    if (lowerMime !== "image/png") {
      throw fail(`Input \`${MASK_ROLE}\` must be image/png (got ${facts.mime}).`);
    }
  } else if (!lowerMime.startsWith("image/")) {
    throw fail(`Input \`${IMAGES_ROLE}\` is ${facts.mime}, not an image.`);
  }
}

function checkPreconditionMediaInputs(
  request: RunRequest,
  state: ProjectState,
  deps: Pick<ImageDeps, "assets">,
): { inputImageCount: number; hasMask: boolean } {
  const imageRefs = request.inputs.filter((input) => input.role === IMAGES_ROLE);
  if (imageRefs.length > IMAGE_LIMITS.maxInputImages) {
    throw new ProjectError(
      "invalid_inputs",
      `Give at most ${String(IMAGE_LIMITS.maxInputImages)} \`${IMAGES_ROLE}\` inputs.`,
    );
  }
  for (const input of imageRefs) {
    const ref = input.ref;
    if ("asset" in ref) {
      verifyImageInputAsset(
        deps,
        state,
        ref.asset,
        IMAGES_ROLE,
        (m) => new ProjectError("invalid_inputs", m),
      );
    } else if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      if (producer === undefined) {
        throw new ProjectError(
          "invalid_inputs",
          `Input \`${IMAGES_ROLE}\` names a step outside the current history.`,
        );
      }
      if (producer.status !== "pending" && producer.status !== "running") {
        const output = producer.outputs[ref.output];
        if (output === undefined) {
          throw new ProjectError(
            "invalid_inputs",
            `Input \`${IMAGES_ROLE}\` names a missing output of step ${String(ref.record)}.`,
          );
        }
        verifyImageInputAsset(
          deps,
          state,
          output,
          IMAGES_ROLE,
          (m) => new ProjectError("invalid_inputs", m),
        );
      }
    } else {
      throw new ProjectError(
        "invalid_inputs",
        `Input \`${IMAGES_ROLE}\` must name an image asset ID or <record>#<n>.`,
      );
    }
  }

  const maskRefs = request.inputs.filter((input) => input.role === MASK_ROLE);
  if (maskRefs.length > 1) {
    throw new ProjectError("invalid_inputs", `Give at most one \`${MASK_ROLE}\` input.`);
  }
  let hasMask = false;
  const maskOnly = maskRefs[0];
  if (maskOnly !== undefined) {
    hasMask = true;
    const ref = maskOnly.ref;
    if ("asset" in ref) {
      verifyImageInputAsset(
        deps,
        state,
        ref.asset,
        MASK_ROLE,
        (m) => new ProjectError("invalid_inputs", m),
      );
    } else if ("record" in ref) {
      const producer = state.components.proj.records.find((record) => record.id === ref.record);
      if (producer === undefined) {
        throw new ProjectError(
          "invalid_inputs",
          `Input \`${MASK_ROLE}\` names a step outside the current history.`,
        );
      }
      if (producer.status !== "pending" && producer.status !== "running") {
        const output = producer.outputs[ref.output];
        if (output === undefined) {
          throw new ProjectError(
            "invalid_inputs",
            `Input \`${MASK_ROLE}\` names a missing output of step ${String(ref.record)}.`,
          );
        }
        verifyImageInputAsset(
          deps,
          state,
          output,
          MASK_ROLE,
          (m) => new ProjectError("invalid_inputs", m),
        );
      }
    } else {
      throw new ProjectError(
        "invalid_inputs",
        `Input \`${MASK_ROLE}\` must name a PNG asset ID or <record>#<n>.`,
      );
    }
  }

  return { inputImageCount: imageRefs.length, hasMask };
}

function sanitizeOutputName(
  label: string | undefined,
  prompt: string,
  providerFileName: string,
  index: number,
  total: number,
): string {
  const rawExt = extname(providerFileName);
  const ext = rawExt !== "" ? rawExt : ".png";
  const seedName = label ?? prompt.trim().slice(0, 32);
  const stripped = Array.from(seedName === "" ? "image" : seedName, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f || '\\/:*?"<>|'.includes(ch) ? "-" : ch;
  }).join("");
  const stemBase = stripped.replace(/\s+/g, " ").trim();
  const stem = stemBase === "" ? "image" : stemBase;
  const suffix = total > 1 ? `-${String(index + 1)}` : "";
  return `${stem}${suffix}${ext}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unfinished(status: RecordStatus): boolean {
  return status === "pending" || status === "running";
}

function summarizeLabel(params: Record<string, unknown>): { label: string; model: string } {
  const rawLabel = typeof params["label"] === "string" ? params["label"].trim() : "";
  const rawPrompt = typeof params["prompt"] === "string" ? params["prompt"].trim() : "";
  const rawModel = typeof params["model"] === "string" ? params["model"].trim() : "";
  const fallback =
    rawPrompt === "" ? "image" : rawPrompt.length > 40 ? `${rawPrompt.slice(0, 40)}…` : rawPrompt;
  return {
    label: rawLabel !== "" ? rawLabel : fallback,
    model: rawModel,
  };
}

/**
 * Operations that stay registered regardless of whether an image catalog entry is active (`image.settings`).
 */
export function imageSettingsOperations(): OperationSpec[] {
  const settings: OperationSpec = {
    ...BASE,
    name: IMAGE_OPERATIONS.settings,
    label: OPERATION_LABELS.settings,
    description:
      "Allow or disallow an agent to run external image generation calls at once without waiting for user approval. " +
      "Only the user changes this in the app; agents have no tool for it.",
    params: {
      agent_run: {
        type: "boolean",
        required: true,
        description:
          "True to run agent external image generations at once, false (default) to propose them first.",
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
        ? "allowed agent to generate external images at once"
        : "required approval for agent external image generation",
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
 * Operations exposed only while `csCatalog` serves at least one `image` entry (`image.targets`, `image.generate`).
 * @param deps - catalog, asset, and entity lookup dependencies.
 * @returns `[targets, generate]`.
 */
export function imageCatalogOperations(deps: ImageDeps): OperationSpec[] {
  const targets: OperationSpec = {
    ...BASE,
    name: IMAGE_OPERATIONS.targets,
    label: OPERATION_LABELS.targets,
    description:
      "List available external image generation/edit targets, models, sizes, qualities, backgrounds, formats, and edit capabilities.",
    params: {},
    inputs: {},
    outputs: [],
    readOnly: true,
    resource: "none",
    isConcurrencySafe: () => true,
    summarize: (record) => {
      const entries = record.report?.["targets"];
      const count = Array.isArray(entries) ? entries.length : 0;
      return `listed ${String(count)} external image ${count === 1 ? "target" : "targets"}`;
    },
    async execute() {
      const report: ImageTargetsReport = { targets: await deps.targets() };
      return { outputs: [], report: { ...report } };
    },
  };

  const generate: OperationSpec = {
    ...BASE,
    name: IMAGE_OPERATIONS.generate,
    label: OPERATION_LABELS.generate,
    description:
      "Generate or edit images via a configured external image API target (cs_image_targets lists models and options). " +
      "Pass `inputs.images` (and optional `inputs.mask`) to edit existing project images, or omit them to generate from prompt. " +
      "Runs in background (call cs_proj_wait). Links `characters`, `locations`, `styles`, `source_docs`, or `retake_of`.",
    params: {
      prompt: {
        type: "string",
        required: true,
        description: "Text prompt describing the image to generate or the edit to apply.",
      },
      model: {
        type: "string",
        description: "Model ID from cs_image_targets; omit for the target's default model.",
      },
      size: {
        type: "string",
        description: 'Output dimensions (`"auto"` or `"<width>x<height>"`, e.g. `"1024x1024"`).',
      },
      quality: {
        type: "string",
        enum: [...IMAGE_QUALITIES],
        description: "Optional rendering quality tier.",
      },
      background: {
        type: "string",
        enum: [...IMAGE_BACKGROUNDS],
        description: "Optional background mode (`transparent` requires `png` or `webp`).",
      },
      output_format: {
        type: "string",
        enum: [...IMAGE_FORMATS],
        description: "Output image format (`png` default).",
      },
      count: {
        type: "number",
        description: `Number of image variations (1 to ${String(IMAGE_LIMITS.maxCount)}; default 1).`,
      },
      label: {
        type: "string",
        description: `Short label for this shot/image, up to ${String(IMAGE_LIMITS.labelChars)} characters.`,
      },
      target: {
        type: "object",
        properties: {
          provider: { type: "string", required: true, description: "Image provider ID." },
          target: { type: "string", required: true, description: "Image target ID." },
        },
        additionalProperties: false,
        description: "Image catalog target; omit when only one target exists.",
      },
      characters: {
        type: "array",
        items: { type: "string" },
        description: "Referenced character IDs or names recorded in lineage.",
      },
      locations: {
        type: "array",
        items: { type: "string" },
        description: "Referenced location IDs or names recorded in lineage.",
      },
      styles: {
        type: "array",
        items: { type: "string" },
        description: "Referenced style IDs or names recorded in lineage.",
      },
      source_docs: {
        type: "array",
        items: { type: "string" },
        description: "Source script/document IDs or names recorded in lineage.",
      },
      retake_of: {
        type: "string",
        description: "Earlier `image.generate` record ID this retake builds on.",
      },
      replace: {
        type: "boolean",
        description:
          "When true with `retake_of`, supersedes that record so downstream turns stale.",
      },
    },
    inputs: {
      [IMAGES_ROLE]: {
        type: "image",
        many: true,
        description: "Optional reference/source images in this project for `/images/edits`.",
      },
      [MASK_ROLE]: {
        type: "image",
        description: "Optional PNG mask image (`image/png`) in this project for inpainting edits.",
      },
      reference: {
        type: "any",
        description:
          "Lineage references (character, location, style, or document versions) without upload.",
        many: true,
        versioned: true,
      },
    },
    outputs: [{ role: "image", type: "image" }],
    basedOn(rawParams) {
      try {
        return parseGenerateParams(rawParams).retake_of ?? null;
      } catch {
        return null;
      }
    },
    supersedes(rawParams) {
      try {
        const parsed = parseGenerateParams(rawParams);
        return parsed.replace === true && parsed.retake_of !== undefined ? [parsed.retake_of] : [];
      } catch {
        return [];
      }
    },
    deriveInputs(rawParams, state) {
      const parsed = parseGenerateParams(rawParams);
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
        parsed.locations ?? [],
        deps.locationVersion,
        "Locations are not available in this project.",
        state,
        (id, version) => ({ location: id, version }),
      );
      appendDerivedRefs(
        derived,
        parsed.styles ?? [],
        deps.styleVersion,
        "Styles are not available in this project.",
        state,
        (id, version) => ({ style: id, version }),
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
        const parsed = parseGenerateParams(rawRequest.params);
        const entry = deps.entry(parsed.target);
        return `gpu:${entry.provider}/${entry.target}`;
      } catch {
        return null;
      }
    },
    background: true,
    agent: (state) => (state.components.image?.settings.agent_run === true ? "run" : "propose"),
    summarize(record) {
      const { label, model } = summarizeLabel(record.params);
      if (unfinished(record.status)) return `queued image "${label}"`;
      if (record.status === "cancelled") return `stopped image "${label}" before finishing`;
      if (record.status !== "done") return `failed image "${label}"`;
      const modelPart = model === "" ? "" : ` (${model})`;
      return `generated "${label}"${modelPart}: ${String(record.outputs.length)} image ${record.outputs.length === 1 ? "asset" : "assets"}`;
    },
    async precondition(request, state) {
      const params = parseGenerateParams(request.params);
      if (params.retake_of !== undefined) {
        const targetRecord = state.components.proj.records.find(
          (record) =>
            record.id === params.retake_of && record.operation === IMAGE_OPERATIONS.generate,
        );
        if (targetRecord === undefined) {
          throw new ProjectError(
            "invalid_params",
            `\`retake_of\` (${String(params.retake_of)}) is not an image generation record of this project.`,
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
      const { inputImageCount, hasMask } = checkPreconditionMediaInputs(request, state, deps);
      const entry = deps.entry(params.target);
      const problems = await entry.validate({
        prompt: params.prompt,
        model: params.model,
        size: params.size,
        quality: params.quality,
        background: params.background,
        outputFormat: params.output_format,
        count: params.count,
        inputImageCount,
        hasMask,
      });
      if (problems.length > 0) throw new ProjectError("invalid_params", problems.join(" "));
    },
    async execute(context) {
      const params = parseGenerateParams(context.params);
      const images: AssetId[] = [];
      for (const item of context.inputs.filter((input) => input.role === IMAGES_ROLE)) {
        if (item.resolved_asset === null) {
          throw new OperationFailure("invalid_inputs", `Input \`${IMAGES_ROLE}\` has no asset.`);
        }
        verifyImageInputAsset(
          deps,
          context.state,
          item.resolved_asset,
          IMAGES_ROLE,
          (m) => new OperationFailure("invalid_inputs", m),
        );
        images.push(item.resolved_asset);
      }

      const maskInputs = context.inputs.filter((input) => input.role === MASK_ROLE);
      let mask: AssetId | undefined;
      if (maskInputs.length > 0) {
        const resolved = maskInputs[0]?.resolved_asset ?? null;
        if (resolved === null) {
          throw new OperationFailure("invalid_inputs", `Input \`${MASK_ROLE}\` has no asset.`);
        }
        verifyImageInputAsset(
          deps,
          context.state,
          resolved,
          MASK_ROLE,
          (m) => new OperationFailure("invalid_inputs", m),
        );
        mask = resolved;
      }

      let entry: CatalogEntry<"image"> | undefined;
      let entryErrorMessage: string | null = null;
      try {
        entry = deps.entry(params.target);
      } catch (error) {
        entryErrorMessage = messageOf(error);
      }
      if (entry === undefined) {
        throw new OperationFailure(
          RUN_FAILED,
          entryErrorMessage ?? "External image generation backend is unavailable.",
        );
      }

      const workDir = await mkdtemp(join(context.scratchDir, "image-"));
      const imageRequest: ImageRequest = {
        prompt: params.prompt,
        ...(params.model === undefined ? {} : { model: params.model }),
        ...(params.size === undefined ? {} : { size: params.size }),
        ...(params.quality === undefined ? {} : { quality: params.quality }),
        ...(params.background === undefined ? {} : { background: params.background }),
        ...(params.output_format === undefined ? {} : { outputFormat: params.output_format }),
        ...(params.count === undefined ? {} : { count: params.count }),
        ...(images.length === 0 ? {} : { images }),
        ...(mask === undefined ? {} : { mask }),
      };

      const files: Array<Extract<ImageRunEvent, { kind: "output" }>> = [];
      let done = false;
      let rejectedMessage: string | null = null;
      let runErrorMessage: string | null = null;
      try {
        for await (const event of entry.run(imageRequest, {
          dir: workDir,
          assets: deps.assets(),
          signal: context.signal,
        })) {
          if (event.kind === "queued") {
            context.progress({ label: params.label ?? "image", step: null, part: null });
          } else if (event.kind === "progress") {
            if (event.value !== null && event.max !== null && event.max > 0) {
              context.progress({
                label: params.label ?? "image",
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
            : new Error("Image generation was stopped.", { cause: error });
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
          "External image generation finished without producing an image file.",
        );
      }

      const outputNames: string[] = [];
      const outputs: AssetId[] = [];
      const revisedPrompts: string[] = [];
      for (const [index, file] of files.entries()) {
        const displayName = sanitizeOutputName(
          params.label,
          params.prompt,
          file.name,
          index,
          files.length,
        );
        outputNames.push(displayName);
        if (file.revisedPrompt !== undefined) revisedPrompts.push(file.revisedPrompt);
        outputs.push(
          context.importAsset({ path: file.path }, { mime: file.mime, name: displayName }),
        );
      }

      const report: ImageGenerateReport = {
        target: { provider: entry.provider, target: entry.target },
        model: params.model ?? null,
        format: params.output_format ?? "png",
        ...(params.size === undefined ? {} : { size: params.size }),
        ...(params.quality === undefined ? {} : { quality: params.quality }),
        ...(params.background === undefined ? {} : { background: params.background }),
        count: outputs.length,
        ...(params.label === undefined ? {} : { label: params.label }),
        ...(revisedPrompts.length === 0 ? {} : { revised_prompts: revisedPrompts }),
        output_names: outputNames,
      };
      return { outputs, report: { ...report } };
    },
  };

  return [targets, generate];
}
