import type { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";
import { SESSION_SOURCE, hostOf } from "./host.ts";
import {
  AGENT_PRESET,
  CHAT_TAB_KIND,
  RIGHT_ASSETS_TAB_KIND,
  RIGHT_HISTORY_TAB_KIND,
} from "./ids.ts";
import { strings } from "./strings.ts";

const store = <T>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} });

/** Only the services `hostOf(...)` reads for these calls, with dsh's calls recorded. */
function fakeContext(
  options: {
    created?: string;
    /** dsh's answer to a rename. */
    renamed?: unknown;
    /** What dsh's archive throws, if anything. */
    archiveError?: unknown;
    /** dsh's answer to a search, or what it throws. */
    searched?: unknown;
    /** Mounted right-panel session id. */
    mountedSession?: string;
    /** Currently open right tabs per session. */
    openTabs?: Record<string, Array<{ id: string; kind: string }>>;
    /** Registered right tab kinds. */
    registeredTabs?: readonly string[];
    /** Draft state for `insertChatDraft` tests. */
    draftState?: {
      draft: string;
      draftRev: number;
      phase: string;
      occurrences: unknown[];
      claim?: unknown;
    };
    bailResult?: true | undefined;
    initResult?: "applied" | "preserved" | "blocked";
    omitConversation?: boolean;
    omitScope?: boolean;
    /** What `remote.agentPresets.list()` answers; omitted: the service is absent. */
    roster?: unknown;
  } = {},
) {
  const calls: unknown[][] = [];
  const conversationService = {
    input: {
      for: () => ({
        state: store(
          options.draftState ?? { draft: "", draftRev: 1, phase: "plain", occurrences: [] },
        ),
        focus: () => {
          calls.push(["focus"]);
        },
      }),
      requestDraftInitialization: (binding: unknown, opts: unknown) => {
        calls.push(["requestDraftInitialization", binding, opts]);
        return options.initResult ?? "applied";
      },
    },
  };
  // The roster is read with `ctx.get` (the shell does not inject `remote`), as dsh's client serves it.
  const remote =
    options.roster === undefined
      ? undefined
      : { agentPresets: { list: () => Promise.resolve(options.roster) } };
  const value: unknown = {
    get: (name: string) =>
      name === "conversation" && !options.omitConversation
        ? conversationService
        : name === "remote"
          ? remote
          : undefined,
    workspaces: {
      list: store({
        phase: "ready",
        items: [{ workspaceId: "A", sessionIds: ["s1", "s2"] }],
        archivedSessionIds: [],
      }),
    },
    sessions: {
      list: store({
        phase: "ready",
        ids: ["s1", "s2"],
        byId: {
          s1: {
            id: "s1",
            blank: true,
            updatedAt: 1,
            projectionValues: { agentPreset: "standard" },
          },
          s2: { id: "s2", blank: true, updatedAt: 1, projectionValues: { agentPreset: null } },
        },
      }),
      create: (...args: unknown[]) => {
        calls.push(["create", ...args]);
        return Promise.resolve(options.created ?? "s1");
      },
      refreshProjections: (...args: unknown[]) => {
        calls.push(["refreshProjections", ...args]);
        return Promise.resolve();
      },
      using: (id: unknown, retain: unknown, operation: (reference: unknown) => unknown) => {
        calls.push(["using", id, retain]);
        const binding = { sessionId: id };
        const reference = {
          ready: Promise.resolve(binding),
          binding: {
            ...binding,
            session: {
              rename: (title: unknown) => {
                calls.push(["rename", title]);
                return Promise.resolve(options.renamed ?? { ok: true, value: { title, seq: 1 } });
              },
            },
          },
        };
        return Promise.resolve(operation(reference));
      },
      scope: (id: unknown) =>
        options.omitScope
          ? undefined
          : {
              bail: (subject: unknown, event: string, payload: unknown) => {
                calls.push(["bail", id, subject !== undefined, event, payload]);
                return options.bailResult ?? true;
              },
            },
      search: (query: unknown, signal: unknown) => {
        calls.push(["search", query, signal instanceof AbortSignal]);
        return options.searched instanceof Error
          ? Promise.reject(options.searched)
          : Promise.resolve(options.searched);
      },
      searchResultLimit: 20,
    },
    sidebarRight: {
      mounted: store(options.mountedSession),
      tabsIn: (sessionId: string) => options.openTabs?.[sessionId] ?? [],
      openTab: (kind: string, tabOptions?: unknown) => {
        calls.push(["openTab", kind, tabOptions]);
      },
    },
    sidebarRightTabs: {
      get: (kind: string) =>
        (options.registeredTabs ?? [CHAT_TAB_KIND]).includes(kind) ? { kind } : undefined,
    },
    uiWorkspace: {
      openWorkspace: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve();
      },
      archiveSession: (...args: unknown[]) => {
        calls.push(["archiveSession", ...args]);
        return options.archiveError === undefined
          ? Promise.resolve()
          : Promise.reject(options.archiveError);
      },
    },
  };
  if (!isContext(value)) throw new Error("unreachable");
  return { ctx: value, calls };
}

