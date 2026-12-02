// Tests of the document actions on a hand-made shell face.

import type { ProjectRecord } from "@cs/project/types";
import type { CitationInput, ProjectFeed, RunCall } from "@cs/ui-shell/service";
import { describe, expect, it } from "vitest";
import { createDocActions } from "./actions.ts";
import type { DocShell } from "./actions.ts";
import type { DocEntry, DocVersionEntry } from "./contract.ts";

function isRecordId(value: string): value is ProjectRecord["id"] {
  return value !== "";
}
function recordIdOf(value: string): ProjectRecord["id"] {
  if (!isRecordId(value)) throw new Error("empty id");
  return value;
}

const emptyRecord: ProjectRecord = {
  id: recordIdOf("rec-1"),
  parents: [],
  kind: "operation",
  component: "doc",
  operation: null,
  operation_version: null,
  actor: "user",
  surface: "view",
  turn: null,
  session: null,
  tool_call: null,
  intent: "",
  params: {},
  inputs: [],
  outputs: [],
  based_on: null,
  supersedes: [],
  deterministic: false,
  status: "done",
  created_at: "2026-01-01T00:00:00.000Z",
};

interface Fake {
  shell: DocShell;
  runs: RunCall[];
  uploads: { path: string; query: Readonly<Record<string, string | undefined>> }[];
  texts: { path: string; query: Readonly<Record<string, string | undefined>> | undefined }[];
  cited: CitationInput[];
  failures: unknown[];
  open(projectId: string | null): void;
}

function fakeShell(
  options: {
    fail?: boolean;
    staged?: unknown;
    text?: string | Error;
    report?: Record<string, unknown>;
  } = {},
): Fake {
  const runs: RunCall[] = [];
  const uploads: Fake["uploads"] = [];
  const texts: Fake["texts"] = [];
  const cited: CitationInput[] = [];
  const failures: unknown[] = [];
  let feed: ProjectFeed = {
    projectId: "p",
    sessionId: "s",
    phase: "ready",
    state: null,
    error: null,
    revision: 1,
  };
  const shell: DocShell = {
    project: { getSnapshot: () => feed, subscribe: () => () => undefined },
    api: {
      run(call) {
        runs.push(call);
        return options.fail === true
          ? Promise.reject(new Error("refused"))
          : Promise.resolve(
              options.report === undefined
                ? emptyRecord
                : { ...emptyRecord, report: options.report },
            );
      },
      check: () => Promise.resolve([]),
      undo: () => Promise.resolve(),
      redo: () => Promise.resolve(),
      cancelRecord: () => Promise.reject(new Error("unused")),
      decideProposal: () => Promise.reject(new Error("unused")),
      acceptStale: () => Promise.reject(new Error("unused")),
      history: () => Promise.reject(new Error("unused")),
      get: () => Promise.reject(new Error("unused")),
      text(path, query) {
        texts.push({ path, query });
        const { text } = options;
        if (text instanceof Error) return Promise.reject(text);
        return Promise.resolve(text ?? "");
      },
      post: () => Promise.reject(new Error("unused")),
      upload(path, query) {
        uploads.push({ path, query });
        return Promise.resolve("staged" in options ? options.staged : { asset: "blob-1" });
      },
    },
    reportFailure: (failure) => {
      failures.push(failure);
    },
    cite: (citation) => {
      cited.push(citation);
    },
  };
  return {
    shell,
    runs,
    uploads,
    texts,
    cited,
    failures,
    open: (projectId) => {
      feed = { ...feed, projectId };
    },
  };
}

