/**
 * The Canvas feature component as the `csCanvas` Cordis service (`@cs/canvas`).
 * Owns the `canvas` component key, `canvasReducer`, the four canvas operations
 * (`canvas.node_position`, `canvas.node_rename`, `canvas.node_remove`, `canvas.place`),
 * and the dependency-inversion registry through which other components declare makers,
 * asset deleters, and placeable entities without `@cs/canvas` naming any peer component.
 *
 * Follows DreamVerse `@dv/canvas` (MIT, commit ec0ac62760) with `agent: "propose"` on
 * node removal and unified `canvas.place`; see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/canvas
 */
import { ProjectError } from "@cs/project";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { canvasOperations } from "./operations.ts";
import { canvasReducer, type CanvasRegistrations } from "./reducer.ts";
import type { NodeMaker, PlaceableSpec } from "./types.ts";
import { CANVAS_COMPONENT } from "./types.ts";

export * from "./types.ts";
export {
  COLUMN,
  ROW,
  canvasReducer,
  emptySlice,
  freeRow,
  nodeName,
  type CanvasRegistrations,
} from "./reducer.ts";
export { canvasOperations, type CanvasOperationDeps } from "./operations.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The Canvas feature component: project canvas node list and producer registrations. */
    csCanvas: CsCanvas;
  }
}

/** `csCanvas` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** Default layout column when placing an item whose kind registered no maker/placeable column. */
const DEFAULT_COLUMN = 1;

/** The Canvas feature component service (`ctx.csCanvas`). */
export default class CsCanvas extends Service {
  static inject = ["csProject"];
  static Config = Config;

  private readonly makers = new Map<string, NodeMaker>();
  private readonly updaters = new Map<string, NodeMaker>();
  private readonly deleters = new Map<string, NodeMaker>();
  private readonly assetDeleters = new Set<string>();
  private readonly placeables = new Map<string, PlaceableSpec>();

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csCanvas");
    const registrations: CanvasRegistrations = {
      maker: (operation) => this.makers.get(operation),
      updater: (operation) => this.updaters.get(operation),
      deleter: (operation) => this.deleters.get(operation),
      isAssetDelete: (operation) => this.assetDeleters.has(operation),
      renameOperation: (kind) =>
        [...this.makers.values()].find(
          (maker) => maker.kind === kind && maker.renameOperation !== undefined,
        )?.renameOperation ?? this.placeables.get(kind)?.renameOperation,
      size: (kind) =>
        [...this.makers.values()].find((maker) => maker.kind === kind && maker.size !== undefined)
          ?.size ?? this.placeables.get(kind)?.size,
      placeableColumn: (kind) =>
        this.placeables.get(kind)?.column ??
        [...this.makers.values()].find((maker) => maker.kind === kind)?.column ??
        DEFAULT_COLUMN,
    };

    ctx.effect(() => ctx.csProject.registerComponent(CANVAS_COMPONENT), "csCanvas component");
    ctx.effect(
      () => ctx.csProject.registerReducer(CANVAS_COMPONENT, canvasReducer(registrations)),
      "csCanvas reducer",
    );

    const ops = canvasOperations({
      renameOperation: (kind) => registrations.renameOperation(kind),
      placeable: (kind) => this.placeables.get(kind),
      placeableKinds: () => [...this.placeables.keys()],
      assets: () => ctx.csProject.assets(),
    });
    for (const spec of ops) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csCanvas ${spec.name}`);
    }
  }

  /**
   * Register operations whose records automatically create, update, or remove nodes of one `kind`.
   * @param maker - producer declaration.
   * @returns disposal callback removing the registration.
   */
  registerMaker(maker: NodeMaker): () => void {
    const takenCreate = maker.operations.filter((operation) => this.makers.has(operation));
    if (takenCreate.length > 0) {
      throw new ProjectError(
        "invalid_params",
        `Canvas already has a node maker for ${takenCreate.join(", ")}.`,
      );
    }
    const updateOps = maker.updateOperations ?? [];
    const takenUpdate = updateOps.filter((operation) => this.updaters.has(operation));
    if (takenUpdate.length > 0) {
      throw new ProjectError(
        "invalid_params",
        `Canvas already has a node updater for ${takenUpdate.join(", ")}.`,
      );
    }
    const deleteOps = maker.deleteOperations ?? [];
    const takenDelete = deleteOps.filter((operation) => this.deleters.has(operation));
    if (takenDelete.length > 0) {
      throw new ProjectError(
        "invalid_params",
        `Canvas already has a node deleter for ${takenDelete.join(", ")}.`,
      );
    }

    for (const operation of maker.operations) this.makers.set(operation, maker);
    for (const operation of updateOps) this.updaters.set(operation, maker);
    for (const operation of deleteOps) this.deleters.set(operation, maker);

    return () => {
      for (const operation of maker.operations) {
        if (this.makers.get(operation) === maker) this.makers.delete(operation);
      }
      for (const operation of updateOps) {
        if (this.updaters.get(operation) === maker) this.updaters.delete(operation);
      }
      for (const operation of deleteOps) {
        if (this.deleters.get(operation) === maker) this.deleters.delete(operation);
      }
    };
  }

  /**
   * Register an entity kind (`document`, `character`, `location`, `style`, `timeline`) that
   * `canvas.place` can re-place onto the canvas by ID or name.
   * @param spec - resolver and default column/size metadata.
   * @returns disposal callback removing the registration.
   */
  registerPlaceable(spec: PlaceableSpec): () => void {
    if (this.placeables.has(spec.kind)) {
      throw new ProjectError(
        "invalid_params",
        `Canvas already has a placeable resolver for kind "${spec.kind}".`,
      );
    }
    this.placeables.set(spec.kind, spec);
    return () => {
      if (this.placeables.get(spec.kind) === spec) this.placeables.delete(spec.kind);
    };
  }

  /**
   * Register an asset deletion operation so deleted assets have their `"asset"` placement nodes removed.
   * @param operation - asset delete operation name (e.g. `"asset.delete"`).
   * @returns disposal callback removing the registration.
   */
  registerAssetDeleter(operation: string): () => void {
    this.assetDeleters.add(operation);
    return () => {
      this.assetDeleters.delete(operation);
    };
  }
}
