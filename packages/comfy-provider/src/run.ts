/**
 * One graph run on a ComfyUI server, as the catalog contract (`CatalogEntry.run` of `@cs/catalog/types`) describes
 * it: upload the media inputs into a copy of the graph, submit the copy, then follow the run until the server's end
 * state is known and collect its outputs into the caller's directory. Following is its own generator, {@link follow},
 * so that `resume` ({@link resumeGraph}) can follow a run that was submitted before a restart.
 *
 * Completion is decided by polling `ComfyBackend.result`; the socket only adds progress and a hint to poll at once.
 * Every text that leaves goes through the server's scrubber and is cut (`text.ts`). The design is
 * `docs/PLAN_4-2.md` "실행".
 *
 * @module @cs/comfy-provider/run
 */
import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RequestRejected, type Graph, type GraphRequest, type GraphRunEvent } from "@cs/catalog";
import type { RunOptions } from "@cs/catalog/types";
import {
  capBytes,
  ComfyError,
  ComfyUnknownJobError,
  ComfyValidationError,
  MAX_OUTPUT_BYTES,
  type CancelOutcome,
  type ComfyBackend,
} from "@cs/comfy/backend";
import {
  classifyOutput,
  extensionOf,
  type HistoryResult,
  type OutputFile,
} from "@cs/comfy/protocol";
import { openProgressFeed, type ProgressFeed } from "./socket.ts";
import { clean, cut, failure, rawMessage, stopReason, throwIfStopped, type Scrub } from "./text.ts";

/** The largest media input a run uploads, in bytes. */
export const MAX_INPUT_BYTES = 512 * 1024 * 1024;

/** How a run waits; every value but `lostCheckEvery` is in milliseconds. Tests pass small ones. */
export interface RunTimings {
  /** The interval between polls when the run has just started. */
  pollFirstMs: number;
  /** The interval between polls once the run has gone on for `pollRampMs`. */
  pollMaxMs: number;
  /** How long a run goes on before its poll interval reaches `pollMaxMs`; it grows evenly until then. */
  pollRampMs: number;
  /** The wait before the next poll after a poll failed. */
  pollRetryMs: number;
  /** How long polls may fail one after another before the run fails. */
  unreachableMs: number;
  /** After a stop that did not cancel the run at once, how long the run waits for the server's end state. */
  cancelWaitMs: number;
  /**
   * A count, not a time: while polls answer "not finished yet", every this many of them the run asks the server
   * whether it still has the run (`ComfyBackend.knows`). See {@link follow}.
   */
  lostCheckEvery: number;
}

/** The timings of a real server. */
export const DEFAULT_TIMINGS: RunTimings = {
  pollFirstMs: 1000,
  pollMaxMs: 3000,
  pollRampMs: 60_000,
  pollRetryMs: 5000,
  unreachableMs: 15 * 60_000,
  cancelWaitMs: 30_000,
  lostCheckEvery: 10,
};

/** The message a run rejects with once the server has no trace of it. */
export const LOST_RUN_MESSAGE =
  "The ComfyUI server no longer has the run (it may have restarted, or its history was cleared).";

/** How many `false` answers of `knows` in a row end a run as lost. */
const LOST_ANSWERS = 2;

/** What a run needs from the server it runs on. */
export interface RunServer {
  /** The server's backend, built once for the run. */
  backend: ComfyBackend;
  /** Removes the server's secrets from a text. */
  scrub: Scrub;
}

/** What a run needs besides the server. */
export interface RunEnvironment {
  timings: RunTimings;
  /** Reports what the run does not fail for (a lost output, a failed release); the text is already scrubbed. */
  log: (message: string) => void;
  /** The clock; `Date.now` by default. */
  now?: () => number;
}

/**
 * Run one graph request.
 * @param open - opens the server for this run (`csComfyServers.open`); called only once the iteration starts.
 * @param request - the graph and its media inputs; never changed.
 * @param options - the output directory, the asset reader and the stop signal.
 * @param environment - the timings and the log.
 * @returns the events of the run; see `CatalogEntry.run`.
 */
