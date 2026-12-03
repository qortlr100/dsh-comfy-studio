// Types only: the browser-side service the shell provides to the other screen packages,
// `ctx.csShell`. It holds the one copy of the open project's state that every view reads, the
// view API client, the catalog and the shell's failure toast. Exported as `@cs/ui-shell/service`;
// a screen package lists "csShell" in its `inject` and pulls the `Context` member in with
// `import type {} from "@cs/ui-shell/service"`. Spec: docs/ARCHITECTURE.md "화면 구조".
//
// Keep this module free of dsh host types: every screen package's browser program reads it.

import type {} from "@deepseek-ai/cordis";
import type { WireCatalogEntry, WireHistory, WireProposalDecision, WireState } from "@cs/api/wire";
import type { ProjectRecord, RecordProgress } from "@cs/project/types";
import type { ViewFields } from "./center-view.ts";

export {
  CS_ASSET_DRAG_MIME,
  CS_ASSET_KIND_DRAG_MIME,
  RIGHT_ASSETS_TAB_KIND,
  RIGHT_HISTORY_TAB_KIND,
} from "./center-view.ts";
export type { CenterViewRequest, ViewFields } from "./center-view.ts";

/** A value with the two members the slot renderer turns into a `use<Name>(selector)` hook. */
export interface Observable<T> {
  /** The same reference until the next change. */
  getSnapshot(this: void): T;
  subscribe(this: void, listener: () => void): () => void;
}

/** The open project's state as the views read it. One object per change. */
export interface ProjectFeed {
  /** The open project; null on the home page. A project id is a dsh workspace id. */
  readonly projectId: string | null;
  /** The dsh main session when it belongs to the open project, else null. */
  readonly sessionId: string | null;
  /**
   * `none`: no project is open. `loading`: the first read of this project is under way.
   * `ready`: `state` is the last read. `failed`: the last read failed and `state` keeps the last
   * good one (null when there never was one).
   */
  readonly phase: "none" | "loading" | "ready" | "failed";
  /** The last state read for `projectId`; null until the first read lands. */
  readonly state: WireState | null;
  /** Why the last read failed, in words for the user; null otherwise. */
  readonly error: string | null;
  /** Grows with every state that lands. */
  readonly revision: number;
}

/** How far each unfinished record has got, by record; a record that has reported none is absent. */
export type ProgressMap = Readonly<Record<string, RecordProgress>>;

/** One operation call a view makes as the user, on the open project. */
export interface RunCall {
  /** The operation name, such as `asset.review`. */
  operation: string;
  params?: Readonly<Record<string, unknown>>;
  /**
   * `[{ role, ref }]`. A ref is a string: an asset id, `<record>#<output>` for an output of a
   * record, or `<id>@<version>` for a version.
   */
  inputs?: readonly { role: string; ref: string }[];
  /** A short description of the gesture, in Korean, for the history list. */
  intent?: string;
  based_on?: string;
  supersedes?: readonly string[];
}

/**
 * A refused request: the code and the sentence of the server's body — `{error, code}` from the
 * view API, `{code, message}` from the preset routes — or `http_error` for another body.
 */
export interface ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
}

/**
 * The view API, called as the user for the open project (docs/ARCHITECTURE.md "화면용 API").
 * Every call rejects with an `ApiFailure` on a non-2xx answer, and with an `Error` when no
 * project is open. A write that succeeds reaches the views through the event stream; a caller
 * does not re-read after it.
 */
export interface ViewApi {
  /**
   * `POST /api/cs/operation` with `surface: "view"` and the feed's session. Resolves with the
   * record when the operation is done, or pending or running (a background operation, or one
   * that waits for an input). Rejects with an `ApiFailure` when the record came back failed
   * (the record's own code and sentence) or cancelled: the server answers 200 for those.
   */
  run(call: RunCall): Promise<ProjectRecord>;
  /** `POST /api/cs/operation/check`: the sentences that would refuse the call; none when it can run. */
  check(call: RunCall): Promise<string[]>;
  /** `POST /api/cs/undo`; `to` moves to that step instead of one step back. */
  undo(to?: string): Promise<void>;
  /** `POST /api/cs/redo`. */
  redo(): Promise<void>;
  /** `POST /api/cs/record/cancel`: stop a record that has not finished. */
  cancelRecord(record: string): Promise<ProjectRecord>;
  /** `POST /api/cs/stale/accept`: keep a stale record's result as it is. */
  acceptStale(record: string): Promise<ProjectRecord>;
  /** `POST /api/cs/proposal/decide`. */
  decideProposal(proposal: string, decision: "accept" | "reject"): Promise<WireProposalDecision>;
  /** `POST /api/cs/history` for the open project; `query` holds the route's filters. */
  history(query?: Readonly<Record<string, unknown>>): Promise<WireHistory>;
  /** `GET` a route of a feature component. Values are URL-encoded; undefined ones are left out. */
  get(path: string, query?: Readonly<Record<string, string | undefined>>): Promise<unknown>;
  /**
   * `GET` a route that answers text, not JSON (a document's body: `/api/cs/asset?id=`).
   * The answer is read as UTF-8 whatever its content type.
   */
  text(path: string, query?: Readonly<Record<string, string | undefined>>): Promise<string>;
  /** `POST` JSON to a route of a feature component. */
  post(path: string, body: unknown): Promise<unknown>;
  /**
   * `POST` bytes to a route of a feature component (an upload). Without a `project` in the
   * query, the open project and its session are added. A caller that sets `project` names the
   * whole target: nothing is added (it gives the `session` too, if any) and the call does not
   * need that project to be open. A caller that queues uploads sets it, so that a file goes to
   * the project that took it even after the user opened another one.
   */
  upload(
    path: string,
    query: Readonly<Record<string, string | undefined>>,
    body: Blob,
  ): Promise<unknown>;
}

