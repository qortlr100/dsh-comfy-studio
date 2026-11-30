// The view API as the screens call it (`ShellService.api`, contract in service.ts) and the reads
// the project feed makes (state, catalog, operation list). Every call goes through the `fetch`
// handed in, so tests pass a fake. Routes: docs/ARCHITECTURE.md "화면용 API".

import type { WireCatalogEntry, WireHistory, WireProposalDecision, WireState } from "@cs/api/wire";
import type { ProjectRecord } from "@cs/project/types";
import { ApiError, failureOf, isRecord, malformed } from "./api.ts";
import type { GlobalApi, OperationInfo, RunCall, ViewApi } from "./service.ts";
import { strings } from "./strings.ts";

/** The open project and the session the calls are made in, as the feed holds them now. */
export interface OpenProject {
  readonly projectId: string | null;
  readonly sessionId: string | null;
}

/** What the project feed reads. Each read rejects like a `ViewApi` call. */
export interface FeedReads {
  /** `GET /api/cs/state?project=`. */
  state(projectId: string): Promise<WireState>;
  /** `GET /api/cs/catalog`. */
  catalog(): Promise<WireCatalogEntry[]>;
  /**
   * `GET /api/cs/operations`, as the list of operations in the server's order. An entry without a
   * string name or with an unknown `agent` value is left out.
   */
  operations(): Promise<OperationInfo[]>;
}

const AGENT_CALLS: readonly OperationInfo["agent"][] = ["run", "propose", "none", "by_state"];

function isAgentCall(value: unknown): value is OperationInfo["agent"] {
  return AGENT_CALLS.some((call) => call === value);
}

/**
 * @param entries - the operation list.
 * @returns operation name → label, for the operations that have one.
 */
export function labelsOf(entries: readonly OperationInfo[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.label !== null) labels[entry.name] = entry.label;
  }
  return labels;
}

function isProjectRecord(value: unknown): value is ProjectRecord {
  return isRecord(value) && typeof value["id"] === "string" && typeof value["status"] === "string";
}

function isWireState(value: unknown): value is WireState {
  if (!isRecord(value)) return false;
  const components = value["components"];
  const proj = isRecord(components) ? components["proj"] : undefined;
  return (
    isRecord(value["project"]) &&
    typeof value["head"] === "string" &&
    typeof value["tip"] === "string" &&
    isRecord(proj) &&
    Array.isArray(proj["records"]) &&
    Array.isArray(value["assets"])
  );
}

function isHistory(value: unknown): value is WireHistory {
  return isRecord(value) && Array.isArray(value["entries"]) && Array.isArray(value["assets"]);
}

function isDecision(value: unknown): value is WireProposalDecision {
  if (!isRecord(value)) return false;
  const record = value["record"];
  return isRecord(value["proposal"]) && (record === null || isProjectRecord(record));
}

function isCatalogEntry(value: unknown): value is WireCatalogEntry {
  return (
    isRecord(value) &&
    typeof value["primitive"] === "string" &&
    typeof value["provider"] === "string" &&
    typeof value["target"] === "string"
  );
}

function isCatalog(value: unknown): value is WireCatalogEntry[] {
  return Array.isArray(value) && value.every(isCatalogEntry);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * @param path - a route.
 * @param query - query values; undefined ones are left out.
 * @returns the path with the encoded query, or the path alone when nothing is left.
 */
function withQuery(path: string, query: Readonly<Record<string, string | undefined>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value);
  }
  const text = params.toString();
  return text === "" ? path : `${path}?${text}`;
}

/**
 * One request; the answer's JSON.
 * @param fetchImpl - `fetch`.
 * @param path - the route with its query.
 * @param init - the request options; a plain GET without.
 * @returns the parsed body; rejects with `ApiError` on a non-2xx answer and with `malformed`
 *   when the body is not JSON.
 */
async function send(fetchImpl: typeof fetch, path: string, init?: RequestInit): Promise<unknown> {
  const response = init === undefined ? await fetchImpl(path) : await fetchImpl(path, init);
  if (!response.ok) throw await failureOf(response);
  try {
    return await response.json();
  } catch {
    throw malformed(path);
  }
}

