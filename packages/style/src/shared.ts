/**
 * Shared library adapter and operations (`style.import_shared`, `style.sync_shared`) for
 * `@cs/style`. Registered by `CsStyle` whenever `ctx.csLibrary` is mounted. Copies portrait
 * and reference blobs into each project's asset store so project folders remain self-contained
 * while tracking `shared_id` and `shared_rev`.
 *
 * The design is `docs/PLAN_5-4.md`.
 *
 * @module @cs/style/shared
 */
import type CsLibrary from "@cs/library";
import { LibraryError, SHA256_RE, type LibraryItem, type LibraryKindProvider } from "@cs/library";
import { OperationFailure, ProjectError, type OperationSpec } from "@cs/project";
import type {
  AssetId,
  AssetStore,
  OperationContext,
  ProjectId,
  ProjectState,
} from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import {
  cleanName,
  cleanNote,
  cleanRoleLabel,
  cleanTags,
  cleanTextField,
  requireRoleKey,
  sameValue,
} from "./fields.ts";
import {
  BASE,
  STYLE_PARAM,
  madeName,
  nameTaken,
  parseParams,
  recordOf,
  sourceAssets,
  supersedeStyle,
  takenError,
} from "./operations.ts";
import { findStyle, requireStyle, sliceOf } from "./read.ts";
import { OPERATION_LABELS } from "./strings.ts";
import {
  STYLE_LIMITS,
  STYLE_OPERATIONS,
  STYLE_TAG_FIELDS,
  STYLE_TEXT_FIELDS,
  type StyleField,
  type StyleItem,
  type StyleMadeReport,
  type StyleReference,
  type StyleRole,
  type StyleSlice,
  type StyleTagField,
  type StyleTextField,
} from "./types.ts";

/** Subset of `CsLibrary` used by shared style provider/operations. */
export type StyleLibraryClient = Pick<CsLibrary, "get" | "require" | "hasBlob" | "readBlob">;

/** Host dependencies for extracting a project's style into `@cs/library`. */
export interface StyleLibraryProviderDeps {
  assets(): Pick<AssetStore, "has" | "get" | "read">;
  stateOf(project: ProjectId): ProjectState;
}

/** Host dependencies for `style.import_shared` and `style.sync_shared`. */
export interface SharedStyleDeps {
  library(): StyleLibraryClient;
}

const roleEntrySchema = zod.object({ key: zod.string(), label: zod.string() });
const refEntrySchema = zod.object({
  blob: zod.string().regex(SHA256_RE),
  role: zod.string(),
  note: zod.string(),
});

const payloadSchema = zod.object({
  summary: zod.string(),
  visual_style: zod.string(),
  color_palette: zod.string(),
  camera_lens: zod.string(),
  texture_grain: zod.string(),
  lighting_mood: zod.string(),
  restrictions: zod.string(),
  prompt_tags: zod.array(zod.string()),
  negative_tags: zod.array(zod.string()),
  notes: zod.string(),
  portrait: zod.string().regex(SHA256_RE).nullable(),
  references: zod.array(refEntrySchema),
  roles: zod.array(roleEntrySchema).optional(),
});

const importSharedParams = zod.object({
  shared_id: zod.string().min(1),
  name: zod.string().optional(),
  shared_name: zod.string().optional(),
});

const baseRefSchema = zod.object({
  asset: zod.string(),
  role: zod.string(),
  note: zod.string(),
});

const syncBaseSchema = zod.object({
  name: zod.string().optional(),
  summary: zod.string().optional(),
  visual_style: zod.string().optional(),
  color_palette: zod.string().optional(),
  camera_lens: zod.string().optional(),
  texture_grain: zod.string().optional(),
  lighting_mood: zod.string().optional(),
  restrictions: zod.string().optional(),
  prompt_tags: zod.array(zod.string()).optional(),
  negative_tags: zod.array(zod.string()).optional(),
  notes: zod.string().optional(),
  portrait: zod.string().nullable().optional(),
  references: zod.array(baseRefSchema).optional(),
});