// The fake carries just the services the code under test reads.
function isContext(value: unknown): value is Context {
  return typeof value === "object" && value !== null && "uiWorkspace" in value;
}

describe("hostOf", () => {
  it("opens a workspace's session under our agent preset", async () => {
    const { ctx, calls } = fakeContext();
    await hostOf(ctx).openWorkspace("A");
    expect(calls).toEqual([["A", undefined, { agentPreset: AGENT_PRESET }]]);
    expect(AGENT_PRESET).toBe("comfy-studio");
  });

  it("opens a session under the role preset asked for, and under ours for any other id", async () => {
    const { ctx, calls } = fakeContext();
    await hostOf(ctx).openWorkspace("A", "cs-director");
    await hostOf(ctx).openWorkspace("A", "standard");
    expect(calls).toEqual([
      ["A", undefined, { agentPreset: "cs-director" }],
      ["A", undefined, { agentPreset: AGENT_PRESET }],
    ]);
  });

  it("reads the roster's ids, leaving out the presets the host reports broken", async () => {
    const roster = {
      ok: true,
      value: {
        presets: [
          { id: "comfy-studio", isDefault: true },
          { id: "cs-writer", isDefault: false, broken: "missing plugin" },
          { id: "cs-director", isDefault: false },
        ],
      },
    };
    const host = hostOf(fakeContext({ roster }).ctx);
    await expect(host.agentPresets?.()).resolves.toEqual(["comfy-studio", "cs-director"]);
  });

  it("rejects when the roster cannot be read", async () => {
    await expect(hostOf(fakeContext().ctx).agentPresets?.()).rejects.toThrow();
    const failed = { ok: false, error: { message: "no" } };
    await expect(hostOf(fakeContext({ roster: failed }).ctx).agentPresets?.()).rejects.toThrow();
  });

  it("refuses a workspace dsh does not list, without calling dsh", async () => {
    const { ctx, calls } = fakeContext();
    await expect(hostOf(ctx).openWorkspace("B")).rejects.toThrow(strings.workspaceNotReady);
    expect(calls).toEqual([]);
  });

  it("reads the preset dsh's session list reports", () => {
    const host = hostOf(fakeContext().ctx);
    expect(host.sessionPreset("s1")).toBe("standard");
    expect(host.sessionPreset("s2")).toBeUndefined();
    expect(host.sessionPreset("nope")).toBeUndefined();
  });

  it("seeds registered right tabs on first open while replacing guide and focusing requested tab", () => {
    const { ctx, calls } = fakeContext({
      mountedSession: "s1",
      openTabs: { s1: [{ id: "tab-guide", kind: "guide" }] },
      registeredTabs: [CHAT_TAB_KIND, RIGHT_ASSETS_TAB_KIND, RIGHT_HISTORY_TAB_KIND],
    });
    hostOf(ctx).openRightTab?.(RIGHT_ASSETS_TAB_KIND);
    expect(calls).toEqual([
      ["openTab", CHAT_TAB_KIND, { replaceTab: "tab-guide" }],
      ["openTab", RIGHT_ASSETS_TAB_KIND, undefined],
      ["openTab", RIGHT_HISTORY_TAB_KIND, undefined],
      ["openTab", RIGHT_ASSETS_TAB_KIND, undefined],
    ]);

    const alreadyOpen = fakeContext({
      mountedSession: "s1",
      openTabs: { s1: [{ id: "t1", kind: CHAT_TAB_KIND }] },
      registeredTabs: [CHAT_TAB_KIND, RIGHT_ASSETS_TAB_KIND, RIGHT_HISTORY_TAB_KIND],
    });
    hostOf(alreadyOpen.ctx).openRightTab?.(RIGHT_HISTORY_TAB_KIND);
    expect(alreadyOpen.calls).toEqual([["openTab", RIGHT_HISTORY_TAB_KIND, undefined]]);
  });

  it("selects a preset by naming the blank session for dsh to reuse", async () => {
    const { ctx, calls } = fakeContext();
    await expect(hostOf(ctx).selectPreset("A", "s1", AGENT_PRESET)).resolves.toBe("selected");
    expect(calls).toEqual([
      ["create", { workspaceId: "A", sessionId: "s1", agentPreset: AGENT_PRESET }],
    ]);
  });

  it("reports a session dsh declined to reuse and reloads its row", async () => {
    const { ctx, calls } = fakeContext({ created: "s9" });
    await expect(hostOf(ctx).selectPreset("A", "s1", AGENT_PRESET)).resolves.toBe("declined");
    expect(calls).toEqual([
      ["create", { workspaceId: "A", sessionId: "s1", agentPreset: AGENT_PRESET }],
      ["refreshProjections", "s1"],
    ]);
  });

  it("refuses an unlisted workspace or session without calling dsh", async () => {
    const { ctx, calls } = fakeContext();
    const host = hostOf(ctx);
    await expect(host.selectPreset("B", "s1", AGENT_PRESET)).rejects.toThrow(
      strings.workspaceNotReady,
    );
    await expect(host.selectPreset("A", "nope", AGENT_PRESET)).rejects.toThrow(
      strings.unknownSession,
    );
    expect(calls).toEqual([]);
  });
});

