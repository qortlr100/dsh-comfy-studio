/**
 * Pure rerun call reconstruction for finished/failed/stale background generator records
 * (`gen.run`, `image.generate`, `speech.synthesize`, `blender.render`) shown in canvas nodes.
 * Follows `ui-generation/model.ts` truncation (`WIRE_PARAM_CHARS`) and entity-ref handling.
 */
import type { WireState } from "@cs/api/wire";
import type {} from "@cs/asset/types";
import { BLENDER_OPERATIONS } from "@cs/blender/types";
import type {} from "@cs/character/types";
import type {} from "@cs/document/types";
import { GEN_OPERATIONS } from "@cs/generation/types";
import { IMAGE_OPERATIONS } from "@cs/image/types";
import type {} from "@cs/location/types";
import type { ProjectRecord, RecordInputRef } from "@cs/project/types";
import { SPEECH_OPERATIONS } from "@cs/speech/types";
import type {} from "@cs/style/types";
import type { RunCall } from "@cs/ui-shell/service";
import type {} from "@cs/workflow/types";
import { strings } from "./strings.ts";

/** Maximum parameter string length kept verbatim by `@cs/api` wire serialization. */
export const WIRE_PARAM_CHARS = 4000;

/** Why a record cannot be rerun from its canvas snapshot. */
export type RerunBlock = "cut" | "media" | "unsupported";

/** Result of inspecting whether a record can be rerun cleanly. */
export interface RerunPlan {
  call: RunCall | null;
  block: RerunBlock | null;
}

interface RerunSpec {
  readonly keys: readonly string[];
  readonly supportsRetake: boolean;
  readonly entityParams: ReadonlyArray<readonly [param: string, kind: string]>;
}

const RERUN_SPECS: Readonly<Record<string, RerunSpec>> = {
  [GEN_OPERATIONS.run]: {
    keys: [
      "workflow",
      "values",
      "ops",
      "media_fields",
      "characters",
      "locations",
      "styles",
      "source_docs",
      "retake_of",
      "replace",
      "target",
      "count",
      "label",
    ],
    supportsRetake: true,
    entityParams: [
      ["characters", "character"],
      ["locations", "location"],
      ["styles", "style"],
      ["source_docs", "document"],
    ],
  },
  [IMAGE_OPERATIONS.generate]: {
    keys: [
      "prompt",
      "model",
      "size",
      "quality",
      "background",
      "output_format",
      "count",
      "label",
      "target",
      "characters",
      "locations",
      "styles",
      "source_docs",
      "retake_of",
      "replace",
    ],
    supportsRetake: true,
    entityParams: [
      ["characters", "character"],
      ["locations", "location"],
      ["styles", "style"],
      ["source_docs", "document"],
    ],
  },
  [SPEECH_OPERATIONS.synthesize]: {
    keys: [
      "text",
      "voice",
      "speed",
      "format",
      "label",
      "target",
      "characters",
      "source_docs",
      "retake_of",
      "replace",
    ],
    supportsRetake: true,
    entityParams: [
      ["characters", "character"],
      ["source_docs", "document"],
    ],
  },
  [BLENDER_OPERATIONS.render]: {
    keys: [
      "script",
      "frame_start",
      "frame_end",
      "fps",
      "width",
      "height",
      "samples",
      "output",
      "engine",
      "device",
    ],
    supportsRetake: false,
    entityParams: [],
  },
};

/** Whether a record belongs to one of the canvas-rerunnable generator operations. */
export function isRerunnableOperation(operation: string | null): boolean {
  return operation !== null && Object.hasOwn(RERUN_SPECS, operation);
}

function hasCutString(value: unknown): boolean {
  if (typeof value === "string") {
    return (
      value.length > WIRE_PARAM_CHARS || (value.length === WIRE_PARAM_CHARS && value.endsWith("…"))
    );
  }
  if (Array.isArray(value)) return value.some((entry) => hasCutString(entry));
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((entry) => hasCutString(entry));
  }
  return false;
}

function versionRefOf(ref: RecordInputRef): { kind: string; id: string; version: number } | null {
  if ("asset" in ref || "record" in ref) return null;
  const fields: Record<string, string | number> = ref;
  const kind = Object.keys(fields).find((key) => key !== "version");
  return kind === undefined
    ? null
    : { kind, id: String(fields[kind]), version: Number(fields["version"]) };
}

function entityMapForKind(
  state: WireState,
  kind: string,
): Readonly<Record<string, { id: string; name: string }>> | undefined {
  if (kind === "character") return state.components.char?.items;
  if (kind === "location") return state.components.loc?.items;
  if (kind === "style") return state.components.style?.items;
  if (kind === "document") return state.components.doc?.items;
  return undefined;
}

function distinctIds(entries: ReadonlyArray<{ id: string }>, skip: ReadonlySet<string>): string[] {
  const seen = new Set(skip);
  const out: string[] = [];
  for (const entry of entries) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      out.push(entry.id);
    }
  }
  return out;
}

