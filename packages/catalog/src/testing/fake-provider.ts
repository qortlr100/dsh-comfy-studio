/**
 * A fake `graph` catalog entry for tests: no server, a scripted run. It follows the semantics that `CatalogEntry`
 * documents, so a consumer of the catalog can be tested end to end without a ComfyUI server.
 *
 * @module @cs/catalog/testing/fake-provider
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AssetId } from "@cs/project/types";
import { RequestRejected } from "../rejected.ts";
import type {
  CatalogEntry,
  Graph,
  GraphRequest,
  GraphRunEvent,
  RunOptions,
  SpeechFacts,
  SpeechFormat,
  SpeechRequest,
  SpeechRunEvent,
  SpeechVoice,
} from "../types.ts";

/** What the fake does; every field is optional. */
export interface FakeGraphOptions {
  /** The provider name of the key; default "fake". */
  provider?: string;
  /** The target of the key; default "one". */
  target?: string;
  /** `facts().label`; default "Fake server". */
  label?: string;
  /** What `validate()` resolves with; default []. */
  problems?: string[];
  /** When set, `run()` rejects with `RequestRejected(rejected)` before any event. */
  rejected?: string[];
  /** When set, `run()` rejects with `RequestRejected(rejectedLate)` after `queued`, as a job queue does. */
  rejectedLate?: string[];
  /** When set, `run()` rejects with `Error(failure)` after `queued` and one `progress`. */
  failure?: string;
  /** When set, `facts()` rejects with `Error(unreachable)`. */
  unreachable?: string;
  /** How many `output` events a run yields; default 1. */
  outputs?: number;
  /** After `queued`, the run waits for this promise before it goes on (so a test can abort in between). */
  hold?: Promise<void>;
  /** What the fake server says when the run's signal is aborted: "cancelled" (default) or "finished". */
  onAbort?: "cancelled" | "finished";
  /** Whether the entry has the optional lookups (nodeCatalog, listModelFiles, modelFileMetadata, listRuns, listSavedWorkflows, readSavedWorkflow). */
  lookups?: boolean;
  /** Whether the entry has `resume()`. */
  resumable?: boolean;
}

/** The fake entry and what it recorded. */
export interface FakeGraphEntry extends CatalogEntry<"graph"> {
  /** Every request `run()` received, in order. */
  readonly runs: GraphRequest[];
  /** Every asset the fake uploaded: the asset ID, the name it read and the byte length. */
  readonly uploads: Array<{ asset: AssetId; name: string; bytes: number }>;
  /** The run IDs the fake server was asked to cancel, each once. */
  readonly cancelled: string[];
}

/** The bytes of the tiny PNG every fake output file starts with. */
export const FAKE_PNG: Uint8Array = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/**
 * The bytes of one fake output file: the PNG, then the file's name, so that two outputs are two different files
 * (an asset store that names assets by their content keeps them apart).
 * @param name - the output's file name, such as `fake-1-2.png`.
 * @returns the bytes.
 */
export function fakeOutput(name: string): Uint8Array {
  return Uint8Array.from(Buffer.concat([FAKE_PNG, Buffer.from(name)]));
}

/**
 * Resolve when `signal` aborts.
 * @param signal - the signal, if any.
 * @returns a promise that never resolves without a signal, and a function that removes the listener.
 */
function whenAborted(signal: AbortSignal | undefined): { promise: Promise<void>; stop(): void } {
  if (signal === undefined) return { promise: new Promise<void>(() => undefined), stop() {} };
  if (signal.aborted) return { promise: Promise.resolve(), stop() {} };
  const { promise, resolve } = Promise.withResolvers<void>();
  const listening = new AbortController();
  signal.addEventListener("abort", () => resolve(), { once: true, signal: listening.signal });
  return {
    promise,
    stop: () => {
      listening.abort();
    },
  };
}

