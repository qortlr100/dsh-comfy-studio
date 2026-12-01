/**
 * The attempts to sign in, held in host memory so the settings screen can read them by polling.
 *
 * dsh's authorization seam talks to the surface that started an attempt through an interaction
 * (`notify`, `prompt`) that travels with the request. This module is that surface: it starts an
 * attempt with `ctx.authorization.begin()` and keeps what the flow says (the last notices, the
 * prompts waiting for an answer) in an attempt the routes read and answer.
 *
 * - One attempt per key. It goes `running` → `authorized` | `cancelled` | `failed`, and its
 *   `version` grows with every change.
 * - Prompts wait in a queue; the wire shows the first. A prompt withdrawn by its own signal (the
 *   flow's callback won a race) leaves the queue and is rejected with a plain error, never with
 *   `AuthorizationDeclinedError`, which is a human's "no" (dsh's contract).
 * - The human's cancel aborts the request's signal and declines every waiting prompt.
 * - An attempt lives at most `attemptTimeoutMs`; then it is withdrawn and ends `failed`.
 * - An ended attempt is kept `keepEndedMs`, then dropped; a new begin for its key replaces it.
 * - What the human typed is passed to the flow and kept only while the attempt runs, to be removed
 *   from a failure's text (`text.ts`). It is never logged and never on the wire.
 *
 * Its dependencies are injected (the authorization service's narrow face, timers, an id maker), so
 * it is tested without dsh.
 *
 * The design is `docs/archive/PLAN_3-7.md` "시도".
 *
 * @module @cs/sign-in/attempts
 */
import { AuthorizationDeclinedError, AuthorizationError } from "@deepseek-ai/dsh-authorization";
import type {
  AuthorizationEntry,
  AuthorizationNotice,
  AuthorizationOutcome,
  AuthorizationPrompt,
} from "@deepseek-ai/dsh-authorization";
import { SignInError } from "./errors.ts";
import {
  answerForms,
  cleanCode,
  cleanId,
  cleanOptions,
  cleanUrl,
  flowText,
  MIN_SECRET_CHARS,
  rawMessageOf,
  scrubFailure,
} from "./text.ts";
import {
  SIGN_IN_LIMITS,
  type AttemptId,
  type AttemptStatus,
  type FlowKey,
  type WireAttempt,
  type WireNotice,
  type WirePrompt,
  type WirePromptOption,
} from "./types.ts";

/** A registered flow, as `ctx.authorization.describe()` answers it. */
export type FlowEntry = Pick<AuthorizationEntry, "label" | "methods" | "inFlight">;

/** The surface half of one attempt, handed to `begin()`. */
export interface Interaction {
  notify(notice: AuthorizationNotice): void;
  prompt(prompt: AuthorizationPrompt): Promise<string>;
}

/** What the manager asks of `ctx.authorization`; keys are the joined `<scope>/<id>` strings. */
export interface AuthorizationFace {
  /** @returns the registered flow, or undefined. */
  describe(key: FlowKey): FlowEntry | undefined;
  /** Run one attempt (dsh's `begin()`). */
  begin(request: {
    key: FlowKey;
    method?: string;
    interaction: Interaction;
    signal: AbortSignal;
  }): Promise<AuthorizationOutcome>;
}

/** The timers the manager uses: Node's in the plugin, a fake in the tests. */
export interface Timers {
  /**
   * @param ms - the wait, in milliseconds.
   * @param run - called once after the wait, unless stopped before.
   * @returns a function that stops the timer; calling it after the timer ran does nothing.
   */
  after(ms: number, run: () => void): () => void;
}

/** What the manager is built from. */
export interface AttemptDeps {
  authorization: AuthorizationFace;
  timers: Timers;
  /** @returns a new unguessable id of 32 lowercase hex characters (attempts and prompts). */
  newId: () => string;
  /** The longest an attempt runs, in milliseconds. */
  attemptTimeoutMs: number;
  /** How long an ended attempt can still be read, in milliseconds. */
  keepEndedMs: number;
  /**
   * Told when an attempt ends, with its key, its status and, with `failed`, the scrubbed sentence
   * (never the raw failure).
   */
  onEnded?: (key: FlowKey, status: AttemptStatus, error: string | undefined) => void;
}

