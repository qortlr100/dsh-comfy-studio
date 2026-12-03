/**
 * The generation feature component as the `csGeneration` Cordis service. It registers the `gen` component with its
 * reducer and its settings and read operations, and `gen.run` while the catalog holds a `graph` entry: a workflow runs
 * on one entry, the outputs enter the project as assets, and the asset library holds them for review. The design is
 * `docs/archive/PLAN_2-3d.md`.
 *
 * @module @cs/generation
 */
import { servesPrimitive } from "@cs/catalog";
import type {} from "@cs/canvas";
import type {} from "@cs/character";
import { CHARACTER_REFERENCE_KIND } from "@cs/character/types";
import type {} from "@cs/document";
import { DOCUMENT_REFERENCE_KIND } from "@cs/document/types";
import type {} from "@cs/location";
import { LOCATION_REFERENCE_KIND } from "@cs/location/types";
import type {} from "@cs/style";
import { STYLE_REFERENCE_KIND } from "@cs/style/types";
import type {} from "@cs/workflow";
import { WORKFLOW_REFERENCE_KIND } from "@cs/workflow/types";
import { ProjectError } from "@cs/project";
import type { AssetId } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { otherOperations, runOperation, type OperationDeps } from "./operations.ts";
import { genReducer } from "./reducer.ts";
import { GEN_COMPONENT, GEN_OPERATIONS, type GenTargetEntry } from "./types.ts";

export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The generation feature component: runs a project's workflows on the catalog's `graph` entries. */
    csGeneration: CsGeneration;
  }
}

/** `csGeneration` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The generation feature component. */
export default class CsGeneration extends Service {
  static inject = ["csProject", "csWorkflow", "csCatalog"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csGeneration");
    ctx.effect(() => ctx.csProject.registerComponent(GEN_COMPONENT), "csGeneration component");
    ctx.effect(
      () => ctx.csProject.registerReducer(GEN_COMPONENT, genReducer),
      "csGeneration reducer",
    );
    const deps: OperationDeps = {
      workflow: (state, id) => ctx.csWorkflow.resolve(state, id),
      entry: (target, fallback) => {
        const key = target ?? fallback;
        if (key !== null) {
          const entry = ctx.csCatalog.get({
            primitive: "graph",
            provider: key.provider,
            target: key.target,
          });
          if (entry === undefined) {
            throw new ProjectError(
              "invalid_params",
              `There is no place to run called ${key.provider}/${key.target}. Call cs_gen_targets to see the places and pass one as 'target'.`,
            );
          }
          return entry;
        }
        const entries = ctx.csCatalog
          .list({ primitive: "graph" })
          .filter((entry) => servesPrimitive(entry, ["graph"]));
        const [only, ...rest] = entries;
        if (only === undefined || rest.length > 0 || !servesPrimitive(only, ["graph"])) {
          throw new ProjectError(
            "invalid_params",
            entries.length === 0
              ? "There is no place to run on. Call cs_gen_targets to see the places."
              : "This workflow has no default place to run and there is more than one. Call cs_gen_targets and pass one as 'target'.",
          );
        }
        return only;
      },
      targets: async () => {
        const summary = await ctx.csCatalog.summary();
        return summary
          .filter((item) => item.primitive === "graph")
          .map((item): GenTargetEntry => ({
            provider: item.provider,
            target: item.target,
            label: item.facts?.label ?? null,
            kind: item.facts !== null && "kind" in item.facts ? item.facts.kind : null,
            description: item.description,
            problem: item.problem,
          }));
      },
      assets: () => ctx.csProject.assets(),
      mimeOf: (asset: AssetId) => {
        const assets = ctx.csProject.assets();
        if (!assets.has(asset)) {
          throw new ProjectError("unknown_asset", `Unknown asset ${String(asset).slice(0, 8)}.`);
        }
        return assets.get(asset).mime;
      },
      // The family check is the workflow component's (4-4).
      familyWarnings: (graph, target, signal) =>
        ctx.csWorkflow.familyWarnings(graph, target, signal),
      workflowVersion: (state, id) =>
        ctx.csProject.latestVersion(state, WORKFLOW_REFERENCE_KIND, id) ?? 1,
      characterVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "character",
          ctx.get("csCharacter"),
          CHARACTER_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      locationVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "location",
          ctx.get("csLocation"),
          LOCATION_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      styleVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "style",
          ctx.get("csStyle"),
          STYLE_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      documentVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "document",
          ctx.get("csDocument"),
          DOCUMENT_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
    };
    for (const spec of otherOperations(deps)) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csGeneration ${spec.name}`);
    }
    // `gen.run` exists only while the catalog can run a graph.
    ctx.effect(
      () =>
        ctx.csCatalog.whileServing(["graph"], () =>
          ctx.csProject.registerOperation(runOperation(deps)),
        ),
      "csGeneration gen.run",
    );
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [GEN_OPERATIONS.run],
            kind: "generation",
            column: 2,
          }),
        "csGeneration canvas nodes",
      );
    });
  }
}

/**
 * Resolve a character or document ID/name through its service and look up its latest version number.
 * @param state - current project state.
 * @param idOrName - ID or trimmed name from request params.
 * @param entity - display word (`"character"` or `"document"`).
 * @param resolver - mounted service if loaded.
 * @param kind - reference kind registered on the project layer.
 * @param latestVersion - version lookup on `csProject`.
 * @returns resolved entity ID and latest version number.
 */
function latestEntityVersion(
  state: Parameters<NonNullable<OperationDeps["characterVersion"]>>[0],
  idOrName: string,
  entity: "character" | "document" | "location" | "style",
  resolver:
    | {
        resolve(
          state: Parameters<NonNullable<OperationDeps["characterVersion"]>>[0],
          ref: string,
        ):
          | { id: NonNullable<ReturnType<NonNullable<OperationDeps["characterVersion"]>>>["id"] }
          | undefined;
      }
    | undefined,
  kind: string,
  latestVersion: (
    kind: string,
    id: NonNullable<ReturnType<NonNullable<OperationDeps["characterVersion"]>>>["id"],
  ) => number | null,
): {
  id: NonNullable<ReturnType<NonNullable<OperationDeps["characterVersion"]>>>["id"];
  version: number;
} {
  if (resolver === undefined) {
    throw new ProjectError("invalid_params", `The ${entity} component is not available.`);
  }
  const item = resolver.resolve(state, idOrName);
  if (item === undefined) {
    throw new ProjectError(
      "invalid_params",
      `Unknown or ambiguous ${entity} ${JSON.stringify(idOrName)}.`,
    );
  }
  const version = latestVersion(kind, item.id);
  if (version === null) {
    throw new ProjectError("invalid_params", `No active version found for ${entity} ${item.id}.`);
  }
  return { id: item.id, version };
}