const doc: DocEntry = {
  id: "d1",
  kind: "markdown",
  name: "Plan",
  content: "blob-a",
  chars: 3,
  url: null,
  versions: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const version: DocVersionEntry = {
  content: "blob-old",
  name: "Plan",
  chars: 1,
  record: "r-old",
  actor: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
};

describe("createDocActions", () => {
  it("creates a document with no text and returns its id", async () => {
    const fake = fakeShell();
    expect(await createDocActions(fake.shell).create("Notes.md")).toBe("rec-1");
    expect(fake.runs).toEqual([
      {
        operation: "doc.create",
        params: { name: "Notes.md", content: "" },
        intent: expect.any(String),
      },
    ]);
  });

  it("adds a link, leaving the title out when it is empty", async () => {
    const fake = fakeShell();
    const actions = createDocActions(fake.shell);
    await actions.addLink("https://a.test/", " ");
    await actions.addLink("https://a.test/", "A");
    expect(fake.runs.map((run) => run.params)).toEqual([
      { url: "https://a.test/" },
      { url: "https://a.test/", title: "A" },
    ]);
  });

  it("saves only what changed, naming the document by its id", async () => {
    const fake = fakeShell();
    const actions = createDocActions(fake.shell);
    await actions.save(doc, { content: "hello" });
    await actions.save(doc, { name: "New", content: "x" });
    await actions.save(doc, { name: "Only" });
    expect(fake.runs.map((run) => run.params)).toEqual([
      { doc: "d1", content: "hello" },
      { doc: "d1", name: "New", content: "x" },
      { doc: "d1", name: "Only" },
    ]);
  });

  it("answers a save with the new blob from the record's report and its time", async () => {
    const fake = fakeShell({ report: { content: "blob-new", name: "Plan" } });
    const actions = createDocActions(fake.shell);
    expect(await actions.save(doc, { content: "hello" })).toEqual({
      record: "rec-1",
      content: "blob-new",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    // A rename changes no text: it names no blob.
    expect(await actions.save(doc, { name: "Only" })).toEqual({
      record: "rec-1",
      content: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("restores by the version's record and deletes by id", async () => {
    const fake = fakeShell();
    const actions = createDocActions(fake.shell);
    expect(await actions.restore(doc, version)).toBe(true);
    expect(await actions.remove(doc)).toBe(true);
    expect(fake.runs.map((run) => [run.operation, run.params])).toEqual([
      ["doc.restore", { doc: "d1", record: "r-old" }],
      ["doc.delete", { doc: "d1" }],
    ]);
  });

  it("reports a refused call and resolves false", async () => {
    const fake = fakeShell({ fail: true });
    const actions = createDocActions(fake.shell);
    expect(await actions.save(doc, { content: "x" })).toBeNull();
    expect(await actions.create("x")).toBeNull();
    expect(fake.failures).toHaveLength(2);
  });

  it("stages a file in the open project, then imports it by its asset id", async () => {
    const fake = fakeShell();
    const id = await createDocActions(fake.shell).importFile(
      new File(["# hi"], "hi.md", { type: "text/markdown" }),
    );
    expect(id).toBe("rec-1");
    expect(fake.uploads).toEqual([
      {
        path: "/api/cs/asset/stage",
        query: { project: "p", session: "s", name: "hi.md", mime: "text/markdown" },
      },
    ]);
    expect(fake.runs).toEqual([
      {
        operation: "doc.import",
        params: {},
        inputs: [{ role: "file", ref: "blob-1" }],
        intent: expect.any(String),
      },
    ]);
  });

  it("does not import when the answer names no asset or the project changed", async () => {
    const noAsset = fakeShell({ staged: {} });
    expect(await createDocActions(noAsset.shell).importFile(new File(["x"], "a.txt"))).toBeNull();
    expect(noAsset.runs).toEqual([]);
    expect(noAsset.failures).toHaveLength(1);

    const none = fakeShell();
    none.open(null);
    expect(await createDocActions(none.shell).importFile(new File(["x"], "a.txt"))).toBeNull();
    expect(none.uploads).toEqual([]);
  });

  it("reads a text by its blob id, and reports a failed read", async () => {
    const fake = fakeShell({ text: "body" });
    expect(await createDocActions(fake.shell).readText("blob-a")).toBe("body");
    expect(fake.texts).toEqual([{ path: "/api/cs/asset", query: { id: "blob-a" } }]);
    const broken = fakeShell({ text: new Error("gone") });
    expect(await createDocActions(broken.shell).readText("blob-a")).toBeNull();
    expect(broken.failures).toHaveLength(1);
  });

  it("cites a document through the shell", () => {
    const fake = fakeShell();
    createDocActions(fake.shell).cite("d1", "시놉시스");
    expect(fake.cited).toEqual([{ kind: "document", id: "d1", label: "시놉시스" }]);
  });
});