const syncSharedParams = zod.object({
  style: zod.string().optional(),
  keep_local_name: zod.boolean().optional(),
  shared_name: zod.string().optional(),
  base: syncBaseSchema.optional(),
});

type SyncBase = zod.infer<typeof syncBaseSchema>;
type BaseRef = zod.infer<typeof baseRefSchema>;

function sameReferences(a: readonly BaseRef[], b: readonly BaseRef[]): boolean {
  return (
    a.length === b.length &&
    a.every((ref, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        ref.asset === other.asset &&
        ref.role === other.role &&
        ref.note === other.note
      );
    })
  );
}

interface SyncPlan {
  name: string;
  text: Record<StyleTextField, string>;
  tags: Record<StyleTagField, string[]>;
  keepPortrait: boolean;
  keepRefs: boolean;
  skipped: Array<StyleField | "references">;
}

function planStyleSync(
  item: StyleItem,
  prepared: PreparedStyle,
  params: zod.infer<typeof syncSharedParams>,
  slice: StyleSlice,
): SyncPlan {
  const base: SyncBase | undefined = params.base;
  const skipped: Array<StyleField | "references"> = [];
  let totalUpdates = 0;
  let appliedUpdates = 0;

  const sharedName = cleanName(params.keep_local_name === true ? item.name : prepared.shared.name);
  let nextName = sharedName;
  if (params.keep_local_name !== true) {
    const baseName = base?.name;
    const staleName = baseName !== undefined && !sameValue(baseName, item.name);
    if (staleName) {
      nextName = item.name;
      if (sharedName !== item.name) {
        totalUpdates += 1;
        skipped.push("name");
      }
    } else if (sharedName !== item.name) {
      totalUpdates += 1;
      appliedUpdates += 1;
    }
  }
  if (nameTaken(slice, nextName, item.id)) throw takenError(nextName, true);

  const itemText: Record<StyleTextField, string> = {
    summary: item.summary,
    visual_style: item.visual_style,
    color_palette: item.color_palette,
    camera_lens: item.camera_lens,
    texture_grain: item.texture_grain,
    lighting_mood: item.lighting_mood,
    restrictions: item.restrictions,
    notes: item.notes,
  };
  const sharedText: Record<StyleTextField, string> = {
    summary: prepared.summary,
    visual_style: prepared.visual_style,
    color_palette: prepared.color_palette,
    camera_lens: prepared.camera_lens,
    texture_grain: prepared.texture_grain,
    lighting_mood: prepared.lighting_mood,
    restrictions: prepared.restrictions,
    notes: prepared.notes,
  };
  const nextText: Record<StyleTextField, string> = { ...sharedText };
  for (const field of STYLE_TEXT_FIELDS) {
    const baseVal = base?.[field];
    const stale = baseVal !== undefined && !sameValue(baseVal, itemText[field]);
    const differs = !sameValue(itemText[field], sharedText[field]);
    if (stale) {
      nextText[field] = itemText[field];
      if (differs) {
        totalUpdates += 1;
        skipped.push(field);
      }
    } else if (differs) {
      totalUpdates += 1;
      appliedUpdates += 1;
    }
  }

  const itemTags: Record<StyleTagField, string[]> = {
    prompt_tags: item.prompt_tags,
    negative_tags: item.negative_tags,
  };
  const sharedTags: Record<StyleTagField, string[]> = {
    prompt_tags: prepared.prompt_tags,
    negative_tags: prepared.negative_tags,
  };
  const nextTags: Record<StyleTagField, string[]> = {
    prompt_tags: [...sharedTags.prompt_tags],
    negative_tags: [...sharedTags.negative_tags],
  };
  for (const field of STYLE_TAG_FIELDS) {
    const baseVal = base?.[field];
    const stale = baseVal !== undefined && !sameValue(baseVal, itemTags[field]);
    const differs = !sameValue(itemTags[field], sharedTags[field]);
    if (stale) {
      nextTags[field] = [...itemTags[field]];
      if (differs) {
        totalUpdates += 1;
        skipped.push(field);
      }
    } else if (differs) {
      totalUpdates += 1;
      appliedUpdates += 1;
    }
  }

  const baseHasPortrait =
    base !== undefined && Object.hasOwn(base, "portrait") && base.portrait !== undefined;
  const stalePortrait = baseHasPortrait && base.portrait !== item.portrait;
  const differsPortrait = item.portrait !== prepared.portraitSha;
  if (stalePortrait) {
    if (differsPortrait) {
      totalUpdates += 1;
      skipped.push("portrait");
    }
  } else if (differsPortrait) {
    totalUpdates += 1;
    appliedUpdates += 1;
  }

  const baseRefs = base?.references;
  const staleRefs = baseRefs !== undefined && !sameReferences(baseRefs, item.references);
  const sharedRefs: BaseRef[] = prepared.references.map((ref) => ({
    asset: ref.blob,
    role: ref.role,
    note: ref.note,
  }));
  const differsRefs = !sameReferences(item.references, sharedRefs);
  if (staleRefs) {
    if (differsRefs) {
      totalUpdates += 1;
      skipped.push("references");
    }
  } else if (differsRefs) {
    totalUpdates += 1;
    appliedUpdates += 1;
  }

  if (totalUpdates > 0 && appliedUpdates === 0) {
    throw new ProjectError(
      "invalid_params",
      "Every field of this sync proposal has changed since it was made, so accepting it would apply no shared changes. Reject it or sync manually.",
    );
  }

  return {
    name: nextName,
    text: nextText,
    tags: nextTags,
    keepPortrait: stalePortrait,
    keepRefs: staleRefs,
    skipped,
  };
}

