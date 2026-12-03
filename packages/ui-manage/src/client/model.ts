// Pure functions of the manage view: the download URLs, the settings read from the project state,
// and guards for what the storage routes answer. Nothing here touches the network or React.
// Spec: docs/archive/PLAN_3-6.md "관리 — `@cs/ui-manage`".

import type { WireState } from "@cs/api/wire";
import { BLENDER_OPERATIONS } from "@cs/blender/types";
import { EXPORT_ROUTES } from "@cs/export/types";
import { GEN_OPERATIONS } from "@cs/generation/types";
import { IMAGE_OPERATIONS } from "@cs/image/types";
import { SPEECH_OPERATIONS } from "@cs/speech/types";
import type { MirrorJob, StorageCheck, StorageStatus } from "@cs/storage/types";
import type { OperationInfo } from "@cs/ui-shell/service";
import type { AgentSetting } from "./contract.ts";

/** The operation that writes each setting. */
export const SETTING_OPERATIONS: Record<AgentSetting, string> = {
  gen: GEN_OPERATIONS.settings,
  blender: BLENDER_OPERATIONS.settings,
  speech: SPEECH_OPERATIONS.settings,
  image: IMAGE_OPERATIONS.settings,
};

/** The operation that has to be registered for a setting that is only sometimes offered. */
const RUN_OPERATIONS = {
  speech: SPEECH_OPERATIONS.synthesize,
  image: IMAGE_OPERATIONS.generate,
} as const;

/**
 * @param projectId - a project id.
 * @returns the URL of the project's export ZIP (a plain link; the browser sends the login cookie).
 */
export function exportUrl(projectId: string): string {
  return `${EXPORT_ROUTES.export}?project=${encodeURIComponent(projectId)}`;
}

/**
 * @param projectId - a project id.
 * @returns the URL of the project's backup ZIP.
 */
export function backupUrl(projectId: string): string {
  return `${EXPORT_ROUTES.backup}?project=${encodeURIComponent(projectId)}`;
}

/**
 * Whether an agent's call runs without asking.
 * @param state - the project's state; null before the first read lands.
 * @param setting - which setting.
 * @param operations - the operations the server registers.
 * @returns null while there is no state, or when the component is optional (Blender, speech, image) and is
 *   not there: no slice, or the operation behind the switch is not registered (`blender.settings`; for speech and
 *   image the run operation, which exists only while a provider serves the primitive); otherwise the switch's value.
 *   The generation slice may be absent before its first call, which reads as off.
 */
export function agentRunOf(
  state: WireState | null,
  setting: AgentSetting,
  operations: readonly OperationInfo[],
): boolean | null {
  if (state === null) return null;
  if (setting === "gen") return state.components.gen?.settings.agent_run === true;
  // The Blender component keeps its slice whether or not a worker is configured, but its
  // operations exist only with one: a switch with no operation behind it is not offered.
  const has = (name: string): boolean => operations.some((info) => info.name === name);
  if (setting === "blender") {
    const slice = state.components.blender;
    return slice === undefined || !has(SETTING_OPERATIONS.blender)
      ? null
      : slice.settings.agent_run;
  }
  // Speech and image keep their slices whether or not a provider is configured, but their run
  // operations exist only with one: a switch for a run that cannot happen is not offered.
  const slice = setting === "speech" ? state.components.speech : state.components.image;
  return slice === undefined || !has(RUN_OPERATIONS[setting]) ? null : slice.settings.agent_run;
}

/**
 * @param value - anything.
 * @returns whether it is a non-null object.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param value - an answer's JSON.
 * @returns whether it has the shape of a mirror job.
 */
export function isMirrorJob(value: unknown): value is MirrorJob {
  return (
    isObject(value) &&
    typeof value["project"] === "string" &&
    (value["status"] === "running" || value["status"] === "done" || value["status"] === "failed") &&
    typeof value["started_at"] === "string" &&
    typeof value["total"] === "number" &&
    typeof value["uploaded"] === "number" &&
    typeof value["skipped"] === "number" &&
    typeof value["failed"] === "number" &&
    typeof value["bytes"] === "number" &&
    Array.isArray(value["failures"])
  );
}

/**
 * @param value - an answer's JSON.
 * @returns whether it has the shape of `GET /api/cs/storage`.
 */
export function isStorageStatus(value: unknown): value is StorageStatus {
  return (
    isObject(value) &&
    typeof value["configured"] === "boolean" &&
    Array.isArray(value["jobs"]) &&
    value["jobs"].every(isMirrorJob)
  );
}

/**
 * @param value - an answer's JSON.
 * @returns whether it has the shape of `POST /api/cs/storage/check`.
 */
export function isStorageCheck(value: unknown): value is StorageCheck {
  return (
    isObject(value) && typeof value["ok"] === "boolean" && typeof value["message"] === "string"
  );
}

/**
 * @param status - the storage status.
 * @param projectId - a project id.
 * @returns the project's last copy job, or null when it has none.
 */
export function jobOf(status: StorageStatus | null, projectId: string | null): MirrorJob | null {
  if (status === null || projectId === null) return null;
  return status.jobs.find((job) => job.project === projectId) ?? null;
}

/**
 * @param status - the storage status.
 * @param projectId - a project id.
 * @returns whether the project has a copy running, so the status should be read again soon.
 */
export function isMirroring(status: StorageStatus | null, projectId: string | null): boolean {
  return jobOf(status, projectId)?.status === "running";
}

/**
 * @param target - the bucket as the status names it.
 * @returns the host of the endpoint, the bucket and the prefix as one line.
 */
export function targetText(target: { endpoint: string; bucket: string; prefix: string }): string {
  let host = target.endpoint;
  try {
    host = new URL(target.endpoint).host;
  } catch {
    // An endpoint that is not a URL is shown as it is.
  }
  return target.prefix === ""
    ? `${host} / ${target.bucket}`
    : `${host} / ${target.bucket} / ${target.prefix}`;
}

/**
 * @param job - a copy job.
 * @returns how far it is, 0 to 1; null while the file count is not known.
 */
export function jobProgress(job: MirrorJob): number | null {
  if (job.total <= 0) return null;
  return Math.min(1, (job.uploaded + job.skipped + job.failed) / job.total);
}
