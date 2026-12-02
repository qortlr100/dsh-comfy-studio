/**
 * The style feature component as the `csStyle` Cordis service. Registers `style`, its reducer, reference kind, mention
 * kind (`cs:style/<id>`), exporter (`styles/`), and operations, and gives callers `resolve`.
 *
 * @module @cs/style
 */
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { styleExporter } from "./export.ts";
import { describeStyle, STYLE_MENTION_KIND } from "./mention.ts";
import { styleOperations } from "./operations.ts";
import { findStyle, sliceOf } from "./read.ts";
import { styleReducer, styleReferenceKind } from "./reducer.ts";
import { STYLE_COMPONENT, type StyleItem } from "./types.ts";

export * from "./types.ts";
export { styleReferenceKind } from "./reducer.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The style feature component: the project's visual styles, profiles, and visual references. */
    csStyle: CsStyle;
  }
}

/** `csStyle` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The style feature component. */
export default class CsStyle extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csStyle");
    ctx.effect(() => ctx.csProject.registerComponent(STYLE_COMPONENT), "csStyle component");
    ctx.effect(
      () => ctx.csProject.registerReducer(STYLE_COMPONENT, styleReducer),
      "csStyle reducer",
    );
    ctx.effect(
      () => ctx.csProject.registerReferenceKind(styleReferenceKind),
      "csStyle reference kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: STYLE_MENTION_KIND,
          component: STYLE_COMPONENT,
          describe: describeStyle,
        }),
      "csStyle mention kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(
          styleExporter({
            nameOf: (project, asset) => {
              try {
                return ctx.csProject.assets().get(asset, project).name;
              } catch {
                return null;
              }
            },
          }),
        ),
      "csStyle exporter",
    );
    const specs = styleOperations({
      assets: () => ctx.csProject.assets(),
      stateOf: (project) => ctx.csProject.getState(project),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csStyle ${spec.name}`);
    }
  }

  /**
   * @param state - a project's state.
   * @param idOrName - a style's ID, or its whole name (trimmed, any case).
   * @returns the style, or undefined when none matches.
   */
  resolve(state: ProjectState, idOrName: string): StyleItem | undefined {
    return findStyle(sliceOf(state), idOrName);
  }
}
