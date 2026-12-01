/**
 * The contract of the sign-in routes: what the settings screen's "sign in" section sends and what
 * the host answers. A sign-in is one of dsh's authorization flows (`ctx.authorization`): a plugin
 * registered a way to obtain a credential by talking to a human (open a page, enter a code, paste
 * a code back), and this plugin lets the owner run it from our screen. Which flows are offered is
 * configuration, not code (`CS_SIGN_IN_FLOWS`).
 *
 * This module is read by the browser half of the settings screen too: it imports no dsh host
 * package, and only types and plain constants live here.
 *
 * Nothing here ever carries a credential. A notice's `code` is a value the human copies to another
 * page (dsh's contract: a notice never carries a secret). What the human types into a prompt goes
 * from the browser to the host in the `answer` request and nowhere else.
 *
 * The design is `docs/archive/PLAN_3-7.md`.
 *
 * @module @cs/sign-in/types
 */

/** The routes, all under the view API's prefix. Exact paths; JSON in and out. */
export const SIGN_IN_ROUTES = {
  /** GET. Answers {@link FlowsResponse}. */
  flows: "/api/cs/sign-in/flows",
  /** POST {@link BeginRequest}. Answers {@link AttemptResponse}. */
  begin: "/api/cs/sign-in/begin",
  /** GET `?id=<attempt id>`. Answers {@link AttemptResponse}. */
  attempt: "/api/cs/sign-in/attempt",
  /** POST {@link AnswerRequest}. Answers {@link AttemptResponse}. */
  answer: "/api/cs/sign-in/answer",
  /** POST {@link CancelRequest}. Answers {@link AttemptResponse}. */
  cancel: "/api/cs/sign-in/cancel",
  /** POST {@link SignOutRequest}. Answers {@link SignOutResponse}. */
  signOut: "/api/cs/sign-in/sign-out",
} as const;

/** The limits both sides keep. */
export const SIGN_IN_LIMITS = {
  /** The most flows the configuration may name. */
  flows: 20,
  /** The longest text of a flow that is kept (a label, a notice, a prompt), in characters. */
  textChars: 500,
  /** The longest page address of a notice that is kept. Longer ones are dropped. */
  urlChars: 2000,
  /** The longest code of a notice that is kept. Longer ones are dropped. */
  codeChars: 64,
  /** The most notices an attempt keeps; older ones fall off. */
  notices: 20,
  /** The most options of a `select` prompt that are kept. */
  options: 20,
  /** The longest answer to a prompt, in characters. */
  answerChars: 4096,
  /** The longest failure sentence, in characters. */
  errorChars: 300,
} as const;

/**
 * The key of a flow: the credential record it writes, `<scope>/<id>`, each a lowercase hyphenated
 * identifier (dsh's `CredentialKey` in its joined form).
 */
export type FlowKey = string;
/** The shape of a {@link FlowKey}. */
export const FLOW_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The ID of an attempt: made by the host, unguessable, lowercase hex. */
export type AttemptId = string;
/** The shape of an {@link AttemptId}. */
export const ATTEMPT_ID_PATTERN = /^[a-f0-9]{32}$/;

/** One way a flow can run, as the flow names it. */
export interface WireMethod {
  id: string;
  /** The flow's own label (not ours; usually English). */
  label: string;
}

/** What a running flow tells the human. Never a secret. */
export interface WireNotice {
  /** What is happening, or what to do next. The flow's own sentence. */
  message: string;
  /** An `https:` page to open, when the flow named one. */
  url?: string;
  /** A short code to enter on that page, when the flow gave one. */
  code?: string;
}

/** One choice of a `select` prompt. */
export interface WirePromptOption {
  id: string;
  label: string;
  description?: string;
}

/** A question the flow waits on. `secret` differs from `text` only in how it is shown. */
export interface WirePrompt {
  /** Made by the host per question; an answer must name it. */
  id: string;
  kind: "text" | "secret" | "select";
  message: string;
  placeholder?: string;
  /** With `select`: the choices. An answer is one option's `id`. */
  options?: WirePromptOption[];
}

/** How an attempt stands. Only `running` changes. */
export type AttemptStatus = "running" | "authorized" | "cancelled" | "failed";

/** One attempt to sign in, as the screen sees it. */
export interface WireAttempt {
  id: AttemptId;
  key: FlowKey;
  /** The method it runs. */
  method: string;
  status: AttemptStatus;
  /** Grows by one with every change, so a reader can tell a newer answer from an older one. */
  version: number;
  /** What the flow reported, oldest first; at most {@link SIGN_IN_LIMITS.notices}. */
  notices: WireNotice[];
  /** The question waiting for an answer, if any. */
  prompt: WirePrompt | null;
  /** With `failed`: one sentence saying why, scrubbed and cut. */
  error?: string;
}

/** One flow the screen offers. */
export interface WireFlow {
  key: FlowKey;
  /** The flow's own label. */
  label: string;
  /** The ways it can run, most preferred first; never empty. */
  methods: WireMethod[];
  /** Whether a credential record is stored for the key. */
  signedIn: boolean;
  /** The attempt of this key the host still holds (running, or ended within the last minutes). */
  attempt: WireAttempt | null;
}

export interface FlowsResponse {
  /** The configured flows that are registered right now, in the order of the configuration. */
  flows: WireFlow[];
}

export interface BeginRequest {
  key: FlowKey;
  /** One of the flow's method ids; the flow's first when absent. */
  method?: string;
}

export interface AttemptResponse {
  attempt: WireAttempt;
}

export interface AnswerRequest {
  id: AttemptId;
  /** The {@link WirePrompt.id} being answered. */
  promptId: string;
  /** What the human typed, or the chosen option's id. */
  value: string;
}

export interface CancelRequest {
  id: AttemptId;
}

export interface SignOutRequest {
  key: FlowKey;
}

export interface SignOutResponse {
  ok: true;
}

/**
 * Why a request was refused.
 * - `invalid_request` (400): the body or query does not have the contract's shape.
 * - `unknown_flow` (404): the key is not one of the configured flows, or no flow is registered
 *   for it right now.
 * - `unknown_method` (400): the flow does not offer that method.
 * - `unknown_attempt` (404): no attempt with that id (never existed, or dropped after it ended).
 * - `already_running` (409): an attempt is running for the key.
 * - `no_such_prompt` (409): the attempt is not waiting on that prompt (answered, withdrawn by the
 *   flow, or the attempt ended).
 * - `storage_failed` (500): the credential store could not be read or written.
 * - `internal_error` (500): anything else.
 */
export type SignInErrorCode =
  | "invalid_request"
  | "unknown_flow"
  | "unknown_method"
  | "unknown_attempt"
  | "already_running"
  | "no_such_prompt"
  | "storage_failed"
  | "internal_error";

/** The body of a refusal: the view API's error body. */
export interface SignInErrorBody {
  /** One English sentence. */
  error: string;
  code: SignInErrorCode;
}