/** The longest `cancel` waits for the flow to settle before it answers, in milliseconds. */
export const CANCEL_WAIT_MS = 2_000;

/** The reason a prompt is withdrawn without the human saying no (timeout, shutdown, the flow). */
class Withdrawn extends Error {
  /** @param message - why. */
  constructor(message: string) {
    super(message);
    this.name = "SignInPromptWithdrawn";
  }
}

/** A prompt waiting for an answer. */
interface Pending {
  wire: WirePrompt;
  /** With `select`: the ids an answer may name. */
  options: ReadonlySet<string> | null;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
  /** Removes the listener on the prompt's own signal. */
  release: () => void;
}

/** Why the manager withdrew a running attempt. */
type Cause = "none" | "cancel" | "timeout" | "dispose";

/** One attempt, as the manager holds it. */
interface Attempt {
  id: AttemptId;
  key: FlowKey;
  method: string;
  status: AttemptStatus;
  version: number;
  notices: WireNotice[];
  prompts: Pending[];
  error: string | undefined;
  /** The text and secret answers sent so far; emptied when the attempt ends. */
  answers: string[];
  controller: AbortController;
  cause: Cause;
  /** Stops the lifetime timer while it runs, the drop timer once it ended. */
  timer: (() => void) | undefined;
  /** Settles once the attempt has ended (never rejects). */
  ended: PromiseWithResolvers<void>;
}

/** The begin refusals dsh's `begin()` throws before it runs anything, and their contract codes. */
const BEGIN_REFUSALS = {
  NO_FLOW: "unknown_flow",
  UNKNOWN_METHOD: "unknown_method",
  ALREADY_IN_FLIGHT: "already_running",
} as const;

/**
 * @param code - an `AuthorizationError` code.
 * @returns whether it is one of {@link BEGIN_REFUSALS}.
 */
function isBeginRefusal(code: string): code is keyof typeof BEGIN_REFUSALS {
  return Object.hasOwn(BEGIN_REFUSALS, code);
}

/** Stands for "not settled yet" in the race that finds an immediate refusal. */
const PENDING: unique symbol = Symbol("pending");

/**
 * @param ms - a duration.
 * @returns it in words, for a sentence.
 */
function duration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const seconds = Math.round(ms / 1000);
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

/** The attempts to sign in. */
export class AttemptManager {
  private readonly deps: AttemptDeps;
  private readonly byKey = new Map<FlowKey, Attempt>();
  private readonly byId = new Map<AttemptId, Attempt>();
  private disposed = false;

  /** @param deps - the authorization face, the timers, the id maker and the durations. */
  constructor(deps: AttemptDeps) {
    this.deps = deps;
  }

  /**
   * @param key - a flow's key.
   * @returns the attempt of the key the manager still holds (running, or ended within
   *   `keepEndedMs`), or null.
   */
  held(key: FlowKey): WireAttempt | null {
    const attempt = this.byKey.get(key);
    return attempt === undefined ? null : wireOf(attempt);
  }

  /**
   * @param key - a flow's key.
   * @returns whether an attempt of the key is running.
   */
  isRunning(key: FlowKey): boolean {
    return this.byKey.get(key)?.status === "running";
  }

  /**
   * Forget the ended attempt of a key, if one is held. Called after a sign-out: what that attempt
   * reports (a sign-in that worked) is no longer so.
   * @param key - a flow's key.
   */
  dropEnded(key: FlowKey): void {
    const attempt = this.byKey.get(key);
    if (attempt !== undefined && attempt.status !== "running") this.drop(attempt);
  }

  /**
   * @param id - an attempt's id.
   * @returns the attempt. @throws SignInError `unknown_attempt`.
   */
  get(id: AttemptId): WireAttempt {
    return wireOf(this.require(id));
  }