export async function* runGraph(
  open: () => Promise<RunServer>,
  request: GraphRequest,
  options: RunOptions,
  environment: RunEnvironment,
): AsyncGenerator<GraphRunEvent> {
  const { signal } = options;
  // A call that was stopped before it started submits nothing.
  throwIfStopped(signal);
  let server: RunServer;
  try {
    server = await open();
  } catch (error) {
    // The registry's sentences name no secret; they are only cut.
    throw failure(error, (text) => text, "The ComfyUI server could not be opened:");
  }
  const { backend, scrub } = server;

  // Never change the caller's graph: the copy is what the server gets.
  const graph: Graph = structuredClone(request.graph);
  await uploadMedia(backend, scrub, graph, request, options);
  throwIfStopped(signal);

  const clientId = randomUUID();
  const feed = openProgressFeed(backend, clientId, environment.log);
  let run: string | null = null;
  let followed = false;
  try {
    try {
      run = await backend.queuePrompt(graph, clientId);
    } catch (error) {
      if (refusedGraph(error)) {
        // The server queued the outputs that did validate. A graph with a node that fails validation is refused
        // whole, so that part is taken off the server before the refusal is reported.
        if (error instanceof ComfyValidationError && error.promptId !== null)
          await backend.cancel(error.promptId).catch(() => undefined);
        throw new RequestRejected(problemsOf(error, scrub));
      }
      throw failure(error, scrub, "The ComfyUI server did not take the run:");
    }
    feed?.bind(run);
    yield { kind: "queued", run, graph };
    followed = true;
    yield* follow(server, run, options, environment, { feed });
  } finally {
    feed?.close();
    // The caller left its loop right after `queued`: the run is on the server and is asked to stop, without waiting.
    if (run !== null && !followed) void backend.cancel(run).catch(() => undefined);
  }
}

/**
 * Follow a run that the server accepted earlier, before a restart: `CatalogEntry.resume`. The events are those of
 * {@link follow}, under the same rules of a stop, an early end and a failure. No progress socket is opened: ComfyUI
 * sends a run's progress frames only to the client that queued it, so a resumed run on a server with a socket (`local`,
 * `cloud`) only learns its end state and collects its outputs; a backend that reports progress in its polls (`modal`)
 * still shows it. A signal that is already aborted when the iteration starts is a stop like any other: the run
 * exists on the server, so it is asked once to cancel and the run ends by the server's answer.
 * @param open - opens the server for this run (`csComfyServers.open`); called only once the iteration starts.
 * @param run - the run ID the server gave when the run was queued.
 * @param options - the output directory and the stop signal.
 * @param environment - the timings and the log.
 * @returns the events of the run after `queued`.
 */
export async function* resumeGraph(
  open: () => Promise<RunServer>,
  run: string,
  options: Pick<RunOptions, "dir" | "signal">,
  environment: RunEnvironment,
): AsyncGenerator<GraphRunEvent> {
  let server: RunServer;
  try {
    server = await open();
  } catch (error) {
    // Without the server the run cannot be asked to stop; a stopped call still rejects as a stop.
    throwIfStopped(options.signal);
    throw failure(error, (text) => text, "The ComfyUI server could not be opened:");
  }
  yield* follow(server, run, options, environment, { resumed: true });
}

/** How {@link follow} follows a run besides its options. */
export interface FollowMode {
  /** The run's progress socket, bound to the run; none by default. The caller closes it. */
  feed?: ProgressFeed | null;
  /** The run was queued before a restart: the server is asked at the first unfinished poll whether it still has it. */
  resumed?: boolean;
}

/**
 * Upload the media inputs of a request and write the names the server gave into the graph copy.
 * @param backend - the server's backend.
 * @param scrub - the server's scrubber.
 * @param graph - the copy of the request's graph; changed in place.
 * @param request - the request.
 * @param options - the asset reader and the stop signal.
 * @throws RequestRejected when an input names a node the graph does not have or an asset is too large; an `Error`
 *   when an upload fails or the signal aborts.
 */
