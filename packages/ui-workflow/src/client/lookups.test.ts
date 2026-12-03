// Tests of the lookups' model: reading the three answers, the candidate list's states and filter,
// the run rows, the import params and the readiness line's text.

import type { ReadinessAnswer, ServerRunItem } from "@cs/workflow/lookup-wire";
import type { WorkflowParam } from "@cs/comfy/workflow";
import { describe, expect, it } from "vitest";
import type { WorkflowEntry } from "./contract.ts";
import {
  addCandidate,
  candidateGroups,
  classesLine,
  createLatest,
  defaultSavedName,
  filterSaved,
  freeCount,
  hasRun,
  hasSaved,
  importNameError,
  importRunParams,
  importSavedParams,
  notesOf,
  parseCandidates,
  parseReadiness,
  AUTO_FAMILY,
  parseServerRuns,
  parseServerSaved,
  readinessView,
  runRows,
  savedFolder,
  savedName,
  savedSize,
  valueText,
} from "./lookups.ts";

function param(node: string, input: string, value: string | number | boolean): WorkflowParam {
  return {
    id: `${node}.${input}`,
    nodeId: node,
    input,
    label: input,
    type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text",
    default: value,
  };
}

function candidate(
  node: string,
  input: string,
  value: string | number | boolean,
  extra: { title?: string; classType?: string; exposed?: boolean } = {},
): unknown {
  return {
    node,
    input,
    class_type: extra.classType ?? "KSampler",
    title: extra.title ?? null,
    field: param(node, input, value),
    exposed: extra.exposed ?? false,
  };
}

function answerOf(items: unknown[], catalog = true) {
  const parsed = parseCandidates({ catalog, candidates: items });
  if (parsed === null) throw new Error("not an answer");
  return parsed;
}

describe("parseCandidates", () => {
  it("reads candidates and leaves a malformed one out", () => {
    const parsed = parseCandidates({
      catalog: true,
      candidates: [
        candidate("2", "steps", 20, { title: "Sampler" }),
        { node: "3", input: "x" },
        candidate("1", "text", "a fox", { classType: "CLIPTextEncode", exposed: true }),
      ],
    });
    expect(parsed?.catalog).toBe(true);
    expect(parsed?.candidates.map((item) => `${item.node}.${item.input}`)).toEqual([
      "2.steps",
      "1.text",
    ]);
    expect(parsed?.candidates[0]?.title).toBe("Sampler");
    expect(parsed?.candidates[1]?.exposed).toBe(true);
  });

  it("is null for what is not an answer, and says no catalog unless told so", () => {
    expect(parseCandidates(null)).toBeNull();
    expect(parseCandidates({ candidates: "x" })).toBeNull();
    expect(parseCandidates({ candidates: [] })).toEqual({ catalog: false, candidates: [] });
  });
});

describe("candidateGroups", () => {
  const answer = answerOf([
    candidate("10", "seed", 1, { title: "Late" }),
    candidate("2", "steps", 20, { title: "Sampler" }),
    candidate("2", "cfg", 7, { title: "Sampler" }),
    candidate("1", "text", "a red fox\nwith a tail", { classType: "CLIPTextEncode" }),
    candidate("3", "filename_prefix", "fox", { classType: "SaveImage", exposed: true }),
  ]);

  it("groups by node in numeric node order and keeps the host's input order", () => {
    const groups = candidateGroups(answer, [], "");
    expect(groups.map((group) => group.node)).toEqual(["1", "2", "3", "10"]);
    expect(groups[1]?.rows.map((row) => row.candidate.input)).toEqual(["steps", "cfg"]);
    expect(groups[1]?.title).toBe("Sampler");
    expect(groups[0]?.classType).toBe("CLIPTextEncode");
  });

  it("marks exposed and picked candidates and counts the free ones", () => {
    const draft = [param("2", "steps", 20)];
    const rows = candidateGroups(answer, draft, "").flatMap((group) => group.rows);
    const stateOf = (id: string) =>
      rows.find((row) => `${row.candidate.node}.${row.candidate.input}` === id)?.state;
    expect(stateOf("3.filename_prefix")).toBe("exposed");
    expect(stateOf("2.steps")).toBe("picked");
    expect(stateOf("2.cfg")).toBe("free");
    expect(freeCount(answer, draft)).toBe(3);
  });

  const ids = (query: string) =>
    candidateGroups(answer, [], query).flatMap((group) =>
      group.rows.map((row) => `${row.candidate.node}.${row.candidate.input}`),
    );

  it("filters by title, class, input, node id and value, without case", () => {
    // The class "KSampler" matches too, so node 10 (titled "Late") is kept.
    expect(ids("SAMPLER")).toEqual(["2.steps", "2.cfg", "10.seed"]);
    expect(ids("late")).toEqual(["10.seed"]);
    expect(ids("saveimage")).toEqual(["3.filename_prefix"]);
    expect(ids("cfg")).toEqual(["2.cfg"]);
    expect(ids("fox")).toEqual(["1.text", "3.filename_prefix"]);
    expect(ids("  ")).toHaveLength(5);
    expect(ids("nothing")).toEqual([]);
  });

  it("shows a value as one cut line", () => {
    expect(valueText("a\n  b")).toBe("a b");
    expect(valueText("x".repeat(100))).toBe(`${"x".repeat(60)}…`);
    expect(valueText(false)).toBe("false");
  });
});