  /**
   * Start an attempt. A refusal is checked before anything runs (the flow is registered, offers
   * the method, and no attempt runs for the key), so it reaches the caller as a refusal; a failure
   * after that is the attempt's `failed`.
   * @param key - a flow's key (the caller checked it is configured).
   * @param method - one of the flow's method ids; the flow's first when absent.
   * @returns the attempt, running (or already ended, when the flow ended at once).
   * @throws SignInError `unknown_flow`, `unknown_method`, `already_running`; `internal_error`
   *   after {@link dispose}.
   */
  async begin(key: FlowKey, method?: string): Promise<WireAttempt> {
    if (this.disposed) throw new SignInError("internal_error", "The sign-in plugin has stopped.");
    const entry = this.deps.authorization.describe(key);
    if (entry === undefined)
      throw new SignInError("unknown_flow", `No sign-in flow is registered for ${key}.`);
    const first = entry.methods[0];
    const chosen = method ?? first?.id;
    if (chosen === undefined || !entry.methods.some((candidate) => candidate.id === chosen))
      throw new SignInError("unknown_method", `The sign-in flow ${key} offers no such method.`);
    if (this.isRunning(key) || entry.inFlight)
      throw new SignInError("already_running", `A sign-in for ${key} is already running.`);

    const previous = this.byKey.get(key);
    if (previous !== undefined) this.drop(previous);

    const attempt: Attempt = {
      id: this.deps.newId(),
      key,
      method: cleanId(chosen) ?? "",
      status: "running",
      version: 1,
      notices: [],
      prompts: [],
      error: undefined,
      answers: [],
      controller: new AbortController(),
      cause: "none",
      timer: undefined,
      ended: Promise.withResolvers<void>(),
    };
    this.byKey.set(key, attempt);
    this.byId.set(attempt.id, attempt);
    attempt.timer = this.deps.timers.after(this.deps.attemptTimeoutMs, () => {
      this.withdraw(attempt, "timeout");
    });

    let outcome: Promise<AuthorizationOutcome>;
    try {
      outcome = this.deps.authorization.begin({
        key,
        ...(method === undefined ? {} : { method }),
        interaction: this.interactionOf(attempt),
        signal: attempt.controller.signal,
      });
    } catch (error) {
      outcome = Promise.reject(error instanceof Error ? error : new Error(rawMessageOf(error)));
    }
    // dsh checks the key, the method and the running attempts before its first await, so such a
    // refusal has already rejected `outcome`: a settled promise wins a race against one settled
    // later in the same list. Anything else reaches the attempt below.
    try {
      await Promise.race([outcome, Promise.resolve(PENDING)]);
    } catch (error) {
      if (error instanceof AuthorizationError && isBeginRefusal(error.code)) {
        attempt.timer?.();
        this.forget(attempt);
        attempt.controller.abort();
        attempt.ended.resolve();
        throw new SignInError(
          BEGIN_REFUSALS[error.code],
          `The sign-in for ${key} could not start (${error.code}).`,
        );
      }
    }
    void this.follow(attempt, outcome);
    return wireOf(attempt);
  }

  /**
   * Wait for dsh to settle an attempt and end it accordingly. Never rejects.
   * @param attempt - the attempt.
   * @param outcome - what `begin()` returned for it.
   */
  private async follow(attempt: Attempt, outcome: Promise<AuthorizationOutcome>): Promise<void> {
    try {
      const result = await outcome;
      if (result.status === "authorized") this.end(attempt, "authorized");
      else if (attempt.cause === "timeout") this.end(attempt, "failed", this.timeoutSentence());
      else this.end(attempt, "cancelled");
    } catch (error) {
      // The raw text stays here: only the scrubbed sentence leaves.
      const sentence =
        attempt.cause === "timeout"
          ? this.timeoutSentence()
          : scrubFailure(rawMessageOf(error), attempt.answers);
      this.end(attempt, "failed", sentence);
    } finally {
      attempt.ended.resolve();
    }
  }

  /**
   * Answer the prompt the attempt waits on.
   * @param id - the attempt.
   * @param promptId - the prompt the screen showed.
   * @param value - what the human typed, or the chosen option's id.
   * @returns the attempt after the answer.
   * @throws SignInError `unknown_attempt`; `no_such_prompt` when the attempt does not wait on that
   *   prompt; `invalid_request` when a `select` answer names no option.
   */
  answer(id: AttemptId, promptId: string, value: string): WireAttempt {
    const attempt = this.require(id);
    const pending = attempt.status === "running" ? attempt.prompts[0] : undefined;
    if (pending === undefined || pending.wire.id !== promptId)
      throw new SignInError("no_such_prompt", "The sign-in is not waiting on that question.");
    if (pending.options !== null && !pending.options.has(value))
      throw new SignInError("invalid_request", "The answer must be one of the question's options.");
    if (pending.options === null && Array.from(value).length >= MIN_SECRET_CHARS)
      attempt.answers.push(value);
    attempt.prompts.shift();
    pending.release();
    attempt.version += 1;
    pending.resolve(value);
    return wireOf(attempt);
  }