async function uploadMedia(
  backend: ComfyBackend,
  scrub: Scrub,
  graph: Graph,
  request: GraphRequest,
  options: RunOptions,
): Promise<void> {
  // Every refusal that needs no server comes before the first upload.
  const problems: string[] = [];
  for (const item of request.media) {
    if (!Object.hasOwn(graph, item.node)) {
      problems.push(`The graph has no node ${cut(item.node, 80)} for a media input.`);
      continue;
    }
    const size = options.assets.get(item.asset).size_bytes;
    if (size !== undefined && size > MAX_INPUT_BYTES) problems.push(tooLarge(item.node));
  }
  if (problems.length > 0) throw new RequestRejected(problems);

  const uploaded = new Map<string, string>();
  for (const item of request.media) {
    throwIfStopped(options.signal);
    const node = graph[item.node];
    if (node === undefined) continue;
    let value = uploaded.get(item.asset);
    if (value === undefined) {
      const facts = options.assets.get(item.asset);
      const blob = await readInputBlob(options.assets, item.asset, facts.mime);
      if (blob.size > MAX_INPUT_BYTES) throw new RequestRejected([tooLarge(item.node)]);
      try {
        value = await backend.uploadImage(blob, uploadName(item.asset, facts.name, facts.mime), {
          overwrite: true,
        });
      } catch (error) {
        throw failure(error, scrub, "A media input could not be uploaded to the ComfyUI server:");
      }
      uploaded.set(item.asset, value);
    }
    node.inputs[item.input] = value;
  }
}

/**
 * Open an input asset as a `Blob` without copying its bytes: from its file on disk when the
 * store has one, else from a view over the returned `Uint8Array` when backed by an `ArrayBuffer`.
 */
async function readInputBlob(
  assets: RunOptions["assets"],
  asset: GraphRequest["media"][number]["asset"],
  mime: string,
): Promise<Blob> {
  const localPath = assets.path?.(asset) ?? null;
  if (localPath !== null) {
    try {
      return await openAsBlob(localPath, { type: mime });
    } catch {
      // Fall back to reading bytes when the store path cannot be opened directly.
    }
  }
  const bytes = assets.read(asset);
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Blob([new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)], {
      type: mime,
    });
  }
  return new Blob([Uint8Array.from(bytes)], { type: mime });
}

/**
 * @param node - the node the input goes to.
 * @returns the refusal of a media input that is too large.
 */
function tooLarge(node: string): string {
  return `The media input for node ${cut(node, 80)} is larger than ${String(MAX_INPUT_BYTES / 1024 / 1024)} MB.`;
}

/**
 * The name a media input is uploaded under: made from the asset ID, so that the same asset gets the same name.
 * @param asset - the asset ID.
 * @param name - the asset's display name, for its extension.
 * @param mime - the asset's media type, for the extension when the name has none.
 * @returns `cs_<first 16 characters of the ID>.<extension>`.
 */
export function uploadName(asset: string, name: string, mime: string): string {
  const id = asset.replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "asset";
  const subtype = /^[a-z]+\/([a-z0-9]{1,8})$/i.exec(mime)?.[1]?.toLowerCase();
  const extension = extensionOf(name) || subtype || "bin";
  return `cs_${id}.${extension}`;
}

/**
 * Whether a submission failed because the server found the graph invalid: ComfyUI answers a graph that fails its
 * validation with HTTP 400, and one of which only some output nodes fail with 200 and the node errors
 * (`ComfyValidationError`, with the prompt it queued for the rest).
 * @param error - what `queuePrompt` threw.
 * @returns true for a refusal; false for a failure to reach or read the server.
 */
function refusedGraph(error: unknown): boolean {
  if (error instanceof ComfyValidationError) return true;
  return error instanceof ComfyError && error.status === 400;
}

/**
 * @param error - a refusal.
 * @param scrub - the server's scrubber.
 * @returns the problems of the refusal, one per line of its message.
 */
