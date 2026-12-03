import { describe, expect, it } from "vitest";
import {
  followMainSession,
  listedOrHome,
  mostUrgent,
  nextTabIndex,
  pendingProposalCounts,
  pickSession,
  csPresetsOf,
  presetOfProjection,
  presetToRestore,
  projectDot,
  projectOfSession,
  projectSessions,
  sessionDot,
  startupRestore,
  visibleSessions,
  type SessionInfo,
  type SessionStatusFacts,
  type WorkspaceRow,
} from "./navigation.ts";

const s = (id: string, updatedAt: number, blank = false): SessionInfo => ({
  id,
  updatedAt,
  blank,
});

describe("projectOfSession", () => {
  const workspaces: WorkspaceRow[] = [
    { workspaceId: "p1", sessionIds: ["a", "b"] },
    { workspaceId: "p2", sessionIds: ["c"] },
    { workspaceId: "other", sessionIds: ["d"] },
  ];
  const projects = [{ id: "p1" }, { id: "p2" }];

  it.each([
    ["a", "p1"],
    ["c", "p2"],
    ["d", null],
    ["zzz", null],
    [undefined, null],
  ])("places %s in %s", (session, expected) => {
    expect(projectOfSession(projects, workspaces, session)).toBe(expected);
  });

  it("is null while the project list is unread", () => {
    expect(projectOfSession(null, workspaces, "a")).toBeNull();
  });
});

describe("followMainSession", () => {
  const cases: [string, Parameters<typeof followMainSession>[0], string | null][] = [
    [
      "first call keeps an open project",
      { previous: undefined, sessionProject: "b", open: "a" },
      "a",
    ],
    [
      "first call adopts the session's project",
      { previous: undefined, sessionProject: "b", open: null },
      "b",
    ],
    ["first call with nothing", { previous: undefined, sessionProject: null, open: null }, null],
    ["session outside any project", { previous: "a", sessionProject: null, open: "a" }, "a"],
    ["session did not move", { previous: "a", sessionProject: "a", open: "x" }, "x"],
    ["session moved to the open project", { previous: "a", sessionProject: "b", open: "b" }, "b"],
    ["user navigation in flight", { previous: "a", sessionProject: "b", open: "x" }, "x"],
    [
      "session moved while center was in sync",
      { previous: "a", sessionProject: "b", open: "a" },
      "b",
    ],
    [
      "session moved while on home, previous null",
      { previous: null, sessionProject: "b", open: null },
      "b",
    ],
    [
      "previous null, user opened something",
      { previous: null, sessionProject: "b", open: "x" },
      "x",
    ],
    [
      "session moved while on home, previous set",
      { previous: "a", sessionProject: "b", open: null },
      "b",
    ],
  ];
  it.each(cases)("%s", (_name, input, expected) => {
    expect(followMainSession(input)).toBe(expected);
  });
});

describe("startupRestore", () => {
  it("swallows the first resolution to a project while armed and home", () => {
    expect(startupRestore({ armed: true, sessionProject: "a", open: null })).toEqual({
      swallow: true,
      armed: false,
    });
  });
  it("waits while the session is in no project", () => {
    expect(startupRestore({ armed: true, sessionProject: null, open: null })).toEqual({
      swallow: false,
      armed: true,
    });
  });
  it("swallows nothing once disarmed", () => {
    expect(startupRestore({ armed: false, sessionProject: "a", open: null })).toEqual({
      swallow: false,
      armed: false,
    });
  });
  it("uses the arming up without swallowing when a project is already open", () => {
    expect(startupRestore({ armed: true, sessionProject: "a", open: "b" })).toEqual({
      swallow: false,
      armed: false,
    });
  });
});

describe("listedOrHome", () => {
  it("keeps a listed project", () => {
    expect(listedOrHome([{ id: "a" }], "a")).toBe("a");
  });
  it("sends an unlisted project home", () => {
    expect(listedOrHome([{ id: "a" }], "b")).toBeNull();
    expect(listedOrHome([], "b")).toBeNull();
  });
  it("leaves it alone while the list is unread or nothing is open", () => {
    expect(listedOrHome(null, "b")).toBe("b");
    expect(listedOrHome([{ id: "a" }], null)).toBeNull();
  });
});

