// The navigator's conversation search: the box's text, the content search of dsh's host behind
// it (debounced, the call before aborted, late answers dropped), and the merge of title matches
// with content hits into the rows the navigator shows. dsh's own sidebar search is the model
// (upstream packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx and tree.ts
// `deriveSearchResults`). No React and no dsh types.

import type { Observable } from "./contract.ts";
import type { WorkspaceRow } from "./navigation.ts";

/** Pause between the latest keystroke and a content search, as dsh's sidebar waits. */
export const SEARCH_DEBOUNCE_MS = 250;

/** dsh's bound on a search query (`session.search`), in UTF-16 code units. */
export const SEARCH_MAX_LENGTH = 500;

/** One content hit of dsh's host: a session whose messages hold the text. */
export interface ContentHit {
  readonly sessionId: string;
  /** A piece of the message around the match. */
  readonly snippet: string;
}

/** One page of content hits. */
export interface ContentPage {
  readonly items: readonly ContentHit[];
  readonly hasMore: boolean;
}

/**
 * The host's content search. Rejects when the host cannot search (it has no message index, or
 * the call failed); the search then reports `unavailable`.
 */
export type SearchContent = (query: string, signal: AbortSignal) => Promise<ContentPage>;

/**
 * `idle`: no query. `pending`: the content search is waiting or under way. `ready`: `hits` answer
 * `query`. `unavailable`: the host could not search; only titles are matched.
 */
export type ContentStatus = "idle" | "pending" | "ready" | "unavailable";

/** The search as the navigator draws it. One object per change. */
export interface SearchState {
  /** The box's text as typed (bounded). */
  readonly text: string;
  /** `text` trimmed: what is matched. Empty while the list shows. */
  readonly query: string;
  readonly content: ContentStatus;
  /** The content hits of `query`, at most the host's result limit. */
  readonly hits: readonly ContentHit[];
  /** The host has more hits than it answered, or more than the limit came. */
  readonly hasMore: boolean;
}

/** The search and its box. */
export interface ConversationSearch extends Observable<SearchState> {
  /** The box's text changed. An empty or blank text returns to the list. */
  setText(this: void, text: string): void;
  /** Stop: abort the call under way; later calls do nothing. */
  dispose(this: void): void;
}

const IDLE: SearchState = { text: "", query: "", content: "idle", hits: [], hasMore: false };

/**
 * Keep the text inside dsh's search contract: no NUL, at most {@link SEARCH_MAX_LENGTH} code
 * units, without cutting a surrogate pair in two.
 * @param text - the box's text.
 * @returns the bounded text.
 */
export function boundQuery(text: string): string {
  const clean = text.replaceAll("\0", "");
  if (clean.length <= SEARCH_MAX_LENGTH) return clean;
  let end = SEARCH_MAX_LENGTH;
  const last = clean.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return clean.slice(0, end);
}

/**
 * Make the search.
 * @param search - the host's content search.
 * @param options.limit - the most hits to keep (dsh's `sessions.searchResultLimit`).
 * @param options.debounceMs - the pause before a content search; default {@link SEARCH_DEBOUNCE_MS}.
 * @returns the search; it never rejects and never logs.
 */
export function createConversationSearch(
  search: SearchContent,
  options: { limit: number; debounceMs?: number },
): ConversationSearch {
  const debounceMs = options.debounceMs ?? SEARCH_DEBOUNCE_MS;
  let state = IDLE;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();

  const publish = (next: SearchState): void => {
    state = next;
    for (const listener of Array.from(listeners)) listener();
  };

  /** Cancel the pending pause and the call under way; their answers are dropped. */
  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
    controller?.abort();
    controller = undefined;
  };

  const start = (query: string): void => {
    const mine = new AbortController();
    controller = mine;
    /** Only the call of the current query lands; an aborted one or one for an older query does not. */
    const current = (): boolean => !disposed && controller === mine && state.query === query;
    const ask = async (): Promise<void> => {
      try {
        const page = await search(query, mine.signal);
        if (!current()) return;
        publish({
          ...state,
          content: "ready",
          hits: page.items.slice(0, options.limit),
          hasMore: page.hasMore || page.items.length > options.limit,
        });
      } catch {
        // The host may have no content index (our bundle opens it, but a profile can switch it
        // to `openAt: never`, and every search then fails); titles still match, and the box says
        // so. Driven by the host's answer, not by an assumption.
        if (!current()) return;
        publish({ ...state, content: "unavailable", hits: [], hasMore: false });
      }
    };
    timer = setTimeout(() => {
      timer = undefined;
      void ask();
    }, debounceMs);
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setText(text) {
      if (disposed) return;
      const bounded = boundQuery(text);
      const query = bounded.trim();
      if (bounded === state.text) return;
      if (query === state.query) {
        publish({ ...state, text: bounded });
        return;
      }
      stop();
      if (query === "") {
        publish({ ...IDLE, text: bounded });
        return;
      }
      publish({ text: bounded, query, content: "pending", hits: [], hasMore: false });
      start(query);
    },
    dispose() {
      disposed = true;
      stop();
      listeners.clear();
    },
  };
}

