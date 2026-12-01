// Hand-made values for the unit tests. The flow keys are made up.

import type { WireAttempt, WireFlow } from "@cs/sign-in/types";

/** A running attempt of `cs-test-flow/alpha`; `over` replaces fields. */
export function attemptOf(over: Partial<WireAttempt> = {}): WireAttempt {
  return {
    id: "a".repeat(32),
    key: "cs-test-flow/alpha",
    method: "browser",
    status: "running",
    version: 1,
    notices: [],
    prompt: null,
    ...over,
  };
}

/** A signed-out flow with one method and no attempt; `over` replaces fields. */
export function flowOf(over: Partial<WireFlow> = {}): WireFlow {
  return {
    key: "cs-test-flow/alpha",
    label: "Alpha",
    methods: [{ id: "browser", label: "Browser" }],
    signedIn: false,
    attempt: null,
    ...over,
  };
}
