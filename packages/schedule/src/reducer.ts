/**
 * The reducer of the schedule component: it turns the done `sched.*` records into the `sched` slice, the dsh schedules
 * this project owns. The operations are outside the history, so the project layer hands the reducer their records in
 * write order after the history list; an undo changes nothing here.
 *
 * The reducer is pure and never throws. The `report` of a record is outside data to it: a record whose report does not
 * parse is skipped. IDs are keys of a plain object, so every lookup is by own key.
 *
 * @module @cs/schedule/reducer
 */
import type { Reducer, RecordId, SessionId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import { emptySlice, findOwned, newestFirst } from "./read.ts";
import { SCHED_OPERATIONS, type SchedItem, type SchedSlice } from "./types.ts";

/** How many schedules the agent's project summary names. */
const SUMMARY_SCHEDULES = 20;

const itemSchema = zod.object({
  id: zod.string().min(1),
  title: zod.string(),
  target: zod.enum(["this_session", "new_once", "new"]),
  session: zod.string().nullable(),
  record: zod.string(),
  created_at: zod.string(),
});
const createdSchema = zod.object({
  schedule: itemSchema,
  forgotten: zod.array(zod.string()).optional(),
});
const updatedSchema = zod.object({ schedule: zod.string(), title: zod.string() });
const deletedSchema = zod.object({ schedule: zod.string() });

/**
 * @param slice - the slice.
 * @param id - a schedule ID.
 * @returns the slice without the schedule; the same slice when the project does not own it.
 */
function without(slice: SchedSlice, id: string): SchedSlice {
  if (!Object.hasOwn(slice.items, id)) return slice;
  return { items: Object.fromEntries(Object.entries(slice.items).filter(([key]) => key !== id)) };
}

/** The reducer of the `sched` slice. */
export const schedReducer: Reducer<"sched"> = {
  initial(): SchedSlice {
    return emptySlice();
  },
  reduce(slice, record) {
    const current = slice ?? emptySlice();
    if (record.status !== "done") return slice;
    switch (record.operation) {
      case SCHED_OPERATIONS.create: {
        const report = createdSchema.safeParse(record.report);
        if (!report.success) return slice;
        const made = report.data.schedule;
        const item: SchedItem = {
          id: made.id,
          title: made.title,
          target: made.target,
          session: made.session === null ? null : brandString<SessionId>(made.session),
          record: brandString<RecordId>(made.record),
          created_at: made.created_at,
        };
        // The owned schedules dsh no longer had when the create counted them leave the slice with it.
        const kept = (report.data.forgotten ?? []).reduce(without, current);
        return { items: { ...kept.items, [item.id]: item } };
      }
      case SCHED_OPERATIONS.update: {
        const report = updatedSchema.safeParse(record.report);
        if (!report.success) return slice;
        const item = findOwned(current, report.data.schedule);
        if (item === undefined || item.title === report.data.title) return slice;
        return { items: { ...current.items, [item.id]: { ...item, title: report.data.title } } };
      }
      case SCHED_OPERATIONS.delete: {
        const report = deletedSchema.safeParse(record.report);
        return report.success ? without(current, report.data.schedule) : slice;
      }
      default:
        return slice;
    }
  },
  agentSummary(slice) {
    const items = newestFirst(slice ?? emptySlice());
    if (items.length === 0) return {};
    const shown = items
      .slice(0, SUMMARY_SCHEDULES)
      .map((item) => ({ id: item.id, title: item.title, target: item.target }));
    const more = items.length - shown.length;
    return { schedules: shown, ...(more > 0 ? { schedules_more: more } : {}) };
  },
};
