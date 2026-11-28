/**
 * The work procedures plugin: registers each procedure (`skills.ts`) as a dsh skill, so an agent sees its name and
 * description in the skill list and loads its text with dsh's `skill` tool when a task fits. The plugin owns no data
 * and no tool; the procedures only name the tools of the feature components.
 *
 * The skills are registered on the host context, so every agent that has the `skill` tool sees them, whatever its
 * agent preset.
 *
 * @module @cs/procedures
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import z from "@deepseek-ai/schemastery";
import { PROCEDURES, procedureText, type Procedure } from "./skills.ts";

export { DESCRIPTION_CHARS, PROCEDURES, procedureText, type Procedure } from "./skills.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The work procedures: dsh skills that say in which order to use the feature components' tools. */
    csProcedures: CsProcedures;
  }
}

/** The `source` of our skills in dsh's skill list (the presets' skills use the same). */
export const SKILL_SOURCE = "comfy-studio";

export type Config = object;

export const Config: z<Config> = z.object({});

/**
 * @param procedure - a procedure.
 * @returns the dsh skill that carries it: the model loads it by itself, and the user can call it by name.
 */
export function skillOf(procedure: Procedure): SkillRegistration {
  return {
    name: procedure.name,
    description: procedure.description,
    source: SKILL_SOURCE,
    content: procedureText(procedure),
    invocation: { modelInvocable: true, userInvocable: true },
  };
}

export default class CsProcedures extends Service {
  static inject = ["skills"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csProcedures");
    for (const procedure of PROCEDURES) {
      // The disposer unregisters the skill with the plugin.
      ctx.effect(() => ctx.skills.register(skillOf(procedure)), `csProcedures ${procedure.name}`);
    }
  }
}
