/**
 * An in-memory `ComfyBackend` for tests: no network, a server whose runs the test settles by hand (or makes it forget,
 * as a restarted server does). It records every graph it was sent, every upload, cancel, release and `knows`
 * question, and it can open a stand-in progress socket that the test sends frames through.
 *
 * @module @cs/comfy-provider/testing/fake-backend
 */
import {
  ComfyError,
  ComfyUnknownJobError,
  type CancelOutcome,
  type ComfyBackend,
  type SystemStats,
  type UploadOptions,
  type ViewRef,
} from "@cs/comfy/backend";
import type { HistoryResult, OutputFile, SavedWorkflow, ServerRun } from "@cs/comfy/protocol";
import type { ApiGraph, ObjectInfo } from "@cs/comfy/workflow";
import { standIn } from "./support.ts";

/** A stand-in for the backend's progress socket. */
export class FakeSocket extends EventTarget {
  binaryType = "blob";
  closed = false;

  /**
   * Deliver one text frame, as the server would.
   * @param frame - the frame, encoded as JSON.
   */
  send(frame: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }

  /** Deliver an error, as a failing socket does. */
  fail(): void {
    this.dispatchEvent(new Event("error"));
  }

  close(): void {
    this.closed = true;
  }
}

/** What the fake does; every field may be changed while a test runs. */
export interface FakeBackendOptions {
  /** Whether the backend has `openSocket`. */
  socket?: boolean;
  /** Whether `openSocket` throws. */
  socketThrows?: boolean;
  /** Whether the backend has `releaseOutputs`, `listHistory`, `listModels`, `modelMetadata` and the saved-workflow lookups. */
  extras?: boolean;
  /** Whether the backend has `knows`. */
  knows?: boolean;
  /** Whether the backend has `releaseOutputs` (also given by `extras`). */
  release?: boolean;
  /**
   * When set, `result()` answers a run the server does not know (never queued nor settled, or forgotten) as failed
   * with this message, as a Modal gateway answers an unknown call (404). Otherwise such a run is pending, as a
   * self-hosted ComfyUI answers it.
   */
  unknownFails?: string;
  /**
   * When true, `result()` rejects with `ComfyUnknownJobError` for a run the server does not know (never queued nor
   * settled, or forgotten), as Comfy Cloud `/api/job/{id}/status` answers 404.
   */
  unknownNotFound?: boolean;
}

/** The server kinds a run goes to, as {@link backendLike} shapes them. */
export type RunnableKind = "local" | "cloud" | "modal";

/**
 * A fake backend with the capabilities of one kind's real backend (`@cs/comfy`): `local` has a socket and `knows`;
 * `cloud` has a socket and rejects unknown runs with `ComfyUnknownJobError` (404); `modal` has no socket (progress
 * rides on the polls: settle a run `pending` with a `progress`), releases its outputs, and answers an unknown run
 * as failed.
 * @param kind - the kind.
 * @returns the backend.
 */
export function backendLike(kind: RunnableKind): FakeBackend {
  if (kind === "local") return new FakeBackend({ socket: true, knows: true });
  if (kind === "cloud") return new FakeBackend({ socket: true, unknownNotFound: true });
  return new FakeBackend({ release: true, unknownFails: "Modal이 이 작업을 찾지 못했습니다" });
}

/** The fake backend and its records. */
export class FakeBackend implements ComfyBackend {
  /** What `systemStats()` answers; an Error is thrown. */
  stats: SystemStats | Error = {
    comfyuiVersion: "0.3.0",
    pythonVersion: "3.12.1",
    os: "posix",
    devices: [{ name: "cuda:0 Fake GPU", type: "cuda", vramTotal: 8, vramFree: 4 }],
  };
  /** What `listNodeClasses()` answers; an Error is thrown. */
  catalog: ObjectInfo | Error = {};
  /** When set, `queuePrompt` throws it. */
  refuse: Error | null = null;
  /** When set, `uploadImage` throws it. */
  uploadError: Error | null = null;
  /** When set, `result()` throws it. */
  pollError: Error | null = null;
  /** What `cancel()` answers; an Error is thrown. */
  cancelAnswer: CancelOutcome | Error = "canceled";
  /** The bytes of each output file, by file name; a missing name fails `view`. */
  files = new Map<string, Uint8Array>();
  /** What `result()` answers for a run, by run ID; `pending` until the test settles it. */
  readonly results = new Map<string, HistoryResult>();

