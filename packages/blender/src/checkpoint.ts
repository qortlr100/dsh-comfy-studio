/**
 * The checkpoint of a `blender.render` record: the worker job ID and start time, saved through
 * `OperationContext.saveCheckpoint` once the worker has started the job so that after a host restart the same record
 * follows the job to completion (`docs/archive/PLAN_5-0.md`). Version 1:
 *
 * ```
 * { v: 1, job: "<32-char hex>", started_at: "<ISO-8601 UTC>" }
 * ```
 *
 * It holds no secret, no worker address, no script, and no file path. Because the checkpoint is read back from disk,
 * it is strictly validated before use.
 *
 * @module @cs/blender/checkpoint
 */
import type { OperationContext } from "@cs/project/types";
import { z as zod } from "zod";
import { WORKER_JOB_ID } from "./types.ts";

/** A JSON value, as `saveCheckpoint` takes it. */
type Json = Parameters<OperationContext["saveCheckpoint"]>[0];

/** A `blender.render` checkpoint, version 1. */
export interface BlenderCheckpoint {
  v: 1;
  /** The worker's job ID (32 lowercase hex characters). */
  job: string;
  /** ISO-8601 UTC timestamp when the job was started on the worker. */
  started_at: string;
}

const checkpointSchema = zod
  .object({
    v: zod.literal(1),
    job: zod.string().regex(WORKER_JOB_ID),
    started_at: zod.string().min(1).max(64),
  })
  .strict();

/**
 * Build a version 1 checkpoint value for `OperationContext.saveCheckpoint`.
 * @param job - the worker's job ID.
 * @param startedAt - ISO-8601 UTC timestamp when the job started.
 * @returns the JSON value to save.
 */
export function checkpointValue(job: string, startedAt: string): Json {
  return { v: 1, job, started_at: startedAt };
}

/**
 * Read and strictly validate a checkpoint an earlier process saved.
 * @param value - the saved value from `OperationContext.checkpoint`.
 * @returns the checkpoint, or null when malformed, of another version, or holding an invalid timestamp.
 */
export function readBlenderCheckpoint(value: unknown): BlenderCheckpoint | null {
  const parsed = checkpointSchema.safeParse(value);
  if (!parsed.success) return null;
  if (!Number.isFinite(Date.parse(parsed.data.started_at))) return null;
  return parsed.data;
}
