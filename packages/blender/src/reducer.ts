/**
 * The reducer of the Blender component: its state slice is one setting, whether an agent's call of `blender.render`
 * runs at once. The renders themselves are the project's `blender.render` records and are not repeated here. Pure and
 * never throws; a record whose params do not parse is skipped. The design is `docs/archive/PLAN_2-7.md`.
 *
 * @module @cs/blender/reducer
 */
import type { Reducer } from "@cs/project/types";
import { z as zod } from "zod";
import { BLENDER_OPERATIONS, type BlenderSlice } from "./types.ts";

const settingsParams = zod.object({ agent_run: zod.boolean() });

/** @returns the slice of a project without a `blender.settings` record: agents propose renders. */
export function initialSlice(): BlenderSlice {
  return { settings: { agent_run: false } };
}

/** The reducer of the `blender` slice. */
export const blenderReducer: Reducer<"blender"> = {
  initial: initialSlice,
  reduce(slice, record) {
    if (record.status !== "done" || record.operation !== BLENDER_OPERATIONS.settings) return slice;
    const params = settingsParams.safeParse(record.params);
    if (!params.success || params.data.agent_run === slice?.settings.agent_run) return slice;
    return { settings: { agent_run: params.data.agent_run } };
  },
};