  /** Every graph that was submitted, with its client ID, in order. */
  readonly queued: Array<{ graph: ApiGraph; clientId: string }> = [];
  /** Every upload: the file name, the media type, whether overwrite was requested, and the bytes. */
  readonly uploads: Array<{ name: string; type: string; overwrite: boolean; bytes: Uint8Array }> =
    [];
  /** The run IDs `cancel` was called with, in order. */
  readonly cancelled: string[] = [];
  /** Every `releaseOutputs` call. */
  readonly released: Array<{ run: string; files: OutputFile[] }> = [];
  /** How many times `result()` was called. */
  polls = 0;
  /** The sockets `openSocket` opened, by client ID. */
  readonly sockets = new Map<string, FakeSocket>();
  /** The runs the server has forgotten, as after a restart: `knows` answers false for them. See {@link forget}. */
  readonly forgotten = new Set<string>();
  /** Answers `knows` gives first, in order, before it answers from {@link forgotten}; an Error is thrown. */
  readonly knowsAnswers: Array<boolean | Error> = [];
  /** The run IDs `knows` was asked about, in order. */
  readonly asked: string[] = [];

  openSocket?: (clientId: string) => WebSocket;
  knows?: (promptId: string) => Promise<boolean>;
  releaseOutputs?: (promptId: string, files: OutputFile[]) => Promise<void>;
  listHistory?: (limit: number) => Promise<ServerRun[]>;
  listModels?: (folder: string) => Promise<string[]>;
  modelMetadata?: (folder: string, file: string) => Promise<Record<string, string> | null>;
  listSavedWorkflows?: () => Promise<SavedWorkflow[]>;
  readSavedWorkflow?: (path: string) => Promise<unknown>;

  /** Hooks a test sets to see a call as it happens. */
  onQueued: ((run: string) => void) | null = null;
  onPoll: ((run: string) => void) | null = null;

  private counter = 0;
  /** Every run the server took or was told of; see {@link FakeBackendOptions.unknownFails}. */
  private readonly taken = new Set<string>();
  private readonly options: FakeBackendOptions;

  /** @param options - what the fake has. */
  constructor(options: FakeBackendOptions = {}) {
    this.options = options;
    if (options.socket === true) {
      this.openSocket = (clientId) => {
        if (this.options.socketThrows === true) throw new Error("no socket");
        const socket = new FakeSocket();
        this.sockets.set(clientId, socket);
        return standIn<WebSocket>(socket);
      };
    }
    if (options.extras === true || options.release === true) {
      this.releaseOutputs = (promptId, files) => {
        this.released.push({ run: promptId, files });
        return Promise.resolve();
      };
    }
    if (options.extras === true) {
      this.listHistory = (limit) =>
        Promise.resolve(
          this.queued
            .map(({ graph }, index): ServerRun => ({
              promptId: `run-${String(index + 1)}`,
              queuedAt: new Date(Date.UTC(2026, 10, 30, 0, 0, index)),
              graph,
              outputs: [],
              status: "succeeded",
            }))
            .toReversed()
            .slice(0, limit),
        );
      this.listModels = (folder) => Promise.resolve([`${folder}/model.safetensors`]);
      this.modelMetadata = () => Promise.resolve({ "modelspec.title": "Model" });
      this.listSavedWorkflows = () =>
        Promise.resolve([
          { path: "demo/one.json", modifiedAt: new Date(Date.UTC(2026, 10, 30)), bytes: 12 },
        ]);
      this.readSavedWorkflow = (path) =>
        Promise.resolve(path === "demo/one.json" ? { nodes: [], links: [] } : null);
    }
    if (options.knows === true) {
      this.knows = (promptId) => {
        this.asked.push(promptId);
        const answer = this.knowsAnswers.shift() ?? !this.forgotten.has(promptId);
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      };
    }
  }

  /**
   * Forget a run, as a server that restarted does: `result()` answers it as pending again, as a self-hosted ComfyUI
   * answers a run it never heard of, and `knows` answers false.
   * @param run - the run ID.
   */
  forget(run: string): void {
    this.results.delete(run);
    this.forgotten.add(run);
  }

