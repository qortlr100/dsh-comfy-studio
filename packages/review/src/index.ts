/**
 * The review feature component (`@cs/review`): structured review verdicts. Registers the `review` component, its
 * reducer and its three operations. A reference target is checked against what the project layer resolves (its
 * mention kinds, and the records of the history for `cs:record/<id>`), so this component imports no other feature
 * component. Design: docs/archive/PLAN_8-0.md.
 *
 * @module @cs/review
 */
import type {} from "@cs/project";
import type { Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { reviewOperations, type ReviewDeps } from "./operations.ts";
import { reviewReducer } from "./reducer.ts";
import { REVIEW_COMPONENT } from "./types.ts";

export * from "./types.ts";
export { listReport, type ReviewDeps, type TargetCheck } from "./operations.ts";
export { reviewSummary, type ReviewSummary } from "./reducer.ts";

/** The plugin name. */
export const name = "cs-review";

/** Plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The services the component needs. */
export const inject = ["csProject"];

/** The kind of a reference target that names a record; the project layer describes no record by a mention kind. */
const RECORD_KIND = "record";

/**
 * Register the component, its reducer and its operations.
 * @param ctx - the plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.csProject.registerComponent(REVIEW_COMPONENT), "csReview component");
  ctx.effect(
    () => ctx.csProject.registerReducer(REVIEW_COMPONENT, reviewReducer),
    "csReview reducer",
  );
  const deps: ReviewDeps = {
    async checkReference(state, kind, id) {
      if (kind === RECORD_KIND) {
        return state.components.proj.records.some((record) => record.id === id)
          ? "known"
          : "unknown_id";
      }
      if (!ctx.csProject.listMentionKinds().includes(kind)) return "unknown_kind";
      return (await ctx.csProject.describeMention(state, kind, id)) === null
        ? "unknown_id"
        : "known";
    },
    referenceKinds: () => [RECORD_KIND, ...ctx.csProject.listMentionKinds()],
  };
  for (const spec of reviewOperations(deps)) {
    ctx.effect(() => ctx.csProject.registerOperation(spec), `csReview ${spec.name}`);
  }
}