type StylePayload = zod.infer<typeof payloadSchema>;

function translateProjectError(error: unknown): never {
  if (error instanceof LibraryError) throw error;
  if (error instanceof ProjectError) {
    if (error.code === "unknown_project") throw new LibraryError("unknown_project", error.message);
    if (error.code === "unknown_asset") throw new LibraryError("missing_blob", error.message);
    throw new LibraryError("invalid_params", error.message);
  }
  throw error;
}

/**
 * Create the `@cs/library` extraction provider for `"style"`.
 * @param deps - project state & asset readers.
 */
export function styleLibraryProvider(deps: StyleLibraryProviderDeps): LibraryKindProvider {
  return {
    kind: "style",
    extract(project, itemRef, addBlob) {
      let state: ProjectState;
      let item: StyleItem;
      const store = deps.assets();
      try {
        state = deps.stateOf(brandString<ProjectId>(project));
        const slice = sliceOf(state);
        const found = findStyle(slice, itemRef);
        if (found === undefined) {
          throw new LibraryError("unknown_item", `Unknown style ${JSON.stringify(itemRef)}.`);
        }
        item = found;
        for (const asset of sourceAssets(item)) {
          if (!store.has(asset)) {
            throw new LibraryError(
              "missing_blob",
              `Asset ${String(asset)} is no longer in the project store.`,
            );
          }
        }
      } catch (error) {
        translateProjectError(error);
      }

      const slice = sliceOf(state);
      const assetToSha = new Map<AssetId, string>();
      for (const asset of sourceAssets(item)) {
        const facts = store.get(asset);
        const sha = addBlob(store.read(asset), {
          mime: facts.mime,
          name: facts.name,
          ...(typeof facts.width === "number" ? { width: facts.width } : {}),
          ...(typeof facts.height === "number" ? { height: facts.height } : {}),
        });
        assetToSha.set(asset, sha);
      }

      const roleLabels = new Map<string, string>();
      for (const role of slice.roles) roleLabels.set(role.key, role.label);
      const usedRoles: StyleRole[] = [];
      const seenRoles = new Set<string>();
      for (const ref of item.references) {
        if (seenRoles.has(ref.role)) continue;
        seenRoles.add(ref.role);
        usedRoles.push({ key: ref.role, label: roleLabels.get(ref.role) ?? ref.role });
      }

      return {
        sourceItemId: item.id,
        name: item.name,
        summary: item.summary,
        ...(item.shared_id === undefined ? {} : { sharedId: item.shared_id }),
        payload: {
          summary: item.summary,
          visual_style: item.visual_style,
          color_palette: item.color_palette,
          camera_lens: item.camera_lens,
          texture_grain: item.texture_grain,
          lighting_mood: item.lighting_mood,
          restrictions: item.restrictions,
          prompt_tags: [...item.prompt_tags],
          negative_tags: [...item.negative_tags],
          notes: item.notes,
          portrait: item.portrait === null ? null : (assetToSha.get(item.portrait) ?? null),
          references: item.references.map((ref) => ({
            blob: assetToSha.get(ref.asset) ?? "",
            role: ref.role,
            note: ref.note,
          })),
          roles: usedRoles,
        },
      };
    },
  };
}