/**
 * Make a fake `graph` entry.
 * @param options - what the fake does.
 * @returns the entry; its `runs`, `uploads` and `cancelled` fill as it is used.
 */
export function fakeGraphEntry(options: FakeGraphOptions = {}): FakeGraphEntry {
  const outputCount = options.outputs ?? 1;
  const onAbort = options.onAbort ?? "cancelled";
  const runs: GraphRequest[] = [];
  const uploads: FakeGraphEntry["uploads"] = [];
  const cancelled: string[] = [];
  /** The graph the fake server accepted, by run ID, in the order the runs were queued. */
  const queuedGraphs = new Map<string, Graph>();
  let counter = 0;

  /** Steps 5 to 8 of a run: progress, the failure, the abort check, the outputs and `done`. */
  async function* finish(
    run: string,
    prefix: string,
    graph: Graph,
    runOptions: RunOptions,
  ): AsyncGenerator<GraphRunEvent> {
    const nodes = Object.keys(graph);
    let ended = false;
    // The server is asked once to cancel; whether it was still running decides what the iteration does next.
    const cancel = (): void => {
      if (!cancelled.includes(run)) cancelled.push(run);
    };
    const checkAbort = (): void => {
      const signal = runOptions.signal;
      if (signal?.aborted !== true) return;
      cancel();
      if (onAbort === "cancelled") {
        ended = true;
        throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
      }
    };
    try {
      checkAbort();
      if (options.rejectedLate !== undefined) {
        ended = true;
        throw new RequestRejected(options.rejectedLate);
      }
      yield { kind: "progress", node: nodes[0] ?? null, value: 1, max: 2 };
      if (options.failure !== undefined) {
        ended = true;
        throw new Error(options.failure);
      }
      for (let index = 1; index <= outputCount; index += 1) {
        checkAbort();
        const name = `${prefix}-${String(index)}.png`;
        const path = join(runOptions.dir, name);
        writeFileSync(path, fakeOutput(name));
        yield {
          kind: "output",
          node: nodes[nodes.length - 1] ?? "0",
          name,
          mime: "image/png",
          path,
          preview: false,
        };
      }
      ended = true;
      yield { kind: "done" };
    } finally {
      // The caller left its loop before the run ended: a stop, like an abort.
      if (!ended) cancel();
    }
  }

  async function* runGraph(
    request: GraphRequest,
    runOptions: RunOptions,
  ): AsyncGenerator<GraphRunEvent> {
    // A call that was stopped before it started submits nothing.
    if (runOptions.signal?.aborted === true) {
      const reason: unknown = runOptions.signal.reason;
      throw reason instanceof Error ? reason : new Error("aborted");
    }
    runs.push(request);
    if (options.rejected !== undefined) throw new RequestRejected(options.rejected);
    // Never change the caller's graph: the copy is what the "server" gets.
    const graph: Graph = structuredClone(request.graph);
    for (const item of request.media) {
      const node = graph[item.node];
      if (node === undefined) {
        throw new RequestRejected([`The graph has no node ${item.node} for the media input.`]);
      }
      const { name } = runOptions.assets.get(item.asset);
      const bytes = runOptions.assets.read(item.asset);
      uploads.push({ asset: item.asset, name, bytes: bytes.byteLength });
      node.inputs[item.input] = `uploaded-${name}`;
    }
    counter += 1;
    const number = counter;
    const id = `fake-run-${String(number)}`;
    queuedGraphs.set(id, graph);
    let handedOver = false;
    try {
      yield { kind: "queued", run: id, graph };
      if (options.hold !== undefined) {
        const aborted = whenAborted(runOptions.signal);
        try {
          await Promise.race([options.hold, aborted.promise]);
        } finally {
          aborted.stop();
        }
      }
      handedOver = true;
    } finally {
      // The caller left its loop right after `queued`: the run is on the server and must be cancelled.
      if (!handedOver && !cancelled.includes(id)) cancelled.push(id);
    }
    yield* finish(id, `fake-${String(number)}`, graph, runOptions);
  }

  const entry: FakeGraphEntry = {
    primitive: "graph",
    provider: options.provider ?? "fake",
    target: options.target ?? "one",
    description: "A fake server for tests.",
    runs,
    uploads,
    cancelled,
    facts() {
      if (options.unreachable !== undefined) return Promise.reject(new Error(options.unreachable));
      return Promise.resolve({
        label: options.label ?? "Fake server",
        kind: "fake",
        system: { version: "0.0.0" },
      });
    },
    validate(draft) {
      const problems = [...(options.problems ?? [])];
      if (Object.keys(draft.graph).length === 0) problems.push("The graph has no nodes.");
      return Promise.resolve(problems);
    },
    run: runGraph,
  };
  if (options.resumable === true) {
    entry.resume = async function* (runId, runOptions) {
      const graph = queuedGraphs.get(runId);
      if (graph === undefined) throw new Error(`The fake server has no run ${runId}.`);
      yield* finish(runId, `${runId}-resumed`, graph, runOptions);
    };
  }
  if (options.lookups === true) {
    entry.nodeCatalog = () => Promise.resolve({ FakeNode: { input: {}, output: [] } });
    entry.listModelFiles = (folder) => Promise.resolve([`${folder}-model.safetensors`]);
    entry.modelFileMetadata = () => Promise.resolve(null);
    entry.listSavedWorkflows = () =>
      Promise.resolve([{ path: "demo/fake.json", modifiedAt: null, bytes: null }]);
    entry.readSavedWorkflow = (path) =>
      Promise.resolve(
        path === "demo/fake.json"
          ? {
              nodes: [
                {
                  id: 1,
                  type: "FakeNode",
                  mode: 0,
                  inputs: [],
                  outputs: [],
                  widgets_values: [],
                  widgets_values_named: {},
                },
              ],
              links: [],
            }
          : null,
      );
    entry.listRuns = (limit) =>
      Promise.resolve(
        [...queuedGraphs]
          .map(([run, graph]) => ({ run, queuedAt: null, graph }))
          .toReversed()
          .slice(0, limit),
      );
  }
  return entry;
}