  /**
   * Settle a run: the next poll answers `result`.
   * @param run - the run ID.
   * @param result - what the server says about it.
   */
  settle(run: string, result: HistoryResult): void {
    this.taken.add(run);
    this.results.set(run, result);
  }

  /**
   * Make a run known to the server without settling it, as one queued before a restart is.
   * @param run - the run ID.
   */
  hold(run: string): void {
    this.taken.add(run);
  }

  /**
   * Give an output file bytes, so that `view` serves it.
   * @param name - the file name.
   * @param bytes - the bytes.
   */
  serve(name: string, bytes: Uint8Array): void {
    this.files.set(name, bytes);
  }

  /** @returns the socket of the last submission. */
  lastSocket(): FakeSocket | undefined {
    const clientId = this.queued.at(-1)?.clientId;
    return clientId === undefined ? undefined : this.sockets.get(clientId);
  }

  systemStats(): Promise<SystemStats> {
    return this.stats instanceof Error ? Promise.reject(this.stats) : Promise.resolve(this.stats);
  }

  objectInfo(classes: string[]): Promise<ObjectInfo> {
    const catalog = this.catalog;
    if (catalog instanceof Error) return Promise.reject(catalog);
    return Promise.resolve(
      Object.fromEntries(Object.entries(catalog).filter(([name]) => classes.includes(name))),
    );
  }

  listNodeClasses(): Promise<ObjectInfo> {
    return this.catalog instanceof Error
      ? Promise.reject(this.catalog)
      : Promise.resolve(this.catalog);
  }

  queuePrompt(graph: ApiGraph, clientId: string): Promise<string> {
    if (this.refuse !== null) return Promise.reject(this.refuse);
    this.counter += 1;
    const run = `run-${String(this.counter)}`;
    this.taken.add(run);
    this.queued.push({ graph, clientId });
    this.onQueued?.(run);
    return Promise.resolve(run);
  }

  result(promptId: string): Promise<HistoryResult> {
    this.polls += 1;
    this.onPoll?.(promptId);
    if (this.pollError !== null) return Promise.reject(this.pollError);
    const known = this.results.get(promptId);
    if (known !== undefined) return Promise.resolve(known);
    const unknown = !this.taken.has(promptId) || this.forgotten.has(promptId);
    if (this.options.unknownNotFound === true && unknown) {
      return Promise.reject(new ComfyUnknownJobError("ComfyUI 요청 실패 (404 Not Found)"));
    }
    const unknownFails = this.options.unknownFails;
    if (unknownFails !== undefined && unknown) {
      return Promise.resolve({ state: "failed", error: unknownFails });
    }
    return Promise.resolve({ state: "pending" });
  }

  cancel(promptId: string): Promise<CancelOutcome> {
    this.cancelled.push(promptId);
    const answer = this.cancelAnswer;
    if (answer instanceof Error) return Promise.reject(answer);
    if (answer === "canceled") this.results.set(promptId, { state: "interrupted" });
    return Promise.resolve(answer);
  }

  async uploadImage(file: Blob, filename: string, options?: UploadOptions): Promise<string> {
    if (this.uploadError !== null) throw this.uploadError;
    this.uploads.push({
      name: filename,
      type: file.type,
      overwrite: options?.overwrite === true,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return `uploaded/${filename}`;
  }

  view(file: ViewRef): Promise<{ body: ReadableStream<Uint8Array>; contentType: string | null }> {
    const bytes = this.files.get(file.filename);
    if (bytes === undefined) {
      return Promise.reject(new ComfyError(`출력 파일을 받지 못했습니다 (404)`, 404));
    }
    return Promise.resolve({
      body: new Blob([Uint8Array.from(bytes)]).stream(),
      contentType: null,
    });
  }
}

/**
 * @param nodeId - the node that wrote the file.
 * @param filename - the file name.
 * @param type - `output` for a saved file, `temp` for a preview.
 * @returns one output file as `result()` lists it.
 */
export function outputFile(nodeId: string, filename: string, type = "output"): OutputFile {
  return { nodeId, filename, subfolder: "", type };
}
