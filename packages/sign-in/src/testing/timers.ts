/**
 * Fake timers for the attempt manager's tests: nothing runs until the test moves the clock.
 *
 * @module @cs/sign-in/testing/timers
 */
import type { Timers } from "../attempts.ts";

/** Fake timers and the clock that moves them. */
export interface FakeTimers extends Timers {
  /** Move the clock and run, in order, every timer that came due. */
  advance(ms: number): void;
  /** @returns how many timers wait. */
  pending(): number;
  /** @returns the clock, in milliseconds since the start. */
  now(): number;
}

/** @returns fake timers at time zero. */
export function fakeTimers(): FakeTimers {
  let now = 0;
  let next = 0;
  const waiting = new Map<number, { at: number; run: () => void }>();
  return {
    after(ms, run) {
      const id = next;
      next += 1;
      waiting.set(id, { at: now + ms, run });
      return () => {
        waiting.delete(id);
      };
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        let due: [number, { at: number; run: () => void }] | undefined;
        for (const entry of waiting)
          if (entry[1].at <= until && (due === undefined || entry[1].at < due[1].at)) due = entry;
        if (due === undefined) break;
        waiting.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
    pending: () => waiting.size,
    now: () => now,
  };
}