describe("addCandidate", () => {
  const first = parseCandidates({ candidates: [candidate("2", "steps", 20)] })?.candidates[0];
  if (first === undefined) throw new Error("no candidate");

  it("appends the field at the end", () => {
    const fields = [param("1", "text", "a")];
    expect(addCandidate(fields, first).map((field) => field.id)).toEqual(["1.text", "2.steps"]);
  });

  it("does not add the same input twice", () => {
    const fields = [param("2", "steps", 5)];
    expect(addCandidate(fields, first)).toBe(fields);
  });
});

describe("the server's runs", () => {
  const imported: ServerRunItem = {
    run: "a",
    queued_at: null,
    nodes: 3,
    classes: ["A", "B", "C", "D", "E", "F"],
    imported: "w1",
  };
  const fresh: ServerRunItem = { ...imported, run: "b", imported: null, classes: ["A"] };

  it("reads each of the three shapes", () => {
    const target = { provider: "comfy", target: "one" };
    expect(parseServerRuns({ supported: false, target: null, message: "none" })).toEqual({
      supported: false,
      target: null,
      message: "none",
    });
    expect(parseServerRuns({ supported: true, ok: false, target, message: "down" })).toEqual({
      supported: true,
      ok: false,
      target,
      message: "down",
    });
    const ok = parseServerRuns({
      supported: true,
      ok: true,
      target,
      runs: [
        { run: "a", queued_at: "2026-01-01T00:00:00Z", nodes: 4, classes: ["X"], imported: "w1" },
        7,
      ],
    });
    expect(ok).toEqual({
      supported: true,
      ok: true,
      target,
      runs: [
        { run: "a", queued_at: "2026-01-01T00:00:00Z", nodes: 4, classes: ["X"], imported: "w1" },
      ],
    });
    expect(parseServerRuns({ supported: true, ok: true, runs: [] })).toBeNull();
    expect(parseServerRuns("x")).toBeNull();
  });

  it("marks an imported run with its template's name and keeps every run pickable", () => {
    const workflows: WorkflowEntry[] = [
      {
        id: "w1",
        name: "Fox",
        description: "",
        nodes: 3,
        fields: [],
        parentId: null,
        parentName: null,
        target: null,
        createdAt: "",
        updatedAt: "",
      },
    ];
    const rows = runRows([imported, fresh], workflows);
    expect(rows.map((row) => row.importedName)).toEqual(["Fox", null]);
    // A template that is gone leaves the mark without a name.
    expect(runRows([imported], [])[0]?.importedName).toBeNull();
    expect(hasRun([imported, fresh], "b")).toBe(true);
    expect(hasRun([imported, fresh], "z")).toBe(false);
    expect(hasRun([imported], null)).toBe(false);
  });

  it("shows a few class names and how many more", () => {
    expect(classesLine(imported)).toBe("A, B, C, D 외 2개");
    expect(classesLine(fresh)).toBe("A");
  });

  it("builds the params: no target or name unless given", () => {
    expect(importRunParams(null, "r1", "  ")).toEqual({ run: "r1" });
    expect(importRunParams({ provider: "comfy", target: "one" }, "r1", " Fox ")).toEqual({
      target: { provider: "comfy", target: "one" },
      run: "r1",
      name: "Fox",
    });
    expect(importNameError("")).toBeNull();
    expect(importNameError("x".repeat(101))).not.toBeNull();
  });
});