/** dsh's archive refusal as its client service throws it (upstream workspace-controller). */
function archiveRefusal(code: string): Error {
  const error = new Error(`workspace session archive failed: ${code}`);
  Object.defineProperty(error, "name", { value: "WorkspaceArchiveError" });
  Object.defineProperty(error, "rpcError", { value: { code, message: code } });
  return error;
}

describe("hostOf session verbs", () => {
  it("renames through a session reference under our own source", async () => {
    const { ctx, calls } = fakeContext();
    await hostOf(ctx).renameSession("s1", "Sketches");
    expect(calls).toEqual([
      ["using", "s1", { source: SESSION_SOURCE }],
      ["rename", "Sketches"],
    ]);
  });

  it("turns dsh's refused rename into its message, and refuses an unlisted session", async () => {
    const { ctx, calls } = fakeContext({
      renamed: { ok: false, error: { code: "session/x", message: "title refused" } },
    });
    const host = hostOf(ctx);
    await expect(host.renameSession("s1", "x")).rejects.toThrow("title refused");
    await expect(host.renameSession("nope", "x")).rejects.toThrow(strings.unknownSession);
    expect(calls).toHaveLength(2);
  });

  it("archives, and asks to stop running work when told to", async () => {
    const { ctx, calls } = fakeContext();
    const host = hostOf(ctx);
    await expect(host.archiveSession("s1", false)).resolves.toBe("archived");
    await expect(host.archiveSession("s2", true)).resolves.toBe("archived");
    expect(calls).toEqual([
      ["archiveSession", "s1", { stopActivity: false }],
      ["archiveSession", "s2", { stopActivity: true }],
    ]);
  });

  it("tells dsh's refusal for running work from any other", async () => {
    await expect(
      hostOf(
        fakeContext({ archiveError: archiveRefusal("workspace/session-active") }).ctx,
      ).archiveSession("s1", false),
    ).resolves.toBe("active");
    await expect(
      hostOf(fakeContext({ archiveError: archiveRefusal("workspace/other") }).ctx).archiveSession(
        "s1",
        false,
      ),
    ).rejects.toThrow("workspace/other");
    await expect(
      hostOf(fakeContext({ archiveError: new Error("plain") }).ctx).archiveSession("s1", false),
    ).rejects.toThrow("plain");
  });

  it("searches the host's messages and passes the hits on", async () => {
    const { ctx, calls } = fakeContext({
      searched: {
        ok: true,
        value: { items: [{ sessionId: "s1", snippet: "…cat…" }], hasMore: true },
      },
    });
    const host = hostOf(ctx);
    await expect(host.searchSessions("cat", new AbortController().signal)).resolves.toEqual({
      items: [{ sessionId: "s1", snippet: "…cat…" }],
      hasMore: true,
    });
    expect(calls).toEqual([["search", "cat", true]]);
    expect(host.searchLimit()).toBe(20);
  });

  it("rejects when the host answers an error or cannot search", async () => {
    const signal = new AbortController().signal;
    await expect(
      hostOf(
        fakeContext({ searched: { ok: false, error: { code: "x", message: "no index" } } }).ctx,
      ).searchSessions("cat", signal),
    ).rejects.toThrow("no index");
    await expect(
      hostOf(fakeContext({ searched: new Error("unknown method") }).ctx).searchSessions(
        "cat",
        signal,
      ),
    ).rejects.toThrow("unknown method");
  });

  it("inserts citations via slash/input-insert-text on plain drafts and focuses composer", async () => {
    const { ctx, calls } = fakeContext({
      draftState: { draft: "Look at", draftRev: 4, phase: "plain", occurrences: [] },
    });
    const outcome = await hostOf(ctx).insertChatDraft?.("s1", "@[hero](cs:asset/a1)");
    expect(outcome).toBe("inserted");
    expect(calls).toContainEqual([
      "bail",
      "s1",
      true,
      "slash/input-insert-text",
      { text: " @[hero](cs:asset/a1) ", span: { start: 7, end: 7, draftRev: 4 } },
    ]);
    expect(calls).toContainEqual(["focus"]);
  });

  it("falls back to requestDraftInitialization when the draft has chips or sending blocks it", async () => {
    const withChip = fakeContext({
      draftState: {
        draft: "/goal run",
        draftRev: 2,
        phase: "claimed",
        occurrences: [{ ref: "a" }],
        claim: { token: "/goal " },
      },
      initResult: "applied",
    });
    await expect(
      hostOf(withChip.ctx).insertChatDraft?.("s1", "@[doc](cs:document/d1)"),
    ).resolves.toBe("inserted");
    expect(withChip.calls).toContainEqual([
      "requestDraftInitialization",
      expect.objectContaining({ sessionId: "s1" }),
      { prompt: "@[doc](cs:document/d1) ", whenDraftExists: "append" },
    ]);

    const sending = fakeContext({
      draftState: { draft: "", draftRev: 1, phase: "sending", occurrences: [] },
    });
    await expect(
      hostOf(sending.ctx).insertChatDraft?.("s1", "@[doc](cs:document/d1)"),
    ).resolves.toBe("blocked");

    const noConv = fakeContext({ omitConversation: true });
    await expect(
      hostOf(noConv.ctx).insertChatDraft?.("s1", "@[doc](cs:document/d1)"),
    ).resolves.toBe("blocked");
  });
});