function problemsOf(error: unknown, scrub: Scrub): string[] {
  return rawMessage(error)
    .split("\n")
    .map((line) => clean(line, scrub).trim())
    .filter((line) => line !== "");
}

/**
 * Wakes a waiting loop early. One `wake` before a `wait` makes that wait return at once.
 */
interface Waker {
  wait(ms: number): Promise<void>;
  wake(): void;
  dispose(): void;
}

/** @returns a waker. */
function createWaker(): Waker {
  let pending = false;
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const next = release;
    release = null;
    next?.();
  };
  return {
    wait(ms) {
      if (pending) {
        pending = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        release = resolve;
        timer = setTimeout(settle, Math.max(0, ms));
      });
    },
    wake() {
      if (release === null) pending = true;
      else settle();
    },
    dispose() {
      pending = false;
      settle();
    },
  };
}

/**
 * Follow a run that the server accepted: the events after `queued`. The run ends with `done` once its outputs are
 * written; it rejects when the server failed it, when the server cannot be reached for `unreachableMs`, and on a
 * stop unless the server had already finished the run. Ending the iteration early asks the server to cancel a run
 * whose end is not known, once, without waiting.
 *
 * A self-hosted server answers a run it never heard of as still pending, so a server that restarted would be polled
 * forever. Where the backend can tell (`ComfyBackend.knows`), the run asks it whether it still has the run: at every
 * `lostCheckEvery`-th poll that answers "not finished yet", and also at the first such poll of a resumed run. Two
 * `false` answers in a row end the run with {@link LOST_RUN_MESSAGE}, and no cancel is sent (there is nothing to
 * cancel); a `true` answer starts the count again, and a question that fails is no answer (it is logged). A stop that
 * comes first still ends the run as a stop.
 * @param server - the server's backend and scrubber.
 * @param run - the run ID the server gave.
 * @param options - the output directory and the stop signal.
 * @param environment - the timings, the log and the clock.
 * @param mode - the progress socket, and whether the run is resumed.
 * @returns the events of the run after `queued`.
 */
