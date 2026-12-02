/**
 * A mounted project layer for the tests of the document operations: the real runner, reducer registry and history over
 * temporary folders, with the document operations and reducer registered on top of an in-memory asset store that keeps
 * the bytes and the media type it is given.
 */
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
import { documentOperations } from "../operations.ts";
import { decodeBlob } from "../text.ts";
import { docReducer, documentReferenceKind } from "../reducer.ts";
import { DOC_OPERATIONS, type DocItem, type DocSlice } from "../types.ts";

/** What a test says about one call beyond the operation and its params. */
export interface CallOptions {
  /** The uploaded file, by asset; the `file` input. */
  file?: AssetId;
  /** Call as an agent in a chat turn instead of as the user. */
  agent?: boolean;
  /** Explicit inputs in addition to or instead of `file`. */
  inputs?: RunRequest["inputs"];
}

/** A file in the fake store. */
interface Blob {
  mime: string;
  name: string;
  bytes: Uint8Array;
}

/**
 * Mount the project layer with the document component and a project.
 * @returns the handle the tests drive.
 */
export async function mount() {
  const m = startModules();
  const project: ProjectId = await createTestProject(m);
  const blobs = new Map<AssetId, Blob>();
  const lost = new Set<AssetId>();

  // The runner's fake store hashes the bytes into an ID; this one also keeps them with their media type.
  const importBytes = m.assets.importAsset.bind(m.assets);
  m.assets.importAsset = (target, source, meta, createdBy) => {
    const id = importBytes(target, source, meta, createdBy);
    if (source instanceof Uint8Array) {
      blobs.set(id, { mime: meta.mime, name: meta.name, bytes: source });
    }
    return id;
  };
  /** @returns the blob of an asset. */
  const blobOf = (asset: AssetId): Blob => {
    const blob = blobs.get(asset);
    if (blob === undefined) throw new ProjectError("unknown_asset", `Unknown asset ${asset}.`);
    return blob;
  };
  const operations = documentOperations({
    assets: () => ({
      has: (asset) => blobs.has(asset),
      get: (asset): AssetFacts => {
        const blob = blobOf(asset);
        return { mime: blob.mime, name: blob.name, size_bytes: blob.bytes.length };
      },
      // A lost blob is still in the store's index (`has`), but reading it throws a plain error, as the real store does
      // when the object file is gone.
      read: (asset) => {
        if (lost.has(asset)) throw new Error(`ENOENT: no such file for ${asset}`);
        return blobOf(asset).bytes;
      },
    }),
    latestVersion: (state, kind, id) => m.reducers.latestVersion(state, kind, id),
  });
  m.runner.registerComponent("doc");
  m.reducers.register("doc", docReducer);
  m.reducers.registerKind(documentReferenceKind);
  for (const spec of operations) m.runner.registerOperation(spec);

  /** @returns the request for a call. */
  const requestOf = (
    operation: string,
    params: Record<string, unknown>,
    call: CallOptions,
  ): RunRequest => ({
    project,
    operation,
    params,
    inputs:
      call.inputs ?? (call.file === undefined ? [] : [{ role: "file", ref: { asset: call.file } }]),
    ...(call.agent === true ? agentOrigin() : userOrigin()),
  });

  const f = {
    modules: m,
    project,
    operations,
    blobs,
    /** Assets whose bytes the fake store can no longer read, though it still lists them. */
    lost,
    defined,
    /** Put a file into the store, outside any project's records, and get its asset ID. */
    upload(bytes: Uint8Array | string, name = "notes.md", mime = "text/markdown"): AssetId {
      const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
      return m.assets.importAsset(project, data, { mime, name }, null);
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
    /** Make a document as the user; returns its ID. */
    async make(name: string, content: string, call: CallOptions = {}): Promise<RecordId> {
      const result = await f.run(DOC_OPERATIONS.create, { name, content }, call);
      return defined(result.record).id;
    },
    slice(): DocSlice {
      return defined(m.reducers.getState(project).components.doc, "the doc slice");
    },
    item(id: RecordId): DocItem {
      return defined(f.slice().items[id], "the document");
    },
    /** The text of a document, read from its blob. */
    textOf(id: RecordId): string {
      return decodeBlob(blobOf(defined(f.item(id).content, "the blob")).bytes);
    },
    /** The operations of the history list, newest first. */
    history(): Array<string | null> {
      return m.history.list({ project }).map((entry) => entry.record.operation);
    },
    async undo(): Promise<void> {
      await m.store.lock(project, () => m.history.undo(project));
    },
    /** How many records the project has written. */
    count(): number {
      return m.store.listRecords(project).length;
    },
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the test names the report type it expects.
    report<T>(result: RunResult): T {
      return standIn<T>(result.report);
    },
  };
  return f;
}