/** A project row of the results. */
export interface ProjectHit {
  readonly id: string;
  readonly title: string;
}

/** A session row of the results. */
export interface SessionHit {
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly projectTitle: string;
  /** The content hit's piece of message; absent for a title match the host did not return. */
  readonly snippet?: string;
}

/** What the navigator lists while the box has text. */
export interface SearchResults {
  readonly projects: readonly ProjectHit[];
  readonly sessions: readonly SessionHit[];
}

/** What the merge reads of a session; a dsh `SessionSummary` fits. */
export interface SearchSessionInfo {
  readonly id: string;
  readonly displayTitle: string;
  readonly blank: boolean;
  readonly updatedAt: number;
}

/**
 * Merge the title matches and the content hits. Projects whose title holds the query come in
 * the given order. Sessions whose title holds it come newest first, then the content hits the
 * title did not match, in the host's order; a title match the host also returned takes its
 * snippet instead of a second row. Only sessions of our projects count: a hit in a workspace
 * that is not a project is dropped, and so are blank and archived sessions.
 * @param input.query - the trimmed query; empty gives no results.
 * @param input.projects - our projects, in the order the navigator lists them; null while unread.
 * @param input.workspaces - dsh workspaces with their session ids.
 * @param input.sessions - dsh session info by id.
 * @param input.archived - archived session ids.
 * @param input.hits - the content hits of `query`.
 * @returns the rows.
 */
export function mergeSearchResults(input: {
  query: string;
  projects: readonly ProjectHit[] | null;
  workspaces: readonly WorkspaceRow[];
  sessions: Readonly<Record<string, SearchSessionInfo | undefined>>;
  archived: readonly string[];
  hits: readonly ContentHit[];
}): SearchResults {
  const needle = input.query.trim().toLowerCase();
  if (needle === "" || input.projects === null) return { projects: [], sessions: [] };
  const matches = (text: string): boolean => text.toLowerCase().includes(needle);

  // Each session of ours, with its project.
  const owner = new Map<string, ProjectHit>();
  for (const project of input.projects) {
    const workspace = input.workspaces.find((row) => row.workspaceId === project.id);
    for (const id of workspace?.sessionIds ?? []) {
      if (!owner.has(id)) owner.set(id, project);
    }
  }
  const listed = (id: string): SearchSessionInfo | undefined => {
    const info = input.sessions[id];
    if (info === undefined || info.blank || input.archived.includes(id)) return undefined;
    return owner.has(id) ? info : undefined;
  };
  const row = (info: SearchSessionInfo, snippet?: string): SessionHit => {
    const project = owner.get(info.id);
    return {
      id: info.id,
      title: info.displayTitle,
      projectId: project?.id ?? "",
      projectTitle: project?.title ?? "",
      ...(snippet === undefined ? {} : { snippet }),
    };
  };

  const snippets = new Map<string, string>();
  for (const hit of input.hits) {
    if (!snippets.has(hit.sessionId)) snippets.set(hit.sessionId, hit.snippet);
  }
  const byTitle = [...owner.keys()]
    .flatMap((id) => {
      const info = listed(id);
      return info !== undefined && matches(info.displayTitle) ? [info] : [];
    })
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
  const included = new Set(byTitle.map((info) => info.id));
  const sessions = byTitle.map((info) => row(info, snippets.get(info.id)));
  for (const hit of input.hits) {
    const info = listed(hit.sessionId);
    if (info === undefined || included.has(info.id)) continue;
    included.add(info.id);
    sessions.push(row(info, hit.snippet));
  }

  return { projects: input.projects.filter((project) => matches(project.title)), sessions };
}