export async function* follow(
  server: RunServer,
  run: string,
  options: Pick<RunOptions, "dir" | "signal">,
  environment: RunEnvironment,
  mode: FollowMode = {},
): AsyncGenerator<GraphRunEvent> {
  const { backend, scrub } = server;
  const { timings, log } = environment;
  const feed = mode.feed ?? null;
  const resumed = mode.resumed === true;
  const now = environment.now ?? Date.now;
  const { signal } = options;
  const waker = createWaker();
  const onAbort = (): void => {
    waker.wake();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  feed?.listen(() => {
    waker.wake();
  });

  const startedAt = now();
  /** The server's end state is known: nothing to cancel. */
  let ended = false;
  /** The server was asked to cancel, once. */
  let cancelSent = false;
  /** After a stop that did not cancel at once: when the run gives up on learning the end state. */
  let stopDeadline: number | null = null;
  let failingSince: number | null = null;
  let lastPolled = "";
  /** A resumed run polls at once: it may have finished while nobody followed it. */
  let nextPoll = resumed ? startedAt : startedAt + timings.pollFirstMs;
  /** How many polls answered "not finished yet". */
  let pendingPolls = 0;
  /** How many `false` answers of `knows` came in a row. */
  let lostAnswers = 0;

  try {
    for (;;) {
      if (feed !== null) {
        const taken = feed.take();
        for (const event of taken.events) yield event;
        if (taken.ended) nextPoll = Math.min(nextPoll, now());
      }
      if (signal?.aborted === true && !cancelSent) {
        cancelSent = true;
        const outcome = await cancelOnce(backend, run, scrub, log);
        if (outcome === "canceled") {
          ended = true;
          throw stopReason(signal);
        }
        // `running`, `finished`, or not known: the polls tell the end state, for a while.
        stopDeadline = now() + timings.cancelWaitMs;
        nextPoll = now();
      }
      if (stopDeadline !== null && signal !== undefined && now() >= stopDeadline) {
        throw stopReason(signal);
      }
      if (now() >= nextPoll) {
        let result: HistoryResult | null = null;
        try {
          result = await backend.result(run);
          failingSince = null;
        } catch (error) {
          if (error instanceof ComfyUnknownJobError) {
            failingSince = null;
            lostAnswers += 1;
            if (lostAnswers >= LOST_ANSWERS) {
              // The server has no run to cancel.
              ended = true;
              throwIfStopped(signal);
              throw new Error(LOST_RUN_MESSAGE, { cause: error });
            }
            nextPoll = now() + timings.pollRetryMs;
          } else {
            failingSince ??= now();
            if (stopDeadline === null && now() - failingSince >= timings.unreachableMs) {
              throw failure(error, scrub, "The ComfyUI server stopped answering about the run:");
            }
            nextPoll = now() + timings.pollRetryMs;
          }
        }
        if (result !== null) {
          if (backend.knows === undefined) lostAnswers = 0;
          if (result.state === "succeeded") {
            ended = true;
            // What the server noted about the run (an output it could not keep) is its own words: scrubbed first.
            for (const warning of result.warnings ?? []) {
              log(clean(`The ComfyUI server noted about run ${run}: ${warning}`, scrub));
            }
            yield* collect(server, run, result.files, options.dir, log);
            yield { kind: "done" };
            return;
          }
          if (result.state === "failed" || result.state === "interrupted") {
            ended = true;
            throwIfStopped(signal);
            throw result.state === "failed"
              ? new Error(clean(result.error, scrub) || "The run failed on the ComfyUI server.")
              : new Error("The run was interrupted on the ComfyUI server.");
          }
          const progress = result.progress;
          if (progress !== undefined && progress !== null) {
            const key = JSON.stringify(progress);
            if (key !== lastPolled) {
              lastPolled = key;
              yield {
                kind: "progress",
                node: progress.node,
                value: progress.value,
                max: progress.max,
              };
            }
          }
          pendingPolls += 1;
          const every = Math.max(1, timings.lostCheckEvery);
          if (
            backend.knows !== undefined &&
            ((resumed && pendingPolls === 1) || pendingPolls % every === 0)
          ) {
            let known: boolean | null = null;
            try {
              known = await backend.knows(run);
            } catch (error) {
              log(
                clean(
                  `The ComfyUI server could not tell whether it still has run ${run}: ${rawMessage(error)}`,
                  scrub,
                ),
              );
            }
            if (known === true) lostAnswers = 0;
            if (known === false) lostAnswers += 1;
            if (lostAnswers >= LOST_ANSWERS) {
              // The server has no run to cancel.
              ended = true;
              throwIfStopped(signal);
              throw new Error(LOST_RUN_MESSAGE);
            }
          }
          nextPoll = now() + pollInterval(now() - startedAt, timings);
        }
      }
      const wakeAt = Math.min(nextPoll, stopDeadline ?? Number.POSITIVE_INFINITY);
      await waker.wait(wakeAt - now());
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    feed?.listen(() => undefined);
    waker.dispose();
    // The caller left its loop, or following failed, before the end was known: the server is asked to stop the run.
    if (!ended && !cancelSent) void backend.cancel(run).catch(() => undefined);
  }
}

/**
 * Ask the server once to cancel a run.
 * @returns the server's answer, or null when it could not tell (the run is then followed for a while).
 */
async function cancelOnce(
  backend: ComfyBackend,
  run: string,
  scrub: Scrub,
  log: (message: string) => void,
): Promise<CancelOutcome | null> {
  try {
    return await backend.cancel(run);
  } catch (error) {
    log(clean(`The ComfyUI server could not cancel the run: ${rawMessage(error)}`, scrub));
    return null;
  }
}

/**
 * @param elapsed - how long the run has gone on.
 * @param timings - the timings.
 * @returns the interval to the next poll: `pollFirstMs`, growing evenly to `pollMaxMs` over `pollRampMs`.
 */
export function pollInterval(elapsed: number, timings: RunTimings): number {
  const share =
    timings.pollRampMs <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / timings.pollRampMs));
  return Math.round(timings.pollFirstMs + (timings.pollMaxMs - timings.pollFirstMs) * share);
}

