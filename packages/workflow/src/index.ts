/**
 * The workflow feature component as the `csWorkflow` Cordis service. It registers the `workflow` component with its
 * reducer and operations, and gives the components that run workflows (generation, 2-3d) three things: `resolve`, which
 * reads a workflow and its graph from a project's state, `objectInfo`, the node catalog of the place a workflow would
 * run, and `familyWarnings`, the values of a graph that do not suit the model family of its base model (4-4). The
 * catalog service `csCatalog` is optional: without it the graph checks are structural only and the server lookups
 * (`lookup-operations.ts`, registered only while the catalog holds a `graph` entry) do not exist.
 *
 * @module @cs/workflow
 */
import type { CatalogEntry } from "@cs/catalog/types";
import { servesPrimitive } from "@cs/catalog";
import { familyWarnings } from "@cs/comfy/family-checks";
import type { FamilyResolver } from "@cs/comfy/model-families";
import type { ApiGraph, ObjectInfo } from "@cs/comfy/workflow";
import type {} from "@cs/library";
import { ProjectError } from "@cs/project";
import type { ProjectState, RecordId } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import z from "@deepseek-ai/schemastery";
import { workflowExporter } from "./export.ts";
import { warningLines } from "./families.ts";
import { readGraph } from "./files.ts";
import { lookupOperations } from "./lookup-operations.ts";
import { lookupRoutes } from "./lookup-routes.ts";
import { Lookups, type GraphEntry } from "./lookups.ts";
import { describeWorkflow, WORKFLOW_MENTION_KIND } from "./mention.ts";
import { workflowOperations } from "./operations.ts";
import { workflowReducer, workflowReferenceKind } from "./reducer.ts";
import { sharedWorkflowOperations, workflowLibraryProvider } from "./shared.ts";
import { WORKFLOW_COMPONENT, type WorkflowItem, type WorkflowTarget } from "./types.ts";

export * from "./types.ts";
export { workflowReferenceKind } from "./reducer.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The workflow feature component: the project's workflows and the node catalog of the places they run. */
    csWorkflow: CsWorkflow;
  }
}

/** `csWorkflow` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/**
 * @param entries - catalog entries.
 * @returns the entries of the `graph` primitive, in order.
 */
function graphEntries(entries: readonly CatalogEntry[]): GraphEntry[] {
  return entries.flatMap((entry) => (servesPrimitive(entry, ["graph"]) ? [entry] : []));
}

/** The workflow feature component. */
export default class CsWorkflow extends Service {
  static inject = ["csProject"];
  static Config = Config;