/**
 * Calls of the routes that belong to no project (the ComfyUI server registry of the settings
 * screen). Unlike {@link ViewApi}, these do not need a project to be open: dsh's settings open
 * from the home screen too. Failures are the same `ApiFailure`.
 */
export interface GlobalApi {
  /** `GET` a route. Values are URL-encoded; undefined ones are left out. */
  get(path: string, query?: Readonly<Record<string, string | undefined>>): Promise<unknown>;
  /** `POST` JSON to a route. */
  post(path: string, body: unknown): Promise<unknown>;
}

/** One registered operation, as much as a view needs to name it and to know how an agent calls it. */
export interface OperationInfo {
  /** The operation name, such as `asset.delete`. Its agent tool is `cs_asset_delete`. */
  readonly name: string;
  /** The Korean label; null when the operation declares none. */
  readonly label: string | null;
  /**
   * What an agent's call does: `run`, `propose` (a proposal the user decides), `none` (no agent
   * tool), or `by_state` (runs or proposes by the project's settings).
   */
  readonly agent: "run" | "propose" | "none" | "by_state";
}

/** Input passed to `csShell.cite` to insert `@[label](cs:<kind>/<id>)` into the chat draft. */
export interface CitationInput {
  readonly kind: string;
  readonly id: string;
  readonly label: string;
}

/** The service: `ctx.csShell`. */
export interface ShellService {
  /** The open project's live state. */
  readonly project: Observable<ProjectFeed>;
  /** The generation catalog; null before the first read. Re-read on the stream's `catalog` event. */
  readonly catalog: Observable<readonly WireCatalogEntry[] | null>;
  /**
   * The Korean label of every registered operation that has one, by operation name
   * (`GET /api/cs/operations`). Empty before the first read; re-read with the catalog.
   */
  readonly operationLabels: Observable<Readonly<Record<string, string>>>;
  /**
   * Every registered operation (`GET /api/cs/operations`), in the order the server lists them.
   * Empty before the first read; read and re-read together with `operationLabels`.
   */
  readonly operations: Observable<readonly OperationInfo[]>;
  /** The progress of the open project's unfinished records (`WireState.progress`, then the stream's `progress` events).
   * A change of it is not a change of `project`: a tick reaches only the views that read this one. Empty before the
   * first read and on the home page; a record that ended is dropped by the next state read.
   */
  readonly progress: Observable<ProgressMap>;
  /** Custom URL-hash fields beyond `project`, `view`, and `session`. */
  readonly viewFields: Observable<ViewFields>;
  readonly api: ViewApi;
  /** The routes of no project; they work with no project open. */
  readonly globalApi: GlobalApi;
  /** Update the URL-hash custom fields for the active center view; null/undefined/empty removes a key. */
  setViewFields(
    this: void,
    patch: Readonly<Record<string, string | null | undefined>>,
    options?: { history?: "push" | "replace" },
  ): void;
  /** Switch the center view tab of the open project and pass an optional one-shot focus target. */
  openView(this: void, viewId: string, target?: Readonly<Record<string, unknown>>): void;
  /** Expand the right panel on the requested tab kind (`cs-chat`, `cs-right-assets`, `cs-right-history`). */
  showRightTab(this: void, kind: string): void;
  /** Open the chat tab and append `@[label](cs:<kind>/<id>)` into its composer draft (or copy to clipboard on block). */
  cite(this: void, citation: CitationInput): void;
  /** Subscribe to a custom event carried on `/cs/events` (such as `canvas_read`). */
  subscribeStream(
    this: void,
    event: string,
    listener: (data: string | undefined) => void,
  ): () => void;
  /** Re-read the open project's state now, for a change no stream event reports. */
  refresh(this: void): void;
  /** Show a failure in the shell's toast. An `Error` shows its message. */
  reportFailure(this: void, failure: unknown): void;
  /** Show a non-error confirmation message in the shell's toast. */
  reportNotice(this: void, message: string): void;
  /** Expand the right panel on the chat tab of the main session. */
  showChat(this: void): void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The shell's browser-side service; present once `@cs/ui-shell` is up. */
    csShell: ShellService;
  }
}