interface PreparedStyle {
  shared: LibraryItem;
  summary: string;
  visual_style: string;
  color_palette: string;
  camera_lens: string;
  texture_grain: string;
  lighting_mood: string;
  restrictions: string;
  prompt_tags: string[];
  negative_tags: string[];
  notes: string;
  portraitSha: string | null;
  references: Array<{ blob: string; role: string; note: string }>;
  newRoles: StyleRole[];
}

function readSharedStyle(
  library: StyleLibraryClient,
  sharedId: string,
  existingRoles: readonly StyleRole[],
): PreparedStyle {
  let shared: LibraryItem;
  try {
    shared = library.require(sharedId, "style");
  } catch (error) {
    if (error instanceof LibraryError) throw new ProjectError("invalid_params", error.message);
    throw error;
  }
  const parsed = payloadSchema.safeParse(shared.payload);
  if (!parsed.success) {
    throw new ProjectError("invalid_params", `Shared style '${shared.id}' has an invalid payload.`);
  }
  const payload: StylePayload = parsed.data;
  if (payload.references.length > STYLE_LIMITS.references) {
    throw new ProjectError(
      "invalid_inputs",
      `A style has at most ${String(STYLE_LIMITS.references)} reference images.`,
    );
  }
  const digests = new Set<string>();
  if (payload.portrait !== null) digests.add(payload.portrait);
  for (const ref of payload.references) digests.add(ref.blob);

  for (const sha of digests) {
    const meta = shared.blobs[sha];
    if (meta === undefined || !library.hasBlob(sha)) {
      throw new ProjectError(
        "invalid_params",
        `Shared style '${shared.id}' is missing blob ${sha.slice(0, 8)}.`,
      );
    }
    if (!meta.mime.startsWith("image/")) {
      throw new ProjectError(
        "invalid_inputs",
        `Shared blob ${sha.slice(0, 8)} is not an image; portraits and references are images.`,
      );
    }
  }

  const labelByKey = new Map<string, string>();
  for (const role of payload.roles ?? []) labelByKey.set(role.key, role.label);
  const newRoles: StyleRole[] = [];
  const cleanRefs: Array<{ blob: string; role: string; note: string }> = [];
  for (const ref of payload.references) {
    const roleKey = requireRoleKey(ref.role);
    const note = cleanNote(ref.note);
    cleanRefs.push({ blob: ref.blob, role: roleKey, note });
    if (existingRoles.some((r) => r.key === roleKey)) continue;
    if (newRoles.some((r) => r.key === roleKey)) continue;
    const rawLabel = labelByKey.get(ref.role) ?? labelByKey.get(roleKey) ?? ref.role;
    newRoles.push({ key: roleKey, label: cleanRoleLabel(rawLabel) });
  }
  if (existingRoles.length + newRoles.length > STYLE_LIMITS.roles) {
    throw new ProjectError(
      "invalid_params",
      `Importing needs ${String(newRoles.length)} more reference roles than this project has room for (at most ${String(STYLE_LIMITS.roles)}).`,
    );
  }

  return {
    shared,
    summary: cleanTextField("summary", payload.summary),
    visual_style: cleanTextField("visual_style", payload.visual_style),
    color_palette: cleanTextField("color_palette", payload.color_palette),
    camera_lens: cleanTextField("camera_lens", payload.camera_lens),
    texture_grain: cleanTextField("texture_grain", payload.texture_grain),
    lighting_mood: cleanTextField("lighting_mood", payload.lighting_mood),
    restrictions: cleanTextField("restrictions", payload.restrictions),
    prompt_tags: cleanTags("prompt_tags", payload.prompt_tags),
    negative_tags: cleanTags("negative_tags", payload.negative_tags),
    notes: cleanTextField("notes", payload.notes),
    portraitSha: payload.portrait,
    references: cleanRefs,
    newRoles,
  };
}