/**
 * Build a valid 16 kHz mono 16-bit PCM RIFF/WAVE buffer with audible sine samples so ffprobe,
 * ffmpeg, and media tools inspect and measure its real duration.
 * @param durationMs - length in milliseconds (default 250).
 * @param hz - sine frequency in Hz (default 440).
 * @returns complete WAV bytes.
 */
export function makeSpeechWav(durationMs = 250, hz = 440): Uint8Array {
  const sampleRate = 16_000;
  const samples = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * hz * i) / sampleRate) * 8000);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  return Uint8Array.from(buffer);
}

/** Options for {@link fakeSpeechEntry}. Every field is optional. */
export interface FakeSpeechOptions {
  provider?: string;
  target?: string;
  label?: string;
  model?: string;
  voices?: SpeechVoice[];
  formats?: SpeechFormat[];
  defaultFormat?: SpeechFormat;
  speedRange?: readonly [number, number] | null;
  supportsReferenceAudio?: boolean;
  problems?: string[];
  rejected?: string[];
  rejectedLate?: string[];
  failure?: string;
  unreachable?: string;
  hold?: Promise<void>;
  onAbort?: "cancelled" | "finished";
  /** Fixed bytes written per run; defaults to a distinct valid 16 kHz PCM WAV per run. */
  outputBytes?: Uint8Array;
}

/** A fake `speech` catalog entry recording its requests and cancellations. */
export interface FakeSpeechEntry extends CatalogEntry<"speech"> {
  readonly runs: SpeechRequest[];
  readonly cancelled: string[];
}

const MIME_BY_FORMAT: Record<SpeechFormat, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  opus: "audio/opus",
  aac: "audio/aac",
  flac: "audio/flac",
};