/** `POST` JSON. `JSON.stringify` leaves out the members that are undefined. */
function postJson(fetchImpl: typeof fetch, path: string, body: unknown): Promise<unknown> {
  return send(fetchImpl, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * The reads of the project feed.
 * @param fetchImpl - `fetch`; tests pass a fake.
 * @returns the reads.
 */
export function createFeedReads(fetchImpl: typeof fetch): FeedReads {
  return {
    async state(projectId) {
      const path = withQuery("/api/cs/state", { project: projectId });
      const answer = await send(fetchImpl, path);
      if (!isWireState(answer)) throw malformed("/api/cs/state");
      return answer;
    },
    async catalog() {
      const answer = await send(fetchImpl, "/api/cs/catalog");
      if (!isCatalog(answer)) throw malformed("/api/cs/catalog");
      return answer;
    },
    async operations() {
      const answer = await send(fetchImpl, "/api/cs/operations");
      if (!Array.isArray(answer)) throw malformed("/api/cs/operations");
      const operations: OperationInfo[] = [];
      for (const entry of answer) {
        if (!isRecord(entry)) continue;
        const name = entry["name"];
        const label = entry["label"];
        const agent = entry["agent"];
        if (typeof name !== "string" || !isAgentCall(agent)) continue;
        operations.push({ name, label: typeof label === "string" ? label : null, agent });
      }
      return operations;
    },
  };
}

/**
 * The view API for the open project, called as the user.
 * @param fetchImpl - `fetch`; tests pass a fake.
 * @param open - the open project and its session now (the feed's snapshot); read on every call.
 * @returns the client. A call rejects with `Error(strings.noOpenProject)` when no project is
 *   open, with `ApiError` on a non-2xx answer, and with `malformed` when the answer is not the
 *   route's shape.
 */
export function createViewApi(fetchImpl: typeof fetch, open: () => OpenProject): ViewApi {
  /** The open project and session, or a rejection when there is none. */
  const target = (): { project: string; session: string | undefined } => {
    const { projectId, sessionId } = open();
    if (projectId === null) throw new Error(strings.noOpenProject);
    return { project: projectId, session: sessionId ?? undefined };
  };

  /** The body of an operation call. */
  const callBody = (call: RunCall): Record<string, unknown> => {
    const { project, session } = target();
    return {
      project,
      operation: call.operation,
      params: call.params,
      inputs: call.inputs,
      intent: call.intent,
      surface: "view",
      session,
      based_on: call.based_on,
      supersedes: call.supersedes,
    };
  };

  return {
    async run(call) {
      const answer = await postJson(fetchImpl, "/api/cs/operation", callBody(call));
      if (!isProjectRecord(answer)) throw malformed("/api/cs/operation");
      // An operation that failed while it ran (or was stopped) still answers 200, with the
      // record that says so. That is no success: a caller would drop a draft or go on with
      // the next call. A pending or running record (a background operation) is one.
      if (answer.status === "failed") {
        throw new ApiError(
          200,
          answer.error?.code ?? "operation_failed",
          answer.error?.message ?? strings.operationFailed,
        );
      }
      if (answer.status === "cancelled") {
        throw new ApiError(200, "operation_cancelled", strings.operationCancelled);
      }
      return answer;
    },
    async check(call) {
      const answer = await postJson(fetchImpl, "/api/cs/operation/check", callBody(call));
      const problems = isRecord(answer) ? answer["problems"] : undefined;
      if (!isStringList(problems)) throw malformed("/api/cs/operation/check");
      return problems;
    },
    async undo(to) {
      const { project } = target();
      await postJson(fetchImpl, "/api/cs/undo", { project, to });
    },
    async redo() {
      const { project } = target();
      await postJson(fetchImpl, "/api/cs/redo", { project });
    },
    async cancelRecord(record) {
      const { project, session } = target();
      const answer = await postJson(fetchImpl, "/api/cs/record/cancel", {
        project,
        record,
        surface: "view",
        session,
      });
      if (!isProjectRecord(answer)) throw malformed("/api/cs/record/cancel");
      return answer;
    },
    async decideProposal(proposal, decision) {
      const { project, session } = target();
      const answer = await postJson(fetchImpl, "/api/cs/proposal/decide", {
        project,
        proposal,
        decision,
        surface: "view",
        session,
      });
      if (!isDecision(answer)) throw malformed("/api/cs/proposal/decide");
      return answer;
    },
    async acceptStale(record) {
      const { project, session } = target();
      const answer = await postJson(fetchImpl, "/api/cs/stale/accept", {
        project,
        record,
        surface: "view",
        session,
      });
      if (!isProjectRecord(answer)) throw malformed("/api/cs/stale/accept");
      return answer;
    },
    async history(query) {
      const { project } = target();
      // The open project wins over a `project` in the filters: the call is for the open one.
      const answer = await postJson(fetchImpl, "/api/cs/history", { ...query, project });
      if (!isHistory(answer)) throw malformed("/api/cs/history");
      return answer;
    },
    async get(path, query = {}) {
      target();
      return send(fetchImpl, withQuery(path, query));
    },
    async text(path, query = {}) {
      target();
      const response = await fetchImpl(withQuery(path, query));
      if (!response.ok) throw await failureOf(response);
      return response.text();
    },
    async post(path, body) {
      target();
      return postJson(fetchImpl, path, body);
    },
    async upload(path, query, body) {
      // A caller that names the project owns the whole target: a queued upload goes to the
      // project that took the files even after the user opened another one or went home, and it
      // never borrows the session of whatever project is open now.
      const named = query["project"] !== undefined;
      const { project, session } = named ? { project: undefined, session: undefined } : target();
      const full = withQuery(path, {
        ...query,
        project: query["project"] ?? project,
        session: query["session"] ?? session,
      });
      // No content type of our own: the browser sends the blob's, and the route reads the
      // media type from the query.
      return send(fetchImpl, full, { method: "POST", body });
    },
  };
}

/**
 * @param fetchImpl - `fetch`, or a fake in tests.
 * @returns the calls of the routes that belong to no project: they ask for no open project.
 */
export function createGlobalApi(fetchImpl: typeof fetch): GlobalApi {
  return {
    get(path, query = {}) {
      return send(fetchImpl, withQuery(path, query));
    },
    post(path, body) {
      return postJson(fetchImpl, path, body);
    },
  };
}
