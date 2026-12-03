/**
 * Integration-unit tests for `@cs/canvas` over the real `@cs/project` kernel:
 * Cordis `CsCanvas` registration, operation permissions (`canvas.node_remove` is `propose` for agent,
 * while `position`/`rename`/`place` are `run`), undo/redo history fidelity, and precondition refusals.
 */
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it, onTestFinished } from "vitest";
import CsProject from "@cs/project";
import type { OperationSpec } from "@cs/project";
import type { AssetId, ProjectId, RecordId, RunRequest } from "@cs/project/types";
import {
  agentOrigin,
  createTestProject,
  defined,
  startModules,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { provideChatServices } from "@cs/project/testing/workspaces";
import CsCanvas from "./index.ts";
import { CANVAS_OPERATIONS } from "./types.ts";

async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

async function mountCanvas() {
  const m = startModules();
  const project: ProjectId = await createTestProject(m);
  const ownedAssets = new Set<AssetId>();
  const makers = new Map<string, Parameters<CsCanvas["registerMaker"]>[0]>();
  const updaters = new Map<string, Parameters<CsCanvas["registerMaker"]>[0]>();
  const deleters = new Map<string, Parameters<CsCanvas["registerMaker"]>[0]>();
  const placeables = new Map<string, Parameters<CsCanvas["registerPlaceable"]>[0]>();

  const baseImport = m.assets.importAsset.bind(m.assets);
  m.assets.importAsset = (target, source, meta, createdBy) => {
    const id = baseImport(target, source, meta, createdBy);
    ownedAssets.add(id);
    return id;
  };

  m.runner.registerComponent("gen");
  m.runner.registerComponent("doc");
  m.runner.registerComponent("timeline");
  m.runner.registerComponent("canvas");

  const registrations = {
    maker: (op: string) => makers.get(op),
    updater: (op: string) => updaters.get(op),
    deleter: (op: string) => deleters.get(op),
    isAssetDelete: () => false,
    renameOperation: (kind: string) =>
      [...makers.values()].find((maker) => maker.kind === kind)?.renameOperation ??
      placeables.get(kind)?.renameOperation,
    size: (kind: string) =>
      [...makers.values()].find((maker) => maker.kind === kind)?.size ?? placeables.get(kind)?.size,
    placeableColumn: (kind: string) => placeables.get(kind)?.column ?? 1,
  };

  const { canvasReducer } = await import("./reducer.ts");
  const { canvasOperations } = await import("./operations.ts");

  m.reducers.register("canvas", canvasReducer(registrations));

  const genSpec: OperationSpec = {
    name: "gen.run",
    component: "gen",
    version: "1",
    description: "Run fake generation",
    params: {},
    inputs: {},
    outputs: [{ role: "output", type: "image" }],
    deterministic: false,
    resource: "none",
    summarize: () => "generated",
    execute: (ctx) => {
      const asset = ctx.importAsset(new Uint8Array([1, 2, 3]), {
        mime: "image/png",
        name: "shot.png",
      });
      return Promise.resolve({ outputs: [asset] });
    },
  };
  const timelineSpec: OperationSpec = {
    name: "timeline.create",
    component: "timeline",
    version: "1",
    description: "Create timeline",
    params: { timeline: { type: "string" } },
    inputs: {},
    outputs: [],
    deterministic: false,
    resource: "none",
    summarize: () => "timeline created",
    execute: () => Promise.resolve({ outputs: [] }),
  };
  const timelineRenameSpec: OperationSpec = {
    name: "timeline.rename",
    component: "timeline",
    version: "1",
    description: "Rename timeline",
    params: {
      timeline: { type: "string", required: true },
      name: { type: "string", required: true },
    },
    inputs: {},
    outputs: [],
    deterministic: false,
    resource: "none",
    summarize: () => "timeline renamed",
    execute: () => Promise.resolve({ outputs: [] }),
  };
  const docCreateSpec: OperationSpec = {
    name: "doc.create",
    component: "doc",
    version: "1",
    description: "Create doc",
    params: { name: { type: "string", required: true } },
    inputs: {},
    outputs: [],
    deterministic: false,
    resource: "none",
    summarize: () => "doc created",
    execute: () => Promise.resolve({ outputs: [] }),
  };

  for (const spec of [genSpec, timelineSpec, timelineRenameSpec, docCreateSpec]) {
    m.runner.registerOperation(spec);
  }

  makers.set("gen.run", { operations: ["gen.run"], kind: "generation", column: 2 });
  makers.set("timeline.create", {
    operations: ["timeline.create"],
    kind: "timeline",
    column: 3,
    size: { width: 640, height: 360 },
    itemId: (r) => (typeof r.params["timeline"] === "string" ? r.params["timeline"] : "t1"),
    renameOperation: "timeline.rename",
  });
  makers.set("doc.create", {
    operations: ["doc.create"],
    kind: "document",
    column: 0,
    itemId: (r) => r.id,
  });

  placeables.set("document", {
    kind: "document",
    column: 0,
    resolve(state, idOrName) {
      const record = state.components.proj.records.find(
        (r) => r.operation === "doc.create" && (r.id === idOrName || r.params["name"] === idOrName),
      );
      if (record === undefined) return null;
      return {
        itemId: record.id,
        label:
          typeof record.params["name"] === "string" ? record.params["name"] : String(record.id),
        recordId: record.id,
      };
    },
  });

  const canvasOps = canvasOperations({
    renameOperation: registrations.renameOperation,
    placeable: (kind) => placeables.get(kind),
    placeableKinds: () => [...placeables.keys()],
    assets: () => m.assets,
  });
  for (const spec of canvasOps) m.runner.registerOperation(spec);

  const runUser = async (
    operation: string,
    params: Record<string, unknown>,
    inputs: RunRequest["inputs"] = [],
  ) =>
    (
      await m.runner.run({
        ...userOrigin({ intent: `${operation} test` }),
        project,
        operation,
        params,
        inputs,
      })
    ).record;

  return { m, project, canvasOps, ownedAssets, runUser };
}

describe("canvas operations", () => {
  it("marks canvas.node_remove as propose for agents and others as run", async () => {
    const f = await mountCanvas();
    const agents = Object.fromEntries(f.canvasOps.map((spec) => [spec.name, spec.agent ?? "run"]));
    expect(agents).toEqual({
      [CANVAS_OPERATIONS.position]: "run",
      [CANVAS_OPERATIONS.rename]: "run",
      [CANVAS_OPERATIONS.remove]: "propose",
      [CANVAS_OPERATIONS.place]: "run",
    });

    const shot = defined(await f.runUser("gen.run", {}));
    const refused = await refusal(
      f.m.runner.run({
        ...agentOrigin("remove node"),
        project: f.project,
        operation: CANVAS_OPERATIONS.remove,
        params: { nodes: [shot.id] },
        inputs: [],
      }),
    );
    expect(refused.code).toBe("agent_not_allowed");
  });

  it("moves, resizes, renames, removes, restores on undo, and re-places entities/assets", async () => {
    const f = await mountCanvas();
    const shot = defined(await f.runUser("gen.run", {}));
    const doc = defined(await f.runUser("doc.create", { name: "Episode 1" }));
    const tl = defined(await f.runUser("timeline.create", { timeline: "t1" }));

    await f.runUser(CANVAS_OPERATIONS.position, { node: shot.id, x: 400, y: 240, width: 300 });
    await f.runUser(CANVAS_OPERATIONS.rename, { node: shot.id, name: "Shot 01" });

    // Refuses renaming a timeline node on canvas and tells caller to use cs_timeline_rename.
    const tlRename = await refusal(
      f.runUser(CANVAS_OPERATIONS.rename, { node: tl.id, name: "Renamed" }),
    );
    expect(tlRename.code).toBe("invalid_params");
    expect(tlRename.message).toContain("cs_timeline_rename");

    // Remove the doc node via canvas.node_remove, then undo restores it, then remove again and place back!
    await f.runUser(CANVAS_OPERATIONS.remove, { nodes: [doc.id] });
    expect(f.m.reducers.getState(f.project).components.canvas?.nodes[doc.id]).toBeUndefined();

    f.m.history.undo(f.project);
    expect(f.m.reducers.getState(f.project).components.canvas?.nodes[doc.id]).toBeDefined();

    await f.runUser(CANVAS_OPERATIONS.remove, { nodes: [doc.id] });
    const placedDoc = defined(
      await f.runUser(CANVAS_OPERATIONS.place, {
        kind: "document",
        item: "Episode 1",
        x: 60,
        y: 90,
      }),
    );
    const afterPlace = f.m.reducers.getState(f.project).components.canvas;
    expect(afterPlace?.nodes[placedDoc.id]).toMatchObject({
      kind: "document",
      item_id: doc.id,
      position: { x: 60, y: 90, width: null, height: null },
    });

    // Placing the same document again refuses cleanly with the existing node ID.
    const duplicateDoc = await refusal(
      f.runUser(CANVAS_OPERATIONS.place, { kind: "document", item: doc.id }),
    );
    expect(duplicateDoc.code).toBe("invalid_params");
    expect(duplicateDoc.message).toContain(placedDoc.id);

    // Import an unplaced asset directly into the store and place it on the canvas via params.assets.
    const looseAsset = f.m.assets.importAsset(
      f.project,
      new Uint8Array([9, 8, 7]),
      { mime: "image/png", name: "prop.png" },
      brandString<RecordId>("import_test"),
    );
    const placedAsset = defined(
      await f.runUser(CANVAS_OPERATIONS.place, { assets: [looseAsset], x: 700, y: 50 }),
    );
    expect(f.m.reducers.getState(f.project).components.canvas?.assets[looseAsset]).toBe(
      placedAsset.id,
    );

    // Atomic batch move changes multiple nodes in one step and undoes/redoes together.
    const beforeBatch = f.m.reducers.getState(f.project).components.canvas;
    const origShotPos = beforeBatch?.nodes[shot.id]?.position;
    const origDocPos = beforeBatch?.nodes[placedDoc.id]?.position;
    const origAssetPos = beforeBatch?.nodes[placedAsset.id]?.position;
    await f.runUser(CANVAS_OPERATIONS.position, {
      moves: [
        { node: shot.id, x: 520, y: 310 },
        { node: placedAsset.id, x: 810, y: 150 },
      ],
    });
    const afterBatch = f.m.reducers.getState(f.project).components.canvas;
    expect(afterBatch?.nodes[shot.id]?.position).toEqual({ ...origShotPos, x: 520, y: 310 });
    expect(afterBatch?.nodes[placedAsset.id]?.position).toEqual({
      ...origAssetPos,
      x: 810,
      y: 150,
    });
    expect(afterBatch?.nodes[placedDoc.id]?.position).toEqual(origDocPos);

    f.m.history.undo(f.project);
    const afterUndoBatch = f.m.reducers.getState(f.project).components.canvas;
    expect(afterUndoBatch?.nodes[shot.id]?.position).toEqual(origShotPos);
    expect(afterUndoBatch?.nodes[placedAsset.id]?.position).toEqual(origAssetPos);

    f.m.history.redo(f.project);
    const afterRedoBatch = f.m.reducers.getState(f.project).components.canvas;
    expect(afterRedoBatch?.nodes[shot.id]?.position).toEqual({ ...origShotPos, x: 520, y: 310 });
    expect(afterRedoBatch?.nodes[placedAsset.id]?.position).toEqual({
      ...origAssetPos,
      x: 810,
      y: 150,
    });

    const mixedErr = await refusal(
      f.runUser(CANVAS_OPERATIONS.position, {
        node: shot.id,
        moves: [{ node: placedAsset.id, x: 10, y: 20 }],
      }),
    );
    expect(mixedErr.code).toBe("invalid_params");

    const dupErr = await refusal(
      f.runUser(CANVAS_OPERATIONS.position, {
        moves: [
          { node: shot.id, x: 10, y: 20 },
          { node: shot.id, x: 30, y: 40 },
        ],
      }),
    );
    expect(dupErr.code).toBe("invalid_params");

    const unknownErr = await refusal(
      f.runUser(CANVAS_OPERATIONS.position, {
        moves: [
          { node: shot.id, x: 10, y: 20 },
          { node: "missing-node", x: 30, y: 40 },
        ],
      }),
    );
    expect(unknownErr.code).toBe("invalid_params");
  });
});

describe("CsCanvas Cordis service", () => {
  it("registers makers, placeables, and asset deleters cleanly and rejects duplicate maker ops", async () => {
    const root = tempRoot();
    const ctx = new Context();
    onTestFinished(async () => {
      await ctx.fiber.dispose();
    });
    provideChatServices(ctx);
    await ctx
      .plugin(CsProject, {
        projectsFolder: join(root, "projects"),
        cpuConcurrency: 1,
        gpuConcurrency: 1,
        promptSectionOrder: 4900,
      })
      .await();
    await ctx.plugin(CsCanvas, {}).await();

    const dispose = ctx.csCanvas.registerMaker({
      operations: ["custom.op"],
      kind: "custom",
      column: 1,
    });
    expect(() =>
      ctx.csCanvas.registerMaker({ operations: ["custom.op"], kind: "custom2", column: 2 }),
    ).toThrow(/custom\.op/);
    dispose();
  });
});
