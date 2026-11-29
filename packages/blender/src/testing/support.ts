/**
 * Helpers of the Blender component's tests: timers that count what is still armed, a fake worker that closes with the
 * test, a client of it with small limits, and whether `python3` runs here.
 *
 * @module @cs/blender/testing/support
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import {
  createWorker,
  type TimerHandle,
  type Timers,
  type WorkerClient,
  type WorkerTiming,
} from "../client.ts";
import { FakeWorker, type FakeWorkerOptions } from "./fake-worker.ts";

/** Timers that know which of their timers are still armed. */
export interface CountingTimers {
  timers: Timers;
  /** @returns how many timers are armed now. */
  live(): number;
  /** @returns how many timers were set in all. */
  created(): number;
}

/** @returns timers over the process's own that count the armed ones. */
export function countingTimers(): CountingTimers {
  const armed = new Set<TimerHandle>();
  let created = 0;
  return {
    timers: {
      set(callback, ms) {
        created += 1;
        const handle = setTimeout(() => {
          armed.delete(handle);
          callback();
        }, ms);
        armed.add(handle);
        return handle;
      },
      clear(handle) {
        if (handle === undefined) return;
        clearTimeout(handle);
        armed.delete(handle);
      },
    },
    live: () => armed.size,
    created: () => created,
  };
}

/**
 * Start a fake worker that closes when the test finishes.
 * @param options - its options.
 * @returns the fake.
 */
export async function startFake(options: FakeWorkerOptions = {}): Promise<FakeWorker> {
  const fake = await FakeWorker.start(options);
  onTestFinished(async () => {
    await fake.close();
  });
  return fake;
}

/**
 * @param fake - a fake worker.
 * @param timing - limits; ten seconds each by default, so that only a test that wants a timeout gets one.
 * @param timers - the timers.
 * @returns a client of the fake.
 */
export function clientOf(
  fake: FakeWorker,
  timing: Partial<WorkerTiming> = {},
  timers?: Timers,
): WorkerClient {
  return createWorker(fake.url, {
    fetch: globalThis.fetch,
    timing: { controlMs: 10_000, stallMs: 10_000, ...timing },
    ...(timers === undefined ? {} : { timers }),
  });
}

/** @returns a temporary directory removed when the test finishes. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-blender-test-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A clock a test moves by hand, for the render's deadlines and tolerances. */
export interface ManualClock {
  now: () => number;
  /** Move the clock forward. */
  advance(ms: number): void;
}

/** @returns a clock at 0 that moves only when told. */
export function manualClock(): ManualClock {
  let at = 0;
  return {
    now: () => at,
    advance(ms) {
      at += ms;
    },
  };
}

/**
 * @param fake - a fake worker.
 * @returns the texts that name its address: its `host:port`, its port alone and its IP address.
 */
export function addressTexts(fake: FakeWorker): string[] {
  const url = new URL(fake.url);
  return [url.host, `:${url.port}`, url.hostname];
}

/** Whether `python3` runs on this machine; the header test runs the header with it only then. */
export const pythonInstalled: boolean = (() => {
  try {
    execFileSync("python3", ["-I", "-c", "pass"], { stdio: "ignore" });
    return true;
  } catch {
    console.warn("python3 is not installed: the header test does not run the header.");
    return false;
  }
})();