  /**
   * Withdraw a running attempt for the human: the request's signal is aborted and every waiting
   * prompt is declined. Waits up to {@link CANCEL_WAIT_MS} for the flow to settle, so the answer
   * usually shows how it ended. An attempt that already ended is answered as it is.
   * @param id - the attempt.
   * @returns the attempt. @throws SignInError `unknown_attempt`.
   */
  async cancel(id: AttemptId): Promise<WireAttempt> {
    const attempt = this.require(id);
    if (attempt.status !== "running") return wireOf(attempt);
    this.withdraw(attempt, "cancel");
    let stop: (() => void) | undefined;
    try {
      await Promise.race([
        attempt.ended.promise,
        new Promise<void>((resolve) => {
          stop = this.deps.timers.after(CANCEL_WAIT_MS, resolve);
        }),
      ]);
    } finally {
      stop?.();
    }
    return wireOf(attempt);
  }

  /** Withdraw every running attempt, clear every timer and forget every attempt. */
  dispose(): void {
    this.disposed = true;
    for (const attempt of this.byId.values()) {
      attempt.timer?.();
      attempt.timer = undefined;
      if (attempt.status === "running") this.withdraw(attempt, "dispose");
      attempt.answers.length = 0;
    }
    this.byId.clear();
    this.byKey.clear();
  }

  /** @returns the attempt. @throws SignInError `unknown_attempt`. */
  private require(id: AttemptId): Attempt {
    const attempt = this.byId.get(id);
    if (attempt === undefined)
      throw new SignInError("unknown_attempt", "No such sign-in attempt; it may have ended.");
    return attempt;
  }

  /** @returns the sentence of an attempt that ran out of time. */
  private timeoutSentence(): string {
    return `The sign-in did not finish within ${duration(this.deps.attemptTimeoutMs)}.`;
  }

  /**
   * @param attempt - a running attempt.
   * @returns the interaction handed to the flow: what it says lands in the attempt.
   */
  private interactionOf(attempt: Attempt): Interaction {
    return {
      notify: (notice) => {
        if (attempt.status !== "running" || this.disposed) return;
        const forms = answerForms(attempt.answers);
        const url = cleanUrl(notice.url);
        const code = cleanCode(notice.code);
        const shown: WireNotice = {
          message: flowText(notice.message, forms),
          ...(url === undefined || forms.some((form) => url.includes(form)) ? {} : { url }),
          ...(code === undefined || forms.some((form) => code.includes(form)) ? {} : { code }),
        };
        attempt.notices.push(shown);
        if (attempt.notices.length > SIGN_IN_LIMITS.notices)
          attempt.notices.splice(0, attempt.notices.length - SIGN_IN_LIMITS.notices);
        attempt.version += 1;
      },
      prompt: (prompt) => this.ask(attempt, prompt),
    };
  }

