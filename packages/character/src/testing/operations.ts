/**
 * A mounted project layer for the tests of the character operations: the real runner, reducer registry and history
 * over temporary folders, with the character operations and reducer registered on top of an in-memory asset store that
 * keeps the bytes and the media type it is given.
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
import { characterOperations } from "../operations.ts";
import { characterReferenceKind, charReducer } from "../reducer.ts";
import { characterLibraryProvider, sharedCharacterOperations } from "../shared.ts";
import { CHAR_OPERATIONS, type CharSlice, type CharacterItem } from "../types.ts";

/** What a test says about one call beyond the operation and its params. */
export interface CallOptions {
  /** The inputs by role, each a list of assets. */
  inputs?: Record<string, AssetId[]>;
  /** Explicit input references overriding `inputs`. */
  refs?: RunRequest["inputs"];
  /** Call as an agent in a chat turn instead of as the user. */
  agent?: boolean;
  /** The project to call in; the first project by default. */
  project?: ProjectId;
}

/** A file in the fake store. */
interface Blob {
  mime: string;
  name: string;
  bytes: Uint8Array;
}

/**
 * Mount the project layer with the character component and two projects.
 * @returns the handle the tests drive.
 */
export async function mount() {
  const m = startModules();
  const project: ProjectId = await createTestProject(m);
  const other: ProjectId = await createTestProject(m, "Other project");
  const blobs = new Map<AssetId, Blob>();

  // The runner's fake store hashes the bytes into an ID; this one also keeps them with their media type.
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
  const operations = characterOperations({ assets: assetStore, stateOf });
  const library = createMemoryLibrary();
  library.service.registerProvider(characterLibraryProvider({ assets: assetStore, stateOf }));
  const sharedOperations = sharedCharacterOperations({ library: () => library.service });
  const allOperations = [...operations, ...sharedOperations];
  m.runner.registerComponent("char");
  m.reducers.register("char", charReducer);
  m.reducers.registerKind(characterReferenceKind);
  for (const spec of allOperations) m.runner.registerOperation(spec);

  /** @returns the request for a call. */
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
    /** Put a file into the store, outside any project's records, and get its asset ID. */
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
    /** Propose as an agent: the record of `proj.propose`. */
    propose(
      operation: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<ProjectRecord> {
      return m.runner.propose({ ...requestOf(operation, params, call), ...agentOrigin() });
    },
    /** Make a character as the user; returns its ID. */
    async make(
      name: string,
      params: Record<string, unknown> = {},
      call: CallOptions = {},
    ): Promise<RecordId> {
      const result = await f.run(CHAR_OPERATIONS.create, { name, ...params }, call);
      return defined(result.record).id;
    },
    slice(id: ProjectId = project): CharSlice {
      return defined(m.reducers.getState(id).components.char, "the char slice");
    },
    item(id: RecordId, inProject?: ProjectId): CharacterItem {
      return defined(f.slice(inProject).items[id], "the character");
    },
    /** The operations of the history list, newest first. */
    history(): Array<string | null> {
      return m.history.list({ project }).map((entry) => entry.record.operation);
    },
    async undo(id: ProjectId = project): Promise<void> {
      await m.store.lock(id, () => m.history.undo(id));
    },
    async redo(id: ProjectId = project): Promise<void> {
      await m.store.lock(id, () => m.history.redo(id));
    },
    async decide(
      proposal: ProjectRecord,
      decision: "accept" | "reject",
      callProject: ProjectId = project,
    ): Promise<{ result: RunResult | null }> {
      if (decision === "reject") return { result: null };
      const op = standIn<string>(proposal.params["operation"]);
      const params = standIn<Record<string, unknown>>(proposal.params["params"]);
      const inputs = standIn<RunRequest["inputs"]>(proposal.params["inputs"]);
      return {
        result: await m.runner.run({
          ...userOrigin(),
          project: callProject,
          operation: op,
          params,
          inputs,
        }),
      };
    },
    /** How many records the project has written. */
    count(id: ProjectId = project): number {
      return m.store.listRecords(id).length;
    },
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the test names the report type it expects.
    report<T>(result: RunResult): T {
      return standIn<T>(result.report);
    },
  };
  return f;
}