function importBlobsIntoProject(
  context: OperationContext,
  library: StyleLibraryClient,
  prepared: PreparedStyle,
  options: { portrait: boolean; references: boolean } = { portrait: true, references: true },
): Map<string, AssetId> {
  const imported = new Map<string, AssetId>();
  const ensure = (sha: string): AssetId => {
    const have = imported.get(sha);
    if (have !== undefined) return have;
    const meta = prepared.shared.blobs[sha];
    if (meta === undefined) {
      throw new OperationFailure("missing_blob", `Shared blob ${sha.slice(0, 8)} is missing.`);
    }
    let bytes: Uint8Array;
    try {
      bytes = library.readBlob(sha);
    } catch (error) {
      if (error instanceof LibraryError) throw new OperationFailure("missing_blob", error.message);
      throw error;
    }
    const asset = context.importAsset(bytes, {
      mime: meta.mime,
      name: meta.name,
      ...(typeof meta.width === "number" ? { width: meta.width } : {}),
      ...(typeof meta.height === "number" ? { height: meta.height } : {}),
    });
    imported.set(sha, asset);
    return asset;
  };
  if (options.portrait && prepared.portraitSha !== null) ensure(prepared.portraitSha);
  if (options.references) {
    for (const ref of prepared.references) ensure(ref.blob);
  }
  return imported;
}

/**
 * Create `style.import_shared` and `style.sync_shared`.
 * @param deps - shared library accessor.
 */
