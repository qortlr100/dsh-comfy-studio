/**
 * The location feature component as the `csLocation` Cordis service. Registers `loc`, its reducer, reference kind,
 * mention kind (`cs:location/<id>`), exporter (`locations/`), and operations, and gives callers `resolve`.
 *
 * @module @cs/location
 */
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { locationExporter } from "./export.ts";
import { describeLocation, LOCATION_MENTION_KIND } from "./mention.ts";
import { locationOperations } from "./operations.ts";
import { findLocation, sliceOf } from "./read.ts";
import { locationReferenceKind, locReducer } from "./reducer.ts";
import { LOC_COMPONENT, type LocationItem } from "./types.ts";

export * from "./types.ts";
export { locationReferenceKind } from "./reducer.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The location feature component: the project's locations/sets, profiles, and framing references. */
    csLocation: CsLocation;
  }
}

/** `csLocation` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The location feature component. */
export default class CsLocation extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csLocation");
    ctx.effect(() => ctx.csProject.registerComponent(LOC_COMPONENT), "csLocation component");
    ctx.effect(
      () => ctx.csProject.registerReducer(LOC_COMPONENT, locReducer),
      "csLocation reducer",
    );
    ctx.effect(
      () => ctx.csProject.registerReferenceKind(locationReferenceKind),
      "csLocation reference kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: LOCATION_MENTION_KIND,
          component: LOC_COMPONENT,
          describe: describeLocation,
        }),
      "csLocation mention kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(
          locationExporter({
            nameOf: (project, asset) => {
              try {
                return ctx.csProject.assets().get(asset, project).name;
              } catch {
                return null;
              }
            },
          }),
        ),
      "csLocation exporter",
    );
    const specs = locationOperations({
      assets: () => ctx.csProject.assets(),
      stateOf: (project) => ctx.csProject.getState(project),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csLocation ${spec.name}`);
    }
  }

  /**
   * @param state - a project's state.
   * @param idOrName - a location's ID, or its whole name (trimmed, any case).
   * @returns the location, or undefined when none matches.
   */
  resolve(state: ProjectState, idOrName: string): LocationItem | undefined {
    return findLocation(sliceOf(state), idOrName);
  }
}
