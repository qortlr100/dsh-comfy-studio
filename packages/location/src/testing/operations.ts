/**
 * A mounted project layer for unit tests of the location operations.
 */
import { createMemoryLibrary } from "@cs/library/testing/memory";
import { ProjectError } from "@cs/project";
import type {
  AssetFacts,
  AssetId,
  ProjectId,
  ProjectRecord,
  RecordId,
  RunRequest,
  RunResult,
} from "@cs/project";
import {
  agentOrigin,
  createTestProject,
  defined,
  standIn,
  startModules,
  userOrigin,
} from "@cs/project/testing/support";
import { locationOperations } from "../operations.ts";
import { locationReferenceKind, locReducer } from "../reducer.ts";
import { locationLibraryProvider, sharedLocationOperations } from "../shared.ts";
import { LOC_OPERATIONS, type LocSlice, type LocationItem } from "../types.ts";

/** Options for test calls beyond operation name and params. */
export interface CallOptions {
  inputs?: Record<string, AssetId[]>;
  refs?: RunRequest["inputs"];
  agent?: boolean;
  project?: ProjectId;
}

interface Blob {
  mime: string;
  name: string;
  bytes: Uint8Array;
}

/** Mount `@cs/location` over an isolated project layer with two projects. */
export async function mount() {
  const m = startModules();
  const project: ProjectId = await createTestProject(m);
  const other: ProjectId = await createTestProject(m, "Other project");
  const blobs = new Map<AssetId, Blob>();

  const importBytes = m.assets.importAsset.bind(m.assets);
  m.assets.importAsset = (target, source, meta, createdBy) => {
    const id = importBytes(target, source, meta, createdBy);
    if (source instanceof Uint8Array) {
      blobs.set(id, { mime: meta.mime, name: meta.name, bytes: source });
    }
    return id;
  };
  const assetStore = () => ({
    has: (asset: AssetId) => blobs.has(asset),
    get: (asset: AssetId): AssetFacts => {
      const blob = blobs.get(asset);
      if (blob === undefined) throw new ProjectError("unknown_asset", `Unknown asset ${asset}.`);
      return { mime: blob.mime, name: blob.name, size_bytes: blob.bytes.length };
    },
    read: (asset: AssetId) => {
      const blob = blobs.get(asset);
      if (blob === undefined) throw new ProjectError("unknown_asset", `Unknown asset ${asset}.`);
      return blob.bytes;
    },
  });
  const stateOf = (id: ProjectId) => m.reducers.getState(id);
  const operations = locationOperations({ assets: assetStore, stateOf });
  const library = createMemoryLibrary();
  library.service.registerProvider(locationLibraryProvider({ assets: assetStore, stateOf }));
  const sharedOperations = sharedLocationOperations({ library: () => library.service });
  const allOperations = [...operations, ...sharedOperations];
  m.runner.registerComponent("loc");
  m.reducers.register("loc", locReducer);
  m.reducers.registerKind(locationReferenceKind);
  for (const spec of allOperations) m.runner.registerOperation(spec);

  const requestOf = (
    operation: string,
    params: Record<string, unknown>,
    call: CallOptions,
  ): RunRequest => ({
    project: call.project ?? project,
    operation,
    params,
    inputs:
      call.refs ??
      Object.entries(call.inputs ?? {}).flatMap(([role, assets]) =>
        assets.map((asset) => ({ role, ref: { asset } })),
      ),
    ...(call.agent === true ? agentOrigin() : userOrigin()),
  });

  const f = {
    modules: m,
    project,
    other,
    operations: allOperations,
    library: library.service,
    blobs,
    defined,
    upload(name: string, mime = "image/png", inProject: ProjectId = project): AssetId {
      return m.assets.importAsset(
        inProject,
        new TextEncoder().encode(`${mime} ${name}`),
        { mime, name },
        null,
      );
    },
    run(
      operation: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<RunResult> {
      return m.runner.run(requestOf(operation, params, call));
    },
    propose(
      operation: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<ProjectRecord> {
      return m.runner.propose({ ...requestOf(operation, params, call), ...agentOrigin() });
    },
    async make(
      name: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<RecordId> {
      const result = await f.run(LOC_OPERATIONS.create, { name, ...params }, call);
      return defined(result.record).id;
    },
    slice(inProject: ProjectId = project): LocSlice {
      return standIn<LocSlice>(m.reducers.getState(inProject).components.loc);
    },
    item(id: RecordId, inProject: ProjectId = project): LocationItem {
      return defined(f.slice(inProject).items[id]);
    },
    async decide(
      proposal: ProjectRecord,
      decision: "accept" | "reject",
      callProject: ProjectId = project,
    ): Promise<{ result: RunResult | null }> {
      if (decision === "reject") return { result: null };
      const result = await m.runner.run({
        ...userOrigin(),
        project: callProject,
        operation: String(proposal.params["operation"]),
        params: standIn<Record<string, unknown>>(proposal.params["params"]),
        inputs: standIn<RunRequest["inputs"]>(proposal.params["inputs"]),
        based_on: standIn<RecordId | null>(proposal.params["based_on"] ?? null),
        supersedes: standIn<RecordId[]>(proposal.params["supersedes"] ?? []),
      });
      return { result };
    },
    async undo(id: ProjectId = project): Promise<void> {
      await m.store.lock(id, () => m.history.undo(id));
    },
    async redo(id: ProjectId = project): Promise<void> {
      await m.store.lock(id, () => m.history.redo(id));
    },
  };
  return f;
}
