/**
 * Reducer and agent summary for `@cs/speech`: tracks `speech.settings.agent_run` (default `false`) and exposes recent /
 * unfinished / stale speech syntheses in `agentSummary` once speech has been configured or used in the project.
 *
 * @module @cs/speech/reducer
 */
import type { ProjectRecord, ProjectState, RecordStatus, Reducer } from "@cs/project/types";
import { z as zod } from "zod";
import { SPEECH_LIMITS, SPEECH_OPERATIONS, type SpeechSlice } from "./types.ts";

const settingsParams = zod.object({ agent_run: zod.boolean() });
const labelSchema = zod.object({
  label: zod.string().optional(),
  voice: zod.string().optional(),
});

/** Summary slice contributed to `cs_proj_state` when speech is enabled or has records. */
export type SpeechSummary = {
  agent_may_run: boolean;
  unfinished: number;
  stale?: number;
  recent?: Array<{
    id: string;
    label: string;
    voice: string | null;
    status: RecordStatus;
    outputs: number;
    stale?: true;
  }>;
};

function summarizeRecord(record: ProjectRecord): { label: string; voice: string | null } {
  const parsed = labelSchema.safeParse(record.params);
  if (!parsed.success) return { label: "speech", voice: null };
  const rawLabel = parsed.data.label?.trim() ?? "";
  const voice = parsed.data.voice?.trim() ?? "";
  return {
    label: rawLabel !== "" ? rawLabel : voice !== "" ? voice : "speech",
    voice: voice !== "" ? voice : null,
  };
}

function summaryOf(state: ProjectState, slice: SpeechSlice | undefined): SpeechSummary {
  const records = state.components.proj.records
    .filter((record) => record.operation === SPEECH_OPERATIONS.synthesize)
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

  const recent = records.slice(0, SPEECH_LIMITS.summaryItems).map((record) => {
    const { label, voice } = summarizeRecord(record);
    return {
      id: record.id,
      label,
      voice,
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
export function initialSlice(): SpeechSlice {
  return { settings: { agent_run: false } };
}

/** Reducer of the `speech` state slice. */
export const speechReducer: Reducer<"speech"> = {
  initial: initialSlice,
  reduce(slice, record) {
    if (record.status !== "done" || record.operation !== SPEECH_OPERATIONS.settings) return slice;
    const parsed = settingsParams.safeParse(record.params);
    if (!parsed.success || parsed.data.agent_run === slice?.settings.agent_run) return slice;
    return { settings: { agent_run: parsed.data.agent_run } };
  },
  agentSummary(slice, _assets, state) {
    const summary = summaryOf(state, slice);
    if (!summary.agent_may_run && (summary.recent === undefined || summary.recent.length === 0)) {
      const empty: Record<string, SpeechSummary> = {};
      return empty;
    }
    return { speech: summary };
  },
};
