/**
 * Reducer and agent summary for `@cs/image`: tracks `image.settings.agent_run` (default `false`) and exposes recent /
 * unfinished / stale external image generations in `agentSummary` once enabled or used in the project.
 *
 * @module @cs/image/reducer
 */
import type { ProjectRecord, ProjectState, RecordStatus, Reducer } from "@cs/project/types";
import { z as zod } from "zod";
import { IMAGE_LIMITS, IMAGE_OPERATIONS, type ImageSlice } from "./types.ts";

const settingsParams = zod.object({ agent_run: zod.boolean() });
const summaryFieldsSchema = zod.object({
  label: zod.string().optional(),
  model: zod.string().optional(),
  prompt: zod.string().optional(),
});

/** Summary slice contributed to `cs_proj_state` when `image` is enabled or has records. */
export type ImageSummary = {
  agent_may_run: boolean;
  unfinished: number;
  stale?: number;
  recent?: Array<{
    id: string;
    label: string;
    model: string | null;
    status: RecordStatus;
    outputs: number;
    stale?: true;
  }>;
};

function summarizeRecord(record: ProjectRecord): { label: string; model: string | null } {
  const parsed = summaryFieldsSchema.safeParse(record.params);
  if (!parsed.success) return { label: "image", model: null };
  const rawLabel = parsed.data.label?.trim() ?? "";
  const rawPrompt = parsed.data.prompt?.trim() ?? "";
  const model = parsed.data.model?.trim() ?? "";
  const fallback =
    rawPrompt === "" ? "image" : rawPrompt.length > 40 ? `${rawPrompt.slice(0, 40)}…` : rawPrompt;
  return {
    label: rawLabel !== "" ? rawLabel : fallback,
    model: model !== "" ? model : null,
  };
}

function summaryOf(state: ProjectState, slice: ImageSlice | undefined): ImageSummary {
  const records = state.components.proj.records
    .filter((record) => record.operation === IMAGE_OPERATIONS.generate)
    .toReversed();
  const staleMap = state.components.proj.stale;
  const isStale = (id: ProjectRecord["id"]): boolean =>
    staleMap !== undefined && Object.hasOwn(staleMap, id);

  let unfinished = 0;
  let staleCount = 0;
  for (const record of records) {
    if (record.status === "pending" || record.status === "running") unfinished += 1;
    if (isStale(record.id)) staleCount += 1;
  }

  const recent = records.slice(0, IMAGE_LIMITS.summaryItems).map((record) => {
    const { label, model } = summarizeRecord(record);
    return {
      id: record.id,
      label,
      model,
      status: record.status,
      outputs: record.outputs.length,
      ...(isStale(record.id) ? { stale: true as const } : {}),
    };
  });

  return {
    agent_may_run: slice?.settings.agent_run === true,
    unfinished,
    ...(staleCount > 0 ? { stale: staleCount } : {}),
    ...(recent.length > 0 ? { recent } : {}),
  };
}

/** @returns initial slice (`agent_run: false`). */
export function initialSlice(): ImageSlice {
  return { settings: { agent_run: false } };
}

/** Reducer of the `image` state slice. */
export const imageReducer: Reducer<"image"> = {
  initial: initialSlice,
  reduce(slice, record) {
    if (record.status !== "done" || record.operation !== IMAGE_OPERATIONS.settings) return slice;
    const parsed = settingsParams.safeParse(record.params);
    if (!parsed.success || parsed.data.agent_run === slice?.settings.agent_run) return slice;
    return { settings: { agent_run: parsed.data.agent_run } };
  },
  agentSummary(slice, _assets, state) {
    const summary = summaryOf(state, slice);
    if (!summary.agent_may_run && (summary.recent === undefined || summary.recent.length === 0)) {
      const empty: Record<string, ImageSummary> = {};
      return empty;
    }
    return { image: summary };
  },
};