  /** The lookups of the catalog's places. */
  private readonly lookups: Lookups;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csWorkflow");
    this.lookups = new Lookups(() => {
      const catalog = ctx.get("csCatalog");
      return catalog === undefined ? [] : graphEntries(catalog.list({ primitive: "graph" }));
    });
    const log = ctx.logger("csWorkflow");
    ctx.effect(() => ctx.csProject.registerComponent(WORKFLOW_COMPONENT), "csWorkflow component");
    ctx.effect(
      () => ctx.csProject.registerReducer(WORKFLOW_COMPONENT, workflowReducer),
      "csWorkflow reducer",
    );
    ctx.effect(
      () => ctx.csProject.registerReferenceKind(workflowReferenceKind),
      "csWorkflow reference kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: WORKFLOW_MENTION_KIND,
          component: WORKFLOW_COMPONENT,
          describe: describeWorkflow,
        }),
      "csWorkflow mention kind",
    );
    const assets = ctx.csProject.assets();
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(workflowExporter({ read: (asset) => assets.read(asset) })),
      "csWorkflow exporter",
    );
    const specs = workflowOperations({
      read: (asset) => assets.read(asset),
      has: (asset) => assets.has(asset),
      facts: (asset) => assets.get(asset),
      stateOf: (project) => ctx.csProject.getState(project),
      objectInfo: (target, signal) => this.objectInfo(target, signal),
      familyOf: (graphs, target, signal) => this.familyResolver(graphs, target, signal),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csWorkflow ${spec.name}`);
    }
    ctx.inject(["csLibrary"], (lib) => {
      lib.effect(
        () =>
          lib.csLibrary.registerProvider(
            workflowLibraryProvider({
              read: (asset) => assets.read(asset),
              stateOf: (project) => ctx.csProject.getState(project),
            }),
          ),
        "csWorkflow library provider",
      );
      for (const spec of sharedWorkflowOperations({ library: () => lib.csLibrary })) {
        lib.effect(() => ctx.csProject.registerOperation(spec), `csWorkflow ${spec.name}`);
      }
    });
    // The server lookups exist only while the catalog has a place to run a graph.
    const lookupSpecs = lookupOperations({
      lookups: this.lookups,
      read: (asset) => assets.read(asset),
      objectInfo: (target, signal) => this.objectInfo(target, signal),
    });
    ctx.inject(["csCatalog"], (cataloged) => {
      cataloged.effect(
        () =>
          cataloged.csCatalog.whileServing(["graph"], () => {
            const disposers = lookupSpecs.map((spec) => ctx.csProject.registerOperation(spec));
            return () => {
              for (const dispose of disposers) dispose();
            };
          }),
        "csWorkflow lookups",
      );
    });
    ctx.inject(["connection"], (connected) => {
      const routes = lookupRoutes({
        lookups: this.lookups,
        stateOf: (project) => ctx.csProject.getState(project),
        read: (asset) => assets.read(asset),
        objectInfo: (target, signal) => this.objectInfo(target, signal),
        onInternalError: (error) => {
          log.warn(error);
        },
      });
      for (const route of routes) {
        connected.effect(() => {
          const dispose = connected.connection.fetch.register(route);
          return async () => {
            await dispose();
          };
        }, `csWorkflow ${route.path}`);
      }
    });
  }

  /**
   * @param state - a project's state.
   * @param id - a workflow's ID.
   * @returns the workflow and its graph, read from the graph's blob.
   * @throws ProjectError `invalid_params` when the project has no such workflow.
   */
  resolve(state: ProjectState, id: RecordId): { item: WorkflowItem; graph: ApiGraph } {
    const items = state.components.workflow?.items;
    const item = items !== undefined && Object.hasOwn(items, id) ? items[id] : undefined;
    if (item === undefined) {
      throw new ProjectError("invalid_params", `Unknown workflow '${String(id)}'.`);
    }
    return { item, graph: readGraph(this.ctx.csProject.assets().read(item.graph)) };
  }

  /**
   * @param target - the catalog `graph` entry; null for the only `graph` entry, if there is exactly one.
   * @returns the entry, or undefined when there is no such entry.
   */
  private entryOf(target: WorkflowTarget | null): GraphEntry | undefined {
    const entries = this.lookups.entries();
    if (target === null) return entries.length === 1 ? entries[0] : undefined;
    return entries.find(
      (entry) => entry.provider === target.provider && entry.target === target.target,
    );
  }

  /**
   * @param target - the catalog `graph` entry a workflow runs on; null to use the only `graph` entry, if there is
   *   exactly one.
   * @param signal - ends the wait early.
   * @returns the entry's node catalog, or undefined when there is no such entry, it has no node catalog, or it does
   *   not answer within `WORKFLOW_LIMITS.nodeCatalogWaitMs`.
   */
  async objectInfo(
    target: WorkflowTarget | null,
    signal?: AbortSignal,
  ): Promise<ObjectInfo | undefined> {
    const entry = this.entryOf(target);
    if (entry?.nodeCatalog === undefined) return undefined;
    try {
      return await this.lookups.nodeCatalog(entry, signal);
    } catch (error) {
      this.ctx.logger("csWorkflow").warn(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  /**
   * @param graphs - graphs.
   * @param target - the place they would run on; null for the only place, if there is one.
   * @param signal - ends the metadata reads early.
   * @returns the family rules of their model files, told by the user's declaration on the place, else with the
   *   place's metadata when it gives it, else by file name. Never rejects.
   */
  private async familyResolver(
    graphs: readonly ApiGraph[],
    target: WorkflowTarget | null,
    signal?: AbortSignal,
  ): Promise<FamilyResolver> {
    const findings = await this.lookups.families(this.entryOf(target) ?? null, graphs, signal);
    return findings.resolver;
  }

  /**
   * The values of a graph that do not suit the model family of its base model (size grid, CFG range, a negative
   * prompt the family ignores, …), for a run to report. Warnings only: they never stop a run.
   * @param graph - the graph a run submits.
   * @param target - the place it runs on; null for the only place, if there is one. A file the user declared a
   *   family for on the place has that family; without a place (or one that gives no metadata) the others are told
   *   by file name.
   * @param signal - ends the metadata reads early.
   * @returns one line per warning, `node <id>.<input>: <sentence>`; empty for none. Never rejects; gives up on the
   *   metadata after `LOOKUP_LIMITS.familyWaitMs`.
   */
  async familyWarnings(
    graph: ApiGraph,
    target: WorkflowTarget | null,
    signal?: AbortSignal,
  ): Promise<string[]> {
    try {
      const resolver = await this.familyResolver([graph], target, signal);
      return warningLines(familyWarnings(graph, resolver));
    } catch (error) {
      this.ctx
        .logger("csWorkflow")
        .warn(`The family check failed: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }
}
