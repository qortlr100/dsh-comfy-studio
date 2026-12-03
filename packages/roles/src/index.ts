/**
 * The roles plugin (bundle row `cs-roles`): the drama production team's call guard. While the plugin is up it
 * registers {@link refuseCall} with the project layer (`csProject.registerCallGuard`), so an agent whose session runs a
 * role preset is refused a call that does not fit its role or that pushes production on while an earlier stage's
 * rejection is open. The plugin owns no data, no tool and no service; the role presets themselves are rows of the
 * bundle (`packages/bundle/cordis.patch.yml`). The design is `docs/archive/PLAN_8-1.md`.
 *
 * @module @cs/roles
 */
import type {} from "@cs/project";
import type { Context } from "@deepseek-ai/cordis";
import { refuseCall } from "./guard.ts";

export * from "./types.ts";
export { NAMED_TARGETS, refuseCall } from "./guard.ts";

/** The plugin's name. */
export const name = "cs-roles";

/** The services the plugin needs. */
export const inject = ["csProject"];

/**
 * Register the roles' call guard for the plugin's lifetime.
 * @param ctx - the plugin's context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.csProject.registerCallGuard(refuseCall), "csRoles call guard");
}
