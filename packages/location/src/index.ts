/**
 * The location feature component as the `csLocation` Cordis service. Registers `loc`, its reducer, reference kind,
 * mention kind (`cs:location/<id>`), exporter (`locations/`), and operations, and gives callers `resolve`.
 *
 * @module @cs/location
 */
import type {} from "@cs/canvas";
import type {} from "@cs/library";
import type { ProjectId, ProjectRecord, ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { locationExporter } from "./export.ts";
import { describeLocation, LOCATION_MENTION_KIND } from "./mention.ts";
import { locationOperations } from "./operations.ts";
import { findLocation, sliceOf } from "./read.ts";
import {
  initialSlice,
  latestLocationRecord,
  locationReferenceKind,
  locReducer,
} from "./reducer.ts";
import { locationLibraryProvider, sharedLocationOperations } from "./shared.ts";
import { LOC_COMPONENT, LOC_OPERATIONS, type LocationItem } from "./types.ts";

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
    const assets = () => ctx.csProject.assets();
    const stateOf = (project: ProjectId) => ctx.csProject.getState(project);
    const specs = locationOperations({ assets, stateOf });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csLocation ${spec.name}`);
    }
    ctx.inject(["csLibrary"], (lib) => {
      lib.effect(
        () => lib.csLibrary.registerProvider(locationLibraryProvider({ assets, stateOf })),
        "csLocation library provider",
      );
      for (const spec of sharedLocationOperations({ library: () => lib.csLibrary })) {
        lib.effect(() => ctx.csProject.registerOperation(spec), `csLocation ${spec.name}`);
      }
    });
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [LOC_OPERATIONS.create, LOC_OPERATIONS.copy, LOC_OPERATIONS.importShared],
            kind: "location",
            column: 1,
            makes: (record) => record.status === "done",
            itemId: (record) => record.id,
            updateOperations: [
              LOC_OPERATIONS.update,
              LOC_OPERATIONS.addReferences,
              LOC_OPERATIONS.removeReference,
              LOC_OPERATIONS.setReference,
              LOC_OPERATIONS.syncShared,
            ],
            updatedItemId: (record) => reportedLocationId(record),
            deleteOperations: [LOC_OPERATIONS.delete],
            deletedItemIds: (record) => {
              const id = reportedLocationId(record);
              return id === null ? [] : [id];
            },
          }),
        "csLocation canvas maker",
      );
      canvas.effect(
        () =>
          canvas.csCanvas.registerPlaceable({
            kind: "location",
            column: 1,
            resolve: (state, idOrName) => {
              const item = this.resolve(state, idOrName);
              if (item === undefined) return null;
              const slice = state.components.loc ?? initialSlice();
              return {
                itemId: item.id,
                label: item.name,
                recordId: latestLocationRecord(slice, item.id),
              };
            },
          }),
        "csLocation canvas placeable",
      );
    });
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

function reportedLocationId(record: ProjectRecord): string | null {
  const value: unknown = record.report?.["location"];
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const id: unknown = Reflect.get(value, "id");
    return typeof id === "string" ? id : null;
  }
  return null;
}
