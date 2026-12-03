/**
 * The call guard of the drama production team: the rules that refuse an agent's tool call that does not fit the role
 * of its session's agent preset, or that pushes production on while an earlier stage's rejection is open. Pure: it
 * reads only the call (`AgentCallInfo` of `@cs/project`) and the review slice through `openIssueTargets` of
 * `@cs/review/types`; it knows no operation by name, only the stage an operation declares (`pipelineStage`).
 *
 * The rules hold only in a session whose preset is one of the roles (`roleOfPreset`); the general preset and presets
 * that are not ours are never refused here. The design is `docs/archive/PLAN_8-1.md` "고른 것".
 *
 * @module @cs/roles/guard
 */
import type { AgentCallInfo } from "@cs/project";
import { openIssueTargets, type ReviewStage } from "@cs/review/types";
import { ROLE_PRESETS, roleOfPreset, type RoleId } from "./types.ts";

/** The roles that may call an operation of the `production` stage. */
const PRODUCING_ROLES: ReadonlySet<RoleId> = new Set(["producer", "director"]);

/** The roles that may call an operation of the `review` stage. */
const REVIEWING_ROLES: ReadonlySet<RoleId> = new Set(["reviewer"]);

/** The earlier stages whose open rejections hold production, with the role that fixes each. */
const HOLDING_STAGES: ReadonlyArray<{ stage: ReviewStage; fixer: RoleId }> = [
  { stage: "story", fixer: "writer" },
  { stage: "direction", fixer: "planner" },
];

/** How many targets of one stage a refusal names before it counts the rest. */
export const NAMED_TARGETS = 3;

/** A role as the model reads it: its name and its preset id, such as "the writer (cs-writer)". */
function roleText(role: RoleId): string {
  return `the ${role} (${ROLE_PRESETS[role]})`;
}

/**
 * @param targets - stored review targets.
 * @returns the first {@link NAMED_TARGETS} of them, and how many more there are.
 */
function targetList(targets: readonly string[]): string {
  const named = targets.slice(0, NAMED_TARGETS).join(", ");
  const more = targets.length - NAMED_TARGETS;
  return more > 0 ? `${named} and ${String(more)} more` : named;
}

/**
 * Rule 1: an operation that makes results is the producer's and the director's.
 * @returns the refusal, for a role that does not make results.
 */
function refuseProduction(role: RoleId, delegated: boolean): string {
  const next = delegated
    ? "Finish your own part and say in your report what should be made, so the director gives it to the producer."
    : "Do your own part and tell the user what should be made; the producer or the director team makes it.";
  return `As ${roleText(role)} you do not make images, video, sound or renders: that is the producer's work. ${next}`;
}

/**
 * Rule 2: only the reviewer records review verdicts, so no role passes its own results.
 * @returns the refusal, for every other role.
 */
function refuseReview(role: RoleId, delegated: boolean): string {
  const next =
    role === "director"
      ? `Delegate the review to ${roleText("reviewer")}, giving it the script, the shot list and the results.`
      : delegated
        ? "Say in your report what should be reviewed, so the director asks the reviewer."
        : "Tell the user what should be reviewed; the reviewer records the verdict.";
  return `As ${roleText(role)} you do not record review verdicts: only the reviewer does, so no role passes its own work. ${next}`;
}

/**
 * Rule 3: while a rejection whose cause is the story or the direction is open, production waits for that fix.
 * @param role - the producing role that called.
 * @param delegated - whether a delegation started the session.
 * @param open - the open rejections by root stage.
 * @returns the refusal, or null when no story or direction rejection is open.
 */
function refuseHeldProduction(
  role: RoleId,
  delegated: boolean,
  open: Record<ReviewStage, string[]>,
): string | null {
  const causes = HOLDING_STAGES.filter(({ stage }) => open[stage].length > 0).map(
    ({ stage, fixer }) =>
      `the ${stage}, which ${roleText(fixer)} must fix (${targetList(open[stage])})`,
  );
  if (causes.length === 0) return null;
  const next =
    role === "director"
      ? "Have those roles fix their part first, then have the reviewer review the targets again."
      : delegated
        ? "Do not work around it; report the hold to the director."
        : "Do not work around it; tell the user which earlier stage needs fixing first.";
  return (
    `Production is on hold: open review rejections trace back to ${causes.join(" and to ")}. ${next} ` +
    "The hold clears for a target when the reviewer reviews it again and passes it, or when the user marks it " +
    "resolved in the app."
  );
}

/**
 * The call guard of the roles (registered with `csProject.registerCallGuard`).
 * @param call - an agent's call of an operation that is not a read.
 * @returns why the call is refused, for the model; null when the session plays no role or the call fits its role.
 */
export function refuseCall(call: AgentCallInfo): string | null {
  const role = roleOfPreset(call.session.presetId);
  if (role === null) return null;
  const { delegated } = call.session;
  if (call.pipelineStage === "review")
    return REVIEWING_ROLES.has(role) ? null : refuseReview(role, delegated);
  if (call.pipelineStage !== "production") return null;
  if (!PRODUCING_ROLES.has(role)) return refuseProduction(role, delegated);
  const slice = call.state.components.review;
  return slice === undefined
    ? null
    : refuseHeldProduction(role, delegated, openIssueTargets(slice));
}
