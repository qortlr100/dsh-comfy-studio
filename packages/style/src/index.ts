/**
 * The style feature component as the `csStyle` Cordis service. Registers `style`, its reducer, reference kind, mention
 * kind (`cs:style/<id>`), exporter (`styles/`), and operations, and gives callers `resolve`.
 *
 * @module @cs/style
 */
import type {} from "@cs/canvas";
import type {} from "@cs/library";
import type { ProjectId, ProjectRecord, ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { styleExporter } from "./export.ts";
import { describeStyle, STYLE_MENTION_KIND } from "./mention.ts";
import { styleOperations } from "./operations.ts";
import { findStyle, sliceOf } from "./read.ts";
import { initialSlice, latestStyleRecord, styleReducer, styleReferenceKind } from "./reducer.ts";
import { sharedStyleOperations, styleLibraryProvider } from "./shared.ts";
import { STYLE_COMPONENT, STYLE_OPERATIONS, type StyleItem } from "./types.ts";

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
    const assets = () => ctx.csProject.assets();
    const stateOf = (project: ProjectId) => ctx.csProject.getState(project);
    const specs = styleOperations({ assets, stateOf });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csStyle ${spec.name}`);
    }
    ctx.inject(["csLibrary"], (lib) => {
      lib.effect(
        () => lib.csLibrary.registerProvider(styleLibraryProvider({ assets, stateOf })),
        "csStyle library provider",
      );
      for (const spec of sharedStyleOperations({ library: () => lib.csLibrary })) {
        lib.effect(() => ctx.csProject.registerOperation(spec), `csStyle ${spec.name}`);
      }
    });
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [
              STYLE_OPERATIONS.create,
              STYLE_OPERATIONS.copy,
              STYLE_OPERATIONS.importShared,
            ],
            kind: "style",
            column: 1,
            makes: (record) => record.status === "done",
            itemId: (record) => record.id,
            updateOperations: [
              STYLE_OPERATIONS.update,
              STYLE_OPERATIONS.addReferences,
              STYLE_OPERATIONS.removeReference,
              STYLE_OPERATIONS.setReference,
              STYLE_OPERATIONS.syncShared,
            ],
            updatedItemId: (record) => reportedStyleId(record),
            deleteOperations: [STYLE_OPERATIONS.delete],
            deletedItemIds: (record) => {
              const id = reportedStyleId(record);
              return id === null ? [] : [id];
            },
          }),
        "csStyle canvas maker",
      );
      canvas.effect(
        () =>
          canvas.csCanvas.registerPlaceable({
            kind: "style",
            column: 1,
            resolve: (state, idOrName) => {
              const item = this.resolve(state, idOrName);
              if (item === undefined) return null;
              const slice = state.components.style ?? initialSlice();
              return {
                itemId: item.id,
                label: item.name,
                recordId: latestStyleRecord(slice, item.id),
              };
            },
          }),
        "csStyle canvas placeable",
      );
    });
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

function reportedStyleId(record: ProjectRecord): string | null {
  const value: unknown = record.report?.["style"];
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const id: unknown = Reflect.get(value, "id");
    return typeof id === "string" ? id : null;
  }
  return null;
}