export function sharedStyleOperations(deps: SharedStyleDeps): OperationSpec[] {
  const importShared: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.importShared,
    label: OPERATION_LABELS.importShared,
    description:
      "Propose importing a visual style from the cross-episode shared library into this project as an independent self-contained copy. " +
      "Your call writes a proposal and waits for the user to accept. Refuses if the shared style is already imported here.",
    params: {
      shared_id: {
        type: "string",
        required: true,
        description: "The shared library item ID (`lib-...`) from cs_library_list.",
      },
      name: {
        type: "string",
        description: "Optional local style name; defaults to the shared name.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    summarize: (record) => `imported shared style ${madeName(record)}`,
    proposed(params) {
      const parsed = importSharedParams.safeParse(params);
      if (!parsed.success) return params;
      const shared = deps.library().get(parsed.data.shared_id);
      if (shared === undefined || shared.kind !== "style") return params;
      return { ...params, shared_name: shared.name };
    },
    precondition(request, state) {
      const params = parseParams(importSharedParams, request.params);
      const slice = sliceOf(state);
      const existing = Object.values(slice.items).find(
        (item) => item.shared_id === params.shared_id,
      );
      if (existing !== undefined) {
        throw new ProjectError(
          "invalid_params",
          `This project already has shared style '${params.shared_id}' (${existing.id}). Use style.sync_shared to update it.`,
        );
      }
      if (Object.keys(slice.items).length >= STYLE_LIMITS.styles) {
        throw new ProjectError(
          "invalid_params",
          `A project has at most ${String(STYLE_LIMITS.styles)} styles.`,
        );
      }
      const prepared = readSharedStyle(deps.library(), params.shared_id, slice.roles);
      const name = cleanName(params.name ?? prepared.shared.name);
      if (nameTaken(slice, name)) throw takenError(name, params.name !== undefined);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(importSharedParams, context.params);
      const record = recordOf(context);
      const slice = sliceOf(context.state);
      const existing = Object.values(slice.items).find(
        (item) => item.shared_id === params.shared_id,
      );
      if (existing !== undefined) {
        throw new OperationFailure(
          "already_imported",
          `This project already has shared style '${params.shared_id}' (${existing.id}).`,
        );
      }
      if (Object.keys(slice.items).length >= STYLE_LIMITS.styles) {
        throw new ProjectError(
          "invalid_params",
          `A project has at most ${String(STYLE_LIMITS.styles)} styles.`,
        );
      }
      const library = deps.library();
      const prepared = readSharedStyle(library, params.shared_id, slice.roles);
      const name = cleanName(params.name ?? prepared.shared.name);
      if (nameTaken(slice, name)) throw takenError(name, params.name !== undefined);

      const imported = importBlobsIntoProject(context, library, prepared);
      const references: StyleReference[] = prepared.references.map((ref) => ({
        asset: imported.get(ref.blob)!,
        role: ref.role,
        note: ref.note,
      }));
      const style: StyleItem = {
        id: record.id,
        name,
        summary: prepared.summary,
        visual_style: prepared.visual_style,
        color_palette: prepared.color_palette,
        camera_lens: prepared.camera_lens,
        texture_grain: prepared.texture_grain,
        lighting_mood: prepared.lighting_mood,
        restrictions: prepared.restrictions,
        prompt_tags: prepared.prompt_tags,
        negative_tags: prepared.negative_tags,
        notes: prepared.notes,
        portrait:
          prepared.portraitSha === null ? null : (imported.get(prepared.portraitSha) ?? null),
        references,
        created_at: record.created_at,
        updated_at: record.created_at,
        shared_id: prepared.shared.id,
        shared_rev: prepared.shared.rev,
      };
      const report: StyleMadeReport = { style, new_roles: prepared.newRoles };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  const syncShared: OperationSpec = {
    ...BASE,
    name: STYLE_OPERATIONS.syncShared,
    label: OPERATION_LABELS.syncShared,
    description:
      "Propose updating a project style imported from the shared library to the latest shared revision. " +
      "Refuses if already up to date. Marks downstream generation batches stale and can be undone cleanly.",
    params: {
      style: STYLE_PARAM,
      keep_local_name: {
        type: "boolean",
        description: "Keep the local style name instead of adopting the shared library's name.",
      },
    },
    inputs: {},
    outputs: [],
    agent: "propose",
    supersedes(params, state) {
      const parsed = syncSharedParams.safeParse(params);
      return parsed.success ? supersedeStyle(state, parsed.data.style) : [];
    },
    summarize: (record) => {
      const skipped: unknown = record.report?.["skipped"];
      const left = Array.isArray(skipped)
        ? skipped.filter((field): field is string => typeof field === "string")
        : [];
      return (
        `synced shared style ${madeName(record)}` +
        (left.length === 0 ? "" : ` (skipped: ${left.join(", ")})`)
      );
    },
    proposed(params, state) {
      const parsed = syncSharedParams.safeParse(params);
      if (!parsed.success) return params;
      try {
        const item = requireStyle(sliceOf(state), parsed.data.style);
        const shared =
          item.shared_id === undefined ? undefined : deps.library().get(item.shared_id);
        const rest = { ...params };
        Reflect.deleteProperty(rest, "base");
        const base: SyncBase = {
          ...(parsed.data.keep_local_name === true ? {} : { name: item.name }),
          summary: item.summary,
          visual_style: item.visual_style,
          color_palette: item.color_palette,
          camera_lens: item.camera_lens,
          texture_grain: item.texture_grain,
          lighting_mood: item.lighting_mood,
          restrictions: item.restrictions,
          prompt_tags: [...item.prompt_tags],
          negative_tags: [...item.negative_tags],
          notes: item.notes,
          portrait: item.portrait,
          references: item.references.map((ref) => ({
            asset: ref.asset,
            role: ref.role,
            note: ref.note,
          })),
        };
        return {
          ...rest,
          style: item.id,
          ...(shared !== undefined && shared.kind === "style" ? { shared_name: shared.name } : {}),
          base,
        };
      } catch {
        return params;
      }
    },
    precondition(request, state) {
      const params = parseParams(syncSharedParams, request.params);
      const slice = sliceOf(state);
      const item = requireStyle(slice, params.style);
      if (item.shared_id === undefined) {
        throw new ProjectError(
          "invalid_params",
          `Style '${item.id}' is not linked to a shared library item.`,
        );
      }
      const prepared = readSharedStyle(deps.library(), item.shared_id, slice.roles);
      if ((item.shared_rev ?? 0) >= prepared.shared.rev) {
        throw new ProjectError(
          "invalid_params",
          `Style '${item.id}' is already up to date with shared revision ${String(prepared.shared.rev)}.`,
        );
      }
      planStyleSync(item, prepared, params, slice);
      return Promise.resolve();
    },
    execute(context) {
      const params = parseParams(syncSharedParams, context.params);
      const record = recordOf(context);
      const slice = sliceOf(context.state);
      const item = requireStyle(slice, params.style);
      if (item.shared_id === undefined) {
        throw new OperationFailure("not_shared", `Style '${item.id}' has no shared_id.`);
      }
      const library = deps.library();
      const prepared = readSharedStyle(library, item.shared_id, slice.roles);
      if ((item.shared_rev ?? 0) >= prepared.shared.rev) {
        throw new OperationFailure(
          "already_synced",
          `Style '${item.id}' is already at shared revision ${String(prepared.shared.rev)}.`,
        );
      }
      const plan = planStyleSync(item, prepared, params, slice);

      const imported = importBlobsIntoProject(context, library, prepared, {
        portrait: !plan.keepPortrait,
        references: !plan.keepRefs,
      });
      const references: StyleReference[] = plan.keepRefs
        ? item.references
        : prepared.references.map((ref) => ({
            asset: imported.get(ref.blob)!,
            role: ref.role,
            note: ref.note,
          }));
      const portrait = plan.keepPortrait
        ? item.portrait
        : prepared.portraitSha === null
          ? null
          : (imported.get(prepared.portraitSha) ?? null);
      const style: StyleItem = {
        id: item.id,
        name: plan.name,
        summary: plan.text.summary,
        visual_style: plan.text.visual_style,
        color_palette: plan.text.color_palette,
        camera_lens: plan.text.camera_lens,
        texture_grain: plan.text.texture_grain,
        lighting_mood: plan.text.lighting_mood,
        restrictions: plan.text.restrictions,
        prompt_tags: plan.tags.prompt_tags,
        negative_tags: plan.tags.negative_tags,
        notes: plan.text.notes,
        portrait,
        references,
        created_at: item.created_at,
        updated_at: record.created_at,
        shared_id: prepared.shared.id,
        shared_rev: prepared.shared.rev,
      };
      const report: StyleMadeReport & { skipped?: Array<StyleField | "references"> } = {
        style,
        new_roles: plan.keepRefs ? [] : prepared.newRoles,
        ...(plan.skipped.length === 0 ? {} : { skipped: plan.skipped }),
      };
      return Promise.resolve({ outputs: [], report: { ...report } });
    },
  };

  return [importShared, syncShared];
}