function resolveParamEntities(
  raw: unknown,
  record: ProjectRecord,
  kind: string,
  workflowId: string | null,
  entities: Readonly<Record<string, { id: string; name: string }>> | undefined,
): { param: unknown; ids: Set<string> } {
  const ids = new Set<string>();
  if (!Array.isArray(raw)) return { param: raw, ids };

  const recorded: Array<{ id: string; index: number }> = [];
  const recordedIds = new Set<string>();
  let workflowIndex = -1;
  for (const [index, input] of record.inputs.entries()) {
    const ref = versionRefOf(input.ref);
    if (ref === null) continue;
    if (ref.kind === "workflow" && workflowId !== null && ref.id === workflowId) {
      workflowIndex = index;
    } else if (ref.kind === kind) {
      recorded.push({ id: ref.id, index });
      recordedIds.add(ref.id);
    }
  }

  const currentEntries = Object.entries(entities ?? {});
  const resolved: Array<string | undefined> = Array.from({ length: raw.length }, () => undefined);
  const unresolved: number[] = [];
  const used = new Set<string>();

  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    if (recordedIds.has(trimmed)) {
      resolved[index] = trimmed;
      used.add(trimmed);
      continue;
    }
    const key = trimmed.toLowerCase();
    const byName = currentEntries.filter(
      ([id, item]) => recordedIds.has(id) && item.name.trim().toLowerCase() === key,
    );
    if (byName.length === 1 && byName[0] !== undefined) {
      const id = byName[0][1].id;
      resolved[index] = id;
      used.add(id);
      continue;
    }
    unresolved.push(index);
  }

  if (unresolved.length > 0) {
    const afterWorkflow = distinctIds(
      recorded.filter((entry) => entry.index > workflowIndex),
      used,
    );
    const pool =
      afterWorkflow.length >= unresolved.length ? afterWorkflow : distinctIds(recorded, used);
    if (pool.length >= unresolved.length) {
      const assigned = pool.slice(pool.length - unresolved.length);
      for (const [offset, paramIndex] of unresolved.entries()) {
        const candidate = assigned[offset];
        if (candidate !== undefined) resolved[paramIndex] = candidate;
      }
    }
  }

  const next = raw.map((entry, index) => {
    const id = resolved[index];
    if (id !== undefined) {
      ids.add(id);
      return id;
    }
    if (typeof entry === "string" && entry.trim() !== "") {
      ids.add(entry.trim());
    }
    return entry;
  });
  return { param: next, ids };
}

function targetOf(value: unknown): { provider: string; target: string } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const provider = "provider" in value ? value.provider : undefined;
  const target = "target" in value ? value.target : undefined;
  return typeof provider === "string" &&
    provider !== "" &&
    typeof target === "string" &&
    target !== ""
    ? { provider, target }
    : null;
}

/**
 * Rebuild a runnable `RunCall` for `record` ("같은 설정 재실행"), preserving entity lineage
 * across renames and linking `retake_of` on stackable generators so new runs stack on the same node.
 */
export function buildRerunPlan(record: ProjectRecord, state: WireState): RerunPlan {
  const op = record.operation;
  const spec = op !== null && Object.hasOwn(RERUN_SPECS, op) ? RERUN_SPECS[op] : undefined;
  if (op === null || spec === undefined) {
    return { call: null, block: "unsupported" };
  }

  const params: Record<string, unknown> = {};
  for (const key of spec.keys) {
    if (Object.hasOwn(record.params, key)) {
      params[key] = record.params[key];
    }
  }
  if (hasCutString(params)) {
    return { call: null, block: "cut" };
  }
  if (spec.keys.includes("target")) {
    const resolvedTarget = targetOf(params["target"]) ?? targetOf(record.report?.["target"]);
    if (resolvedTarget !== null) {
      params["target"] = resolvedTarget;
    }
  }
  if (spec.supportsRetake) {
    params["retake_of"] = record.id;
  }

  const workflowId = typeof params["workflow"] === "string" ? params["workflow"] : null;
  const resolvedByKind = new Map<string, Set<string>>();
  for (const [paramKey, kind] of spec.entityParams) {
    const resolved = resolveParamEntities(
      params[paramKey],
      record,
      kind,
      workflowId,
      entityMapForKind(state, kind),
    );
    if (Object.hasOwn(params, paramKey)) {
      params[paramKey] = resolved.param;
    }
    resolvedByKind.set(kind, resolved.ids);
  }

  const assetItems = state.components.asset?.items;
  const hasLiveAsset = (assetId: string): boolean =>
    assetItems === undefined
      ? state.assets.some((asset) => asset.id === assetId)
      : Object.hasOwn(assetItems, assetId);

  const inputs: Array<{ role: string; ref: string }> = [];
  const seenVersionRefs = new Set<string>();
  for (const input of record.inputs) {
    const version = versionRefOf(input.ref);
    if (version !== null) {
      if (
        (version.kind === "workflow" && workflowId !== null && version.id === workflowId) ||
        resolvedByKind.get(version.kind)?.has(version.id) === true
      ) {
        continue;
      }
      const ref = `${version.id}@${String(version.version)}`;
      const key = `${input.role}:${ref}`;
      if (seenVersionRefs.has(key)) continue;
      seenVersionRefs.add(key);
      inputs.push({ role: input.role, ref });
      continue;
    }
    if (input.resolved_asset === null || !hasLiveAsset(input.resolved_asset)) {
      return { call: null, block: "media" };
    }
    inputs.push({ role: input.role, ref: input.resolved_asset });
  }

  return {
    call: {
      operation: op,
      params,
      inputs,
      intent: strings.intents.rerun,
    },
    block: null,
  };
}
