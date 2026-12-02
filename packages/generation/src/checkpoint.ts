/**
 * The checkpoint of a `gen.run` batch: where the batch has got, saved through `OperationContext.saveCheckpoint` so
 * that after a restart of the host the same record goes on from there (stage 4-2b, `docs/archive/PLAN_4-2b.md` "생성 기능
 * 컴포넌트"). Version 1:
 *
 * ```
 * { v: 1, target: { provider, target }, runs: GenRun[], current: { index, run, seeds } | null }
 * ```
 *
 * `target` is the catalog key of the entry the batch runs on; `runs` are the runs that ended (their outputs are in the
 * project already); `current` is the run the server holds now: its zero-based place in the batch, the server's run ID
 * and the seeds it uses. It holds no secret, no graph and no file path. The checkpoint is a file on disk, so a value
 * read back is checked whole before it is used.
 *
 * @module @cs/generation/checkpoint
 */
import type { AssetId, OperationContext } from "@cs/project/types";
import type { WorkflowTarget } from "@cs/workflow/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { z as zod } from "zod";
import { GEN_LIMITS, type GenRun } from "./types.ts";

/** A JSON value, as `saveCheckpoint` takes it. */
type Json = Parameters<OperationContext["saveCheckpoint"]>[0];

/** The run of a batch that the server holds now. */
export interface CurrentRun {
  /** The run's place in the batch, from 0. */
  index: number;
  /** The server's ID of the run, from its `queued` event. */
  run: string;
  /** The seeds the run uses, by field ID. */
  seeds: Record<string, number>;
}

/** A batch's checkpoint, version 1. */
export interface GenCheckpoint {
  v: 1;
  /** The catalog key of the entry the batch runs on. */
  target: WorkflowTarget;
  /** The runs that ended, in order. */
  runs: GenRun[];
  /** The run the server holds; null between runs. */
  current: CurrentRun | null;
}

const seedsSchema = zod.record(zod.string(), zod.number().int());
const errorSchema = zod.object({ code: zod.string().min(1), message: zod.string() }).strict();
const runSchema = zod
  .object({
    run: zod.string().min(1).nullable(),
    seeds: seedsSchema,
    outputs: zod.array(zod.string().min(1)),
    error: errorSchema.optional(),
  })
  .strict();
const checkpointSchema = zod
  .object({
    v: zod.literal(1),
    target: zod.object({ provider: zod.string().min(1), target: zod.string().min(1) }).strict(),
    runs: zod.array(runSchema).max(GEN_LIMITS.count),
    current: zod
      .object({
        index: zod
          .number()
          .int()
          .min(0)
          .max(GEN_LIMITS.count - 1),
        run: zod.string().min(1),
        seeds: seedsSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();

/**
 * @param target - the entry's key.
 * @param runs - the runs that ended.
 * @param current - the run the server holds, or null.
 * @returns the checkpoint as the JSON value `saveCheckpoint` takes.
 */
export function checkpointValue(
  target: WorkflowTarget,
  runs: readonly GenRun[],
  current: CurrentRun | null,
): Json {
  return {
    v: 1,
    target: { provider: target.provider, target: target.target },
    runs: runs.map((run) => ({
      run: run.run,
      seeds: { ...run.seeds },
      outputs: [...run.outputs],
      ...(run.error === undefined
        ? {}
        : { error: { code: run.error.code, message: run.error.message } }),
    })),
    current:
      current === null
        ? null
        : { index: current.index, run: current.run, seeds: { ...current.seeds } },
  };
}

/**
 * Read a checkpoint an earlier process saved.
 * @param value - the saved value.
 * @param count - the batch's number of runs, from the record's params.
 * @param known - whether the project holds an asset; every output a saved run names must be held.
 * @returns the checkpoint; null when the value is not a version 1 checkpoint of this batch: a wrong shape, a place
 *   that does not follow the ended runs, more runs than the batch has, or an output the project does not hold.
 */
export function readCheckpoint(
  value: unknown,
  count: number,
  known: (asset: AssetId) => boolean,
): GenCheckpoint | null {
  const parsed = checkpointSchema.safeParse(value);
  if (!parsed.success) return null;
  const { target, current } = parsed.data;
  const runs: GenRun[] = parsed.data.runs.map((run) => ({
    run: run.run,
    seeds: run.seeds,
    outputs: run.outputs.map((asset) => brandString<AssetId>(asset)),
    ...(run.error === undefined ? {} : { error: run.error }),
  }));
  if (current !== null && current.index !== runs.length) return null;
  if (runs.length + (current === null ? 0 : 1) > count) return null;
  if (!runs.every((run) => run.outputs.every(known))) return null;
  return { v: 1, target, runs, current };
}

/**
 * Read only the target key from a saved v1 checkpoint so the scheduler can reserve the same server slot on resume
 * even when the catalog changed while the host was down.
 */
export function readCheckpointTarget(value: unknown): WorkflowTarget | null {
  const parsed = checkpointSchema.safeParse(value);
  return parsed.success ? parsed.data.target : null;
}
