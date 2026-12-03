/**
 * A mounted stack for the tests of the server lookups: the real project layer, catalog and workflow service on one
 * Cordis context, over an in-memory asset store, with one project. A test registers fake `graph` entries and makes
 * workflows through the real operations. Every name is made up.
 *
 * @module @cs/workflow/testing/lookups
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { onTestFinished } from "vitest";
import CsCatalog from "@cs/catalog";
import { fakeGraphEntry, type FakeGraphEntry } from "@cs/catalog/testing/fake-provider";
import type { ApiGraph } from "@cs/comfy/workflow";
import CsProject from "@cs/project";
import type { RecordId, RunResult } from "@cs/project/types";
import {
  MemoryAssets,
  agentOrigin,
  defined,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import CsWorkflow from "../index.ts";
import { sampleGraph, sampleObjectInfo } from "./graphs.ts";

/** What an entry's `nodeCatalog` answers. */
type NodeCatalogBody = Awaited<ReturnType<NonNullable<FakeGraphEntry["nodeCatalog"]>>>;

/** What an entry's `readSavedWorkflow` answers. */
type SavedBody = Awaited<ReturnType<NonNullable<FakeGraphEntry["readSavedWorkflow"]>>>;

/**
 * @param target - the entry's target.
 * @param declarable - whether the place keeps the user's declared model families (the fake's own map).
 * @returns a fake place with every lookup, answering the sample node catalog.
 */
export function lookupPlace(target = "local", declarable = false): FakeGraphEntry {
  const entry = fakeGraphEntry({ target, lookups: true, declarable });
  // The sample catalog is plain JSON; its type is the parsed one.
  entry.nodeCatalog = () => Promise.resolve(standIn<NodeCatalogBody>(sampleObjectInfo()));
  return entry;
}

/**
 * Give a fake place a library of saved workflows (the lookups `listSavedWorkflows` and `readSavedWorkflow`).
 * @param entry - the place.
 * @param files - the saved documents by path, the latest change first.
 * @returns the entry.
 */
export function withSavedWorkflows(
  entry: FakeGraphEntry,
  files: ReadonlyArray<readonly [path: string, document: unknown]>,
): FakeGraphEntry {
  entry.listSavedWorkflows = () =>
    Promise.resolve(
      files.map(([path], index) => ({
        path,
        modifiedAt: `2026-11-${String(30 - index).padStart(2, "0")}T10:00:00Z`,
        bytes: 100 + index,
      })),
    );
  entry.readSavedWorkflow = (path) => {
    const found = files.find(([candidate]) => candidate === path);
    return Promise.resolve(found === undefined ? null : standIn<SavedBody>(found[1]));
  };
  return entry;
}

/** @returns the sample graph loading a made-up FLUX.1 checkpoint at CFG 8, and a class no place has. */
export function fluxGraph(): ApiGraph {
  const graph = sampleGraph();
  graph["4"] = {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "cs-test-flux1-made-up.safetensors" },
  };
  graph["40"] = { class_type: "CsTestMissingNode", inputs: {} };
  return graph;
}

/**
 * Mount the stack with one project.
 * @returns the handle the tests drive.
 */
export async function mountLookups() {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  const assets = new MemoryAssets();
  context.csProject.registerAssetStore(assets);
  await context.plugin(CsCatalog, { factsTimeoutMs: 1000 }).await();
  await context.plugin(CsWorkflow, {}).await();
  const { csProject, csCatalog } = context;
  const project = await chatProject(csProject, services, "Lookups", userOrigin());
  const f = {
    context,
    csProject,
    csCatalog,
    assets,
    project,
    /** The names of the registered workflow operations. */
    operationNames(): string[] {
      return csProject
        .listOperations()
        .map((spec) => spec.name)
        .filter((name) => name.startsWith("workflow."));
    },
    /** Make a workflow from `graph` as the user; returns its ID. */
    async makeWorkflow(graph: ApiGraph = sampleGraph(), name = "Flow"): Promise<RecordId> {
      const file = assets.importAsset(project, new TextEncoder().encode(JSON.stringify(graph)), {
        mime: "application/json",
        name: "flow.json",
      });
      const made = await csProject.run({
        ...userOrigin(),
        project,
        operation: "workflow.create",
        params: { name },
        inputs: [{ role: "file", ref: { asset: file } }],
      });
      return defined(made.record, "the workflow record").id;
    },
    /** Call an operation as the user, or as the agent. */
    call(
      operation: string,
      params: Record<string, unknown> = {},
      agent = false,
    ): Promise<RunResult> {
      return csProject.run({
        ...(agent ? agentOrigin() : userOrigin()),
        project,
        operation,
        params,
        inputs: [],
      });
    },
    /** The project's current state. */
    state() {
      return csProject.getState(project);
    },
  };
  return f;
}

/** The handle `mountLookups` returns. */
export type MountedLookups = Awaited<ReturnType<typeof mountLookups>>;