describe("projectSessions", () => {
  const workspace: WorkspaceRow = { workspaceId: "p", sessionIds: ["a", "b", "c", "d", "gone"] };
  const sessions = { a: s("a", 1), b: s("b", 5), c: s("c", 5), d: s("d", 9), x: s("x", 99) };

  it("sorts newest first, keeping workspace order on ties", () => {
    expect(projectSessions(workspace, sessions, []).map((r) => r.id)).toEqual(["d", "b", "c", "a"]);
  });
  it("drops archived and unknown sessions", () => {
    expect(projectSessions(workspace, sessions, ["d"]).map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
  it("is empty without a workspace", () => {
    expect(projectSessions(undefined, sessions, [])).toEqual([]);
  });
});

describe("pickSession", () => {
  const written = s("w", 5);
  const newer = s("n", 9);
  const blank = s("b", 7, true);
  const rows = [newer, blank, written];

  it("prefers the wanted session when listed", () => {
    expect(pickSession(rows, "w", "b")).toBe(blank);
  });
  it("ignores a wanted session that is not listed", () => {
    expect(pickSession(rows, "w", "nope")).toBe(written);
  });
  it("keeps the current session when it is written", () => {
    expect(pickSession(rows, "w")).toBe(written);
  });
  it("keeps a current session of the project even when it is blank", () => {
    // The chat the user just started must not be swapped for an older one on the way back.
    expect(pickSession(rows, "b")).toBe(blank);
  });
  it("takes the newest written row when the current session is elsewhere", () => {
    expect(pickSession(rows, "foreign")).toBe(newer);
    expect(pickSession(rows, undefined)).toBe(newer);
  });
  it("falls back to a blank current session", () => {
    expect(pickSession([blank], "b")).toBe(blank);
  });
  it("gives nothing when no row fits", () => {
    expect(pickSession([blank], "foreign")).toBeUndefined();
    expect(pickSession([], undefined)).toBeUndefined();
  });
});

describe("visibleSessions", () => {
  const rows = [s("a", 3), s("b", 2, true), s("c", 1, true)];
  it("hides blank rows except the current one, keeping order", () => {
    expect(visibleSessions(rows, "c").map((r) => r.id)).toEqual(["a", "c"]);
    expect(visibleSessions(rows, undefined).map((r) => r.id)).toEqual(["a"]);
  });
});

describe("presetToRestore", () => {
  const base = {
    project: "p1",
    session: s("a", 1, true),
    archived: false,
    listed: "standard",
    wanted: "ours",
  };

  it("puts a blank project chat on another preset back", () => {
    expect(presetToRestore(base)).toBe(true);
  });

  it.each([
    ["already on our preset", { listed: "ours" }],
    ["on a role preset of ours", { listed: "cs-writer" }],
    ["reporting no preset yet", { listed: undefined }],
    ["outside every project", { project: null }],
    ["not listed", { session: undefined }],
    ["with a conversation", { session: s("a", 1, false) }],
    ["archived", { archived: true }],
  ])("leaves a session %s alone", (_name, patch) => {
    expect(presetToRestore({ ...base, ...patch })).toBe(false);
  });
});

const status = (patch: Partial<SessionStatusFacts> = {}): SessionStatusFacts => ({
  running: false,
  pendingInteraction: undefined,
  completionUnread: false,
  ...patch,
});

describe("sessionDot", () => {
  it.each([
    ["an approval", { pendingInteraction: { kind: "approval" }, running: true }, "warning"],
    ["a plan review", { pendingInteraction: { kind: "plan-review" } }, "warning"],
    ["a question", { pendingInteraction: { kind: "question" }, completionUnread: true }, "warning"],
    ["a running turn", { running: true, completionUnread: true }, "ongoing"],
    ["an unseen finished turn", { completionUnread: true }, "done"],
    ["nothing", {}, null],
    ["an interaction kind dsh does not show", { pendingInteraction: { kind: "other" } }, null],
  ] as const)("shows %s by dsh's precedence", (_name, patch, dot) => {
    expect(sessionDot(status(patch))).toBe(dot);
  });

  it("reads the list row's running flag only while the status has no running fact", () => {
    expect(sessionDot(undefined, true)).toBe("ongoing");
    expect(sessionDot(status({ running: undefined }), true)).toBe("ongoing");
    expect(sessionDot(status({ running: false }), true)).toBeNull();
    expect(sessionDot(undefined, undefined)).toBeNull();
  });
});

describe("mostUrgent and projectDot", () => {
  it("ranks warning over ongoing over done", () => {
    expect(mostUrgent(["done", null, "ongoing"])).toBe("ongoing");
    expect(mostUrgent(["ongoing", "warning", "done"])).toBe("warning");
    expect(mostUrgent([null, "done"])).toBe("done");
    expect(mostUrgent([])).toBeNull();
  });

  it("takes the most urgent session of the project, archived ones left out", () => {
    const statuses = new Map<string, SessionStatusFacts>([
      ["a", status({ completionUnread: true })],
      ["b", status({ pendingInteraction: { kind: "approval" } })],
    ]);
    const running = new Map([["c", true]]);
    const dot = (ids: string[], archived: string[] = []) =>
      projectDot(
        ids,
        archived,
        (id) => statuses.get(id),
        (id) => running.get(id),
      );
    expect(dot(["a", "b", "c"])).toBe("warning");
    expect(dot(["a", "b", "c"], ["b"])).toBe("ongoing");
    expect(dot(["a"])).toBe("done");
    expect(dot(["z"])).toBeNull();
  });
});

describe("nextTabIndex", () => {
  it.each([
    ["ArrowRight", 1, 3, 2],
    ["ArrowRight", 2, 3, 0],
    ["ArrowRight", -1, 3, 0],
    ["ArrowLeft", 1, 3, 0],
    ["ArrowLeft", 0, 3, 2],
    ["ArrowLeft", -1, 3, 2],
    ["Home", 2, 3, 0],
    ["End", 0, 3, 2],
    ["Enter", 0, 3, null],
    ["ArrowRight", -1, 0, null],
  ] as const)("%s from %i of %i goes to %s", (key, index, count, next) => {
    expect(nextTabIndex(key, index, count)).toBe(next);
  });
});

describe("pendingProposalCounts", () => {
  it("counts pending proposals by the session that made them", () => {
    const counts = pendingProposalCounts({
      r1: { status: "pending", session: "a" },
      r2: { status: "pending", session: "a" },
      r3: { status: "accepted", session: "a" },
      r4: { status: "pending", session: "b" },
      r5: { status: "rejected", session: "b" },
      r6: { status: "pending", session: null },
    });
    expect([...counts]).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });

  it("counts a delegated child's pending proposals on the row of the session that delegated", () => {
    const counts = pendingProposalCounts({
      r1: { status: "pending", session: "a" },
      r2: { status: "pending", session: "child", parent_session: "a" },
      r3: { status: "pending", session: "child2", parent_session: "b" },
      r4: { status: "accepted", session: "child", parent_session: "a" },
    });
    expect([...counts]).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });

  it("counts nothing before the state is read", () => {
    expect(pendingProposalCounts(undefined).size).toBe(0);
  });
});

describe("csPresetsOf", () => {
  it("keeps ours in the menu's order whatever the roster's order", () => {
    expect(csPresetsOf(["standard", "cs-reviewer", "comfy-studio", "cs-director"])).toEqual([
      "cs-director",
      "comfy-studio",
      "cs-reviewer",
    ]);
  });

  it("is empty for a roster without ours", () => {
    expect(csPresetsOf(["standard"])).toEqual([]);
  });
});

describe("presetOfProjection", () => {
  it("reads the preset a list row reports", () => {
    expect(presetOfProjection({ agentPreset: "cs-writer" })).toBe("cs-writer");
  });

  it.each([[undefined], [null], [{}], [{ agentPreset: 3 }], ["x"]])(
    "reads nothing from %j",
    (projected) => {
      expect(presetOfProjection(projected)).toBeUndefined();
    },
  );
});