/**
 * Write the outputs of a finished run into the directory, each complete before its event. Saved outputs win; the
 * server's temporary outputs come only when it saved none. An output that cannot be downloaded is left out and
 * logged; the run fails when none of its outputs could be. Once every output is written, the server's copy is
 * released where the backend keeps one.
 * @param server - the server's backend and scrubber.
 * @param run - the run ID.
 * @param files - the output files the server listed.
 * @param dir - the caller's directory.
 * @param log - reports a lost output or a failed release.
 * @returns the `output` events.
 */
async function* collect(
  server: RunServer,
  run: string,
  files: OutputFile[],
  dir: string,
  log: (message: string) => void,
): AsyncGenerator<GraphRunEvent> {
  const { backend, scrub } = server;
  const saved = files.filter((file) => file.type !== "temp");
  const chosen = saved.length > 0 ? saved : files;
  let lost: unknown = null;
  let lostCount = 0;
  for (const [index, file] of chosen.entries()) {
    let path: string;
    try {
      path = await writeOutput(backend, file, dir, index);
    } catch (error) {
      lost = error;
      lostCount += 1;
      log(clean(`An output of run ${run} could not be downloaded: ${rawMessage(error)}`, scrub));
      continue;
    }
    yield {
      kind: "output",
      node: file.nodeId,
      name: clean(file.filename, scrub),
      mime: classifyOutput(file.filename).mime,
      path,
      preview: file.type === "temp",
    };
  }
  if (lostCount > 0 && lostCount === chosen.length) {
    throw failure(lost, scrub, "The outputs of the run could not be downloaded:");
  }
  if (lostCount === 0 && backend.releaseOutputs !== undefined) {
    try {
      await backend.releaseOutputs(run, chosen);
    } catch (error) {
      log(
        clean(
          `The server's copy of the outputs of run ${run} was not released: ${rawMessage(error)}`,
          scrub,
        ),
      );
    }
  }
}

/**
 * Download one output file into the directory under a name no other file there has.
 * @param backend - the server's backend.
 * @param file - the output file.
 * @param dir - the directory.
 * @param index - the file's place among the run's outputs, which starts its name.
 * @returns the path of the complete file.
 * @throws Error when the download fails or the file is larger than `MAX_OUTPUT_BYTES`; nothing is left behind then.
 */
async function writeOutput(
  backend: ComfyBackend,
  file: OutputFile,
  dir: string,
  index: number,
): Promise<string> {
  const { body } = await backend.view(file);
  const base = `${String(index + 1)}-${safeFileName(file.filename)}`;
  const capped = body.pipeThrough(capBytes(MAX_OUTPUT_BYTES));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const path = join(dir, attempt === 0 ? base : `${String(attempt)}-${base}`);
    try {
      // `wx`: never write over a file the directory already holds.
      await writeFile(path, capped, { flag: "wx" });
      return path;
    } catch (error) {
      if (errorCode(error) === "EEXIST") continue;
      await rm(path, { force: true });
      throw error;
    }
  }
  await capped.cancel().catch(() => undefined);
  throw new Error("The output directory has no free name left.");
}

/**
 * @param error - a thrown value.
 * @returns its `code`, such as `EEXIST`, or null.
 */
function errorCode(error: unknown): string | null {
  if (!(error instanceof Error) || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

/**
 * @param name - an output's file name as the server gave it, possibly with folders.
 * @returns a file name of letters, digits, `.`, `_` and `-`, at most 100 characters, that is never hidden.
 */
export function safeFileName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? "";
  const safe = last.replace(/[^A-Za-z0-9._-]/g, "_").slice(-100);
  return safe === "" || safe.startsWith(".") ? `output${safe}` : safe;
}