/**
 * Make a fake `speech` catalog entry for tests without a live TTS server.
 * @param options - behaviour overrides.
 * @returns the fake entry.
 */
export function fakeSpeechEntry(options: FakeSpeechOptions = {}): FakeSpeechEntry {
  const runs: SpeechRequest[] = [];
  const cancelled: string[] = [];
  let counter = 0;
  const voices = options.voices ?? [
    { id: "alloy", label: "Alloy" },
    { id: "nova", label: "Nova" },
  ];
  const formats = options.formats ?? ["wav", "mp3", "opus", "aac", "flac"];
  const defaultFormat = options.defaultFormat ?? "wav";
  const speedRange = options.speedRange === undefined ? ([0.25, 4] as const) : options.speedRange;
  const supportsReferenceAudio = options.supportsReferenceAudio ?? false;

  async function* runSpeech(
    request: SpeechRequest,
    runOptions: RunOptions,
  ): AsyncIterable<SpeechRunEvent> {
    if (runOptions.signal?.aborted) {
      throw runOptions.signal.reason instanceof Error
        ? runOptions.signal.reason
        : new Error("The run was cancelled.");
    }
    runs.push(structuredClone(request));
    if (options.rejected !== undefined) throw new RequestRejected(options.rejected);
    counter += 1;
    const id = `fake-speech-${String(counter)}`;
    let finished = false;
    try {
      yield { kind: "queued", run: id };
      if (options.rejectedLate !== undefined) throw new RequestRejected(options.rejectedLate);
      if (options.hold !== undefined) {
        const aborted = whenAborted(runOptions.signal);
        try {
          await Promise.race([options.hold, aborted.promise]);
        } finally {
          aborted.stop();
        }
      }
      if (runOptions.signal?.aborted) {
        if (options.onAbort !== "finished") {
          cancelled.push(id);
          finished = true;
          throw runOptions.signal.reason instanceof Error
            ? runOptions.signal.reason
            : new Error("The run was cancelled.");
        }
      }
      yield { kind: "progress", value: 1, max: 1 };
      if (options.failure !== undefined) {
        finished = true;
        throw new Error(options.failure);
      }
      const format = request.format ?? defaultFormat;
      const mime = MIME_BY_FORMAT[format];
      const name = `speech-${String(counter)}.${format}`;
      const path = join(runOptions.dir, name);
      const bytes = options.outputBytes ?? makeSpeechWav(250, 440 + ((counter - 1) % 8) * 30);
      writeFileSync(path, bytes);
      yield { kind: "output", name, mime, path };
      finished = true;
      yield { kind: "done" };
    } finally {
      if (!finished && !cancelled.includes(id)) cancelled.push(id);
    }
  }

  const facts = (): Promise<SpeechFacts> => {
    if (options.unreachable !== undefined) return Promise.reject(new Error(options.unreachable));
    return Promise.resolve({
      label: options.label ?? "Fake TTS",
      model: options.model ?? "fake-tts-1",
      voices: voices.map((voice) => ({ ...voice })),
      formats: [...formats],
      defaultFormat,
      speedRange,
      supportsReferenceAudio,
    });
  };

  return {
    primitive: "speech",
    provider: options.provider ?? "fake-tts",
    target: options.target ?? "default",
    description: "A fake speech synthesis provider for tests.",
    runs,
    cancelled,
    facts,
    validate(draft) {
      const problems = [...(options.problems ?? [])];
      if (draft.text.trim() === "") problems.push("Text is empty.");
      if (draft.voice.trim() === "") problems.push("Voice is empty.");
      else if (voices.length > 0 && !voices.some((v) => v.id === draft.voice.trim())) {
        problems.push(`Unknown voice ${JSON.stringify(draft.voice)}.`);
      }
      if (draft.hasReferenceAudio === true && !supportsReferenceAudio) {
        problems.push("This speech target does not accept reference_audio.");
      }
      return Promise.resolve(problems);
    },
    run: runSpeech,
  };
}