  /**
   * Put a flow's question in the attempt's queue.
   * @param attempt - the attempt whose flow asks.
   * @param prompt - the question.
   * @returns the answer. Rejects with `AuthorizationDeclinedError` when the attempt is over or the
   *   human cancels, and with a plain error when the prompt's own signal withdraws it.
   */
  private ask(attempt: Attempt, prompt: AuthorizationPrompt): Promise<string> {
    if (attempt.status !== "running" || this.disposed || attempt.cause !== "none")
      return Promise.reject(new AuthorizationDeclinedError("the sign-in attempt is over"));
    const { signal } = prompt;
    if (signal?.aborted === true)
      return Promise.reject(new Withdrawn("The flow withdrew the question."));
    const forms = answerForms(attempt.answers);
    const options: WirePromptOption[] | null =
      prompt.kind === "select" ? cleanOptions(prompt.options, forms) : null;
    const placeholder = prompt.kind === "select" ? "" : flowText(prompt.placeholder, forms);
    const wire: WirePrompt = {
      id: this.deps.newId(),
      kind: prompt.kind,
      message: flowText(prompt.message, forms),
      ...(placeholder === "" ? {} : { placeholder }),
      ...(options === null ? {} : { options }),
    };
    return new Promise<string>((resolve, reject) => {
      const pending: Pending = {
        wire,
        options: options === null ? null : new Set(options.map((option) => option.id)),
        resolve,
        reject,
        release: () => {},
      };
      if (signal !== undefined) {
        const onAbort = (): void => {
          const index = attempt.prompts.indexOf(pending);
          if (index === -1) return;
          attempt.prompts.splice(index, 1);
          attempt.version += 1;
          reject(new Withdrawn("The flow withdrew the question."));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.release = () => {
          signal.removeEventListener("abort", onAbort);
        };
      }
      attempt.prompts.push(pending);
      attempt.version += 1;
    });
  }

  /**
   * Withdraw a running attempt: remember why, take back every waiting prompt and abort the
   * request's signal. dsh then settles the attempt as `cancelled` (unless the flow is committing
   * its record, which it lets finish).
   * @param attempt - the attempt.
   * @param cause - why.
   */
  private withdraw(attempt: Attempt, cause: Exclude<Cause, "none">): void {
    if (attempt.status !== "running" || attempt.cause !== "none") return;
    attempt.cause = cause;
    this.rejectPrompts(
      attempt,
      cause === "cancel"
        ? () => new AuthorizationDeclinedError("the sign-in was cancelled")
        : () => new Withdrawn("The sign-in was withdrawn."),
    );
    attempt.version += 1;
    attempt.controller.abort();
  }

  /**
   * @param attempt - an attempt.
   * @param reason - makes the rejection of each waiting prompt.
   */
  private rejectPrompts(attempt: Attempt, reason: () => Error): void {
    for (const pending of attempt.prompts.splice(0)) {
      pending.release();
      pending.reject(reason());
    }
  }

  /**
   * End a running attempt, forget its answers and keep it `keepEndedMs`.
   * @param attempt - the attempt.
   * @param status - how it ended.
   * @param error - with `failed`, the scrubbed sentence.
   */
  private end(attempt: Attempt, status: Exclude<AttemptStatus, "running">, error?: string): void {
    if (attempt.status !== "running") return;
    attempt.timer?.();
    attempt.timer = undefined;
    // A question the flow still waits on goes unanswered: nobody is there to answer it.
    this.rejectPrompts(
      attempt,
      () => new AuthorizationDeclinedError("the sign-in attempt is over"),
    );
    attempt.status = status;
    attempt.error = status === "failed" ? error : undefined;
    attempt.answers.length = 0;
    attempt.version += 1;
    if (this.disposed || this.byId.get(attempt.id) !== attempt) return;
    this.deps.onEnded?.(attempt.key, status, attempt.error);
    attempt.timer = this.deps.timers.after(this.deps.keepEndedMs, () => {
      this.drop(attempt);
    });
  }

  /** Forget an ended attempt (its time ran out, or a new begin replaces it). */
  private drop(attempt: Attempt): void {
    attempt.timer?.();
    attempt.timer = undefined;
    this.forget(attempt);
  }

  /** Remove an attempt from both maps, if it is still the one held there. */
  private forget(attempt: Attempt): void {
    if (this.byKey.get(attempt.key) === attempt) this.byKey.delete(attempt.key);
    if (this.byId.get(attempt.id) === attempt) this.byId.delete(attempt.id);
  }
}

/**
 * @param attempt - an attempt.
 * @returns what the screen sees: a copy, with the first waiting prompt.
 */
function wireOf(attempt: Attempt): WireAttempt {
  const prompt = attempt.prompts[0]?.wire;
  return {
    id: attempt.id,
    key: attempt.key,
    method: attempt.method,
    status: attempt.status,
    version: attempt.version,
    notices: attempt.notices.map((notice) => ({ ...notice })),
    prompt:
      prompt === undefined
        ? null
        : {
            ...prompt,
            ...(prompt.options === undefined
              ? {}
              : { options: prompt.options.map((option) => ({ ...option })) }),
          },
    ...(attempt.error === undefined ? {} : { error: attempt.error }),
  };
}