describe("the workflows a server has saved", () => {
  const target = { provider: "comfy", target: "one" };

  it("reads the answer and leaves out what is not an item", () => {
    expect(parseServerSaved({ supported: false, target: null, message: "none" })).toEqual({
      supported: false,
      target: null,
      message: "none",
    });
    expect(parseServerSaved({ supported: true, ok: false, target, message: "down" })).toEqual({
      supported: true,
      ok: false,
      target,
      message: "down",
    });
    expect(
      parseServerSaved({
        supported: true,
        ok: true,
        target,
        total: 5,
        workflows: [
          { path: "a/b.json", modified_at: "2026-01-01T00:00:00Z", bytes: 12 },
          3,
          { path: "" },
        ],
      }),
    ).toEqual({
      supported: true,
      ok: true,
      target,
      total: 5,
      workflows: [{ path: "a/b.json", modified_at: "2026-01-01T00:00:00Z", bytes: 12 }],
    });
    expect(parseServerSaved({ supported: true, ok: true, target, workflows: "x" })).toBeNull();
    expect(parseServerSaved("x")).toBeNull();
  });

  it("names a path and its folder", () => {
    expect(savedName("fox/portraits/Fox Base.json")).toBe("Fox Base");
    expect(savedName("plain.JSON")).toBe("plain");
    expect(savedName("noext")).toBe("noext");
    expect(savedFolder("fox/portraits/Fox Base.json")).toBe("fox/portraits");
    expect(savedFolder("plain.json")).toBe("");
  });

  it("filters by a case-insensitive part of the path", () => {
    const items = [
      { path: "Fox/Base.json", modified_at: null, bytes: null },
      { path: "cat.json", modified_at: null, bytes: null },
    ];
    expect(filterSaved(items, "  ")).toBe(items);
    expect(filterSaved(items, "fox/b").map((item) => item.path)).toEqual(["Fox/Base.json"]);
    expect(filterSaved(items, "zzz")).toEqual([]);
    expect(hasSaved(items, "cat.json")).toBe(true);
    expect(hasSaved(items, null)).toBe(false);
  });

  it("writes a size for people", () => {
    expect(savedSize(null)).toBe("");
    expect(savedSize(512)).toBe("512 B");
    expect(savedSize(12595)).toBe("12.3 KB");
    expect(savedSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("starts the template name from the file name, cut to the limit", () => {
    expect(defaultSavedName("a/Fox Base.json")).toBe("Fox Base");
    expect(Array.from(defaultSavedName(`${"가".repeat(300)}.json`))).toHaveLength(100);
  });

  it("builds the params and reads the notes", () => {
    expect(importSavedParams(null, "a.json", " ")).toEqual({ path: "a.json" });
    expect(importSavedParams(target, "a.json", " Fox ")).toEqual({
      target,
      path: "a.json",
      name: "Fox",
    });
    expect(notesOf({ notes: ["a", " ", "b"] })).toEqual(["a", "b"]);
    expect(notesOf({ notes: 3 })).toEqual([]);
    expect(notesOf(undefined)).toEqual([]);
  });
});

describe("parseReadiness and readinessView", () => {
  const target = { provider: "comfy", target: "one" };
  const checked = (extra: Record<string, unknown>): ReadinessAnswer | null =>
    parseReadiness({
      target,
      ok: true,
      ready: true,
      missing_nodes: [],
      missing_models: [],
      unverifiable: [],
      warnings: [],
      families: [],
      ...extra,
    });

  it("shows nothing for no place, and the sentence for a place that could not be read", () => {
    expect(readinessView(parseReadiness({ target: null, message: "pick one" }))).toEqual({
      kind: "none",
    });
    expect(readinessView(null)).toEqual({ kind: "none" });
    expect(readinessView(parseReadiness({ target, ok: false, message: "down" }))).toEqual({
      kind: "failed",
      message: "down",
    });
    expect(parseReadiness({ ok: true })).toBeNull();
  });

  it("says ready when nothing is missing, without an open list", () => {
    const view = readinessView(checked({}));
    expect(view).toMatchObject({
      kind: "checked",
      headline: "준비됨",
      ready: true,
      expandable: false,
    });
  });

  it("counts what is missing, in one headline", () => {
    const use = { node: "1", input: "ckpt_name", file: "a.safetensors" };
    const view = readinessView(
      checked({
        ready: false,
        missing_nodes: ["Foo", "Bar"],
        missing_models: [use],
        unverifiable: [use, { ...use, node: "2" }],
      }),
    );
    expect(view).toMatchObject({
      kind: "checked",
      ready: false,
      headline: "없는 노드 2개 · 없는 모델 파일 1개 · 확인할 수 없는 모델 파일 2개",
      expandable: true,
    });
  });

  it("is ready with only unverifiable files said in the headline, and carries warnings and families", () => {
    const view = readinessView(
      checked({
        unverifiable: [{ node: "1", input: "ckpt_name", file: "a.safetensors" }],
        warnings: ["steps too low"],
        families: [
          {
            node: "1",
            input: "ckpt_name",
            file: "a.safetensors",
            family: "sdxl",
            family_name: "SDXL",
            evidence: "filename",
          },
          {
            node: "2",
            input: "lora_name",
            file: "b.safetensors",
            family: null,
            family_name: null,
            evidence: "unknown",
          },
        ],
      }),
    );
    if (view.kind !== "checked") throw new Error("not checked");
    expect(view.headline).toBe("확인할 수 없는 모델 파일 1개");
    expect(view.warnings).toEqual(["steps too low"]);
    // A file whose family is not known is not listed.
    expect(view.families).toEqual([{ file: "a.safetensors", family: "SDXL" }]);
    expect(view.declarable).toBe(false);
    expect(view.familyRows).toEqual([]);
  });

  it("reads an answer of an older host (no declaration fields) as not declarable", () => {
    const answer = checked({
      families: [
        {
          node: "1",
          input: "ckpt_name",
          file: "a.safetensors",
          family: "sdxl",
          family_name: "SDXL",
          evidence: "filename",
        },
      ],
    });
    expect(answer).toMatchObject({ ok: true, declarable: false, family_choices: [] });
    const view = readinessView(answer);
    if (view.kind !== "checked") throw new Error("not checked");
    expect(view.expandable).toBe(false);
    expect(view.families).toEqual([{ file: "a.safetensors", family: "SDXL" }]);
  });

  it("offers the family section on a declarable place, once per file", () => {
    const entry = {
      node: "1",
      input: "ckpt_name",
      folder: "checkpoints",
      file: "a.safetensors",
      intact: true,
      family: "sdxl",
      family_name: "SDXL",
      evidence: "declared",
    };
    const view = readinessView(
      checked({
        declarable: true,
        family_choices: [{ id: "sdxl", name: "SDXL" }, { id: 3 }, "x"],
        families: [
          entry,
          { ...entry, node: "2" },
          {
            ...entry,
            node: "3",
            file: "b\nc.safetensors",
            intact: false,
            family: null,
            family_name: null,
            evidence: "unknown",
          },
          {
            ...entry,
            node: "4",
            file: "d.safetensors",
            family: null,
            family_name: null,
            evidence: "conflict",
          },
        ],
      }),
    );
    if (view.kind !== "checked") throw new Error("not checked");
    expect(view.declarable).toBe(true);
    expect(view.choices).toEqual([{ id: "sdxl", name: "SDXL" }]);
    expect(view.families).toEqual([]);
    expect(view.familyRows.map((row) => [row.file, row.intact, row.selected])).toEqual([
      ["a.safetensors", true, "sdxl"],
      ["b\nc.safetensors", false, AUTO_FAMILY],
      ["d.safetensors", true, AUTO_FAMILY],
    ]);
    // Two files whose family is unknown or in conflict: said quietly, the workflow stays ready.
    expect(view.headline).toBe("준비됨 · 계열을 알 수 없는 모델 파일 2개");
    expect(view.ready).toBe(true);
    expect(view.expandable).toBe(true);
  });

  it("reads a family entry without `intact` as cut", () => {
    const answer = checked({
      declarable: true,
      families: [
        { node: "1", input: "i", file: "a", folder: "loras", family: null, evidence: "unknown" },
      ],
    });
    if (answer === null || answer.target === null || !answer.ok) throw new Error("not checked");
    expect(answer.families[0]?.intact).toBe(false);
  });
});

describe("createLatest", () => {
  it("lets only the newest ticket count", () => {
    const latest = createLatest();
    const first = latest.begin();
    const second = latest.begin();
    expect(latest.current(first)).toBe(false);
    expect(latest.current(second)).toBe(true);
    latest.begin();
    expect(latest.current(second)).toBe(false);
  });
});
