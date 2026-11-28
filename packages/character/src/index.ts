/**
 * The character feature component as the `csCharacter` Cordis service. It registers the `char` component with its
 * reducer and operations, and gives the components that read characters (the chat references, the views) `resolve`.
 * The design is `docs/archive/PLAN_2-3e.md`.
 *
 * @module @cs/character
 */
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { characterExporter } from "./export.ts";
import { CHARACTER_MENTION_KIND, describeCharacter } from "./mention.ts";
import { characterOperations } from "./operations.ts";
import { findCharacter, sliceOf } from "./read.ts";
import { charReducer } from "./reducer.ts";
import { CHAR_COMPONENT, type CharSlice, type CharacterItem } from "./types.ts";

export * from "./types.ts";

declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's characters and reference roles; absent while the character component is not loaded. */
    char?: CharSlice;
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The character feature component: the project's characters, their profiles and reference images. */
    csCharacter: CsCharacter;
  }
}

/** `csCharacter` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The character feature component. */
export default class CsCharacter extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csCharacter");
    ctx.effect(() => ctx.csProject.registerComponent(CHAR_COMPONENT), "csCharacter component");
    ctx.effect(
      () => ctx.csProject.registerReducer(CHAR_COMPONENT, charReducer),
      "csCharacter reducer",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: CHARACTER_MENTION_KIND,
          component: CHAR_COMPONENT,
          describe: describeCharacter,
        }),
      "csCharacter mention kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(
          characterExporter({
            nameOf: (project, asset) => {
              try {
                // The project's own copy: the same bytes can lie in several folders under other names.
                return ctx.csProject.assets().get(asset, project).name;
              } catch {
                return null;
              }
            },
          }),
        ),
      "csCharacter exporter",
    );
    const specs = characterOperations({
      assets: () => ctx.csProject.assets(),
      stateOf: (project) => ctx.csProject.getState(project),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csCharacter ${spec.name}`);
    }
  }

  /**
   * @param state - a project's state.
   * @param idOrName - a character's ID, or its name (the whole name, trimmed, any case).
   * @returns the character, or undefined when the project has none by that ID or name.
   */
  resolve(state: ProjectState, idOrName: string): CharacterItem | undefined {
    return findCharacter(sliceOf(state), idOrName);
  }
}
