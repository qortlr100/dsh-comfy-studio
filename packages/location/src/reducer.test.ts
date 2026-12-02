import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { initialSlice, locationReferenceKind, locReducer } from "./reducer.ts";
import { LOC_LIMITS, LOC_OPERATIONS, type LocSlice } from "./types.ts";

const rid = (text: string): RecordId => brandString<RecordId>(text);

function at(seconds: number): string {
  return new Date(Date.parse("2026-02-01T00:00:00.000Z") + seconds * 1000).toISOString();
}

function record(
  id: string,
  operation: string,
  time: number,
  report: Record<string, unknown>,
  status: ProjectRecord["status"] = "done",
): ProjectRecord {
  return {
    id: rid(id),
    parents: [],
    kind: "operation",
    component: "loc",
    operation,
    operation_version: "1",
    actor: "user",
    surface: "view",
    turn: null,
    session: null,
    tool_call: null,
    intent: "test",
    params: {},
    inputs: [],
    outputs: [],
    based_on: null,
    supersedes: [],
    deterministic: false,
    status,
    created_at: at(time),
    report,
  };
}

function run(...records: ProjectRecord[]): LocSlice {
  let slice = initialSlice();
  for (const entry of records) slice = locReducer.reduce(slice, entry) ?? slice;
  return slice;
}

describe("locReducer", () => {
  it("tracks creation, updates, references, set_roles preserving revisions, and delete revisions", () => {
    const made = {
      id: "ignored",
      name: "Neon Diner",
      summary: "Late night diner",
      space: "Corner booth",
      era_time: "Midnight rain",
      lighting: "Pink neon",
      props: "Vinyl booth, coffee mug",
      atmosphere: "Quiet hum",
      restrictions: "Never sunny",
      prompt_tags: ["neon diner"],
      negative_tags: ["daylight"],
      notes: "",
      portrait: "p1",
      references: [],
      created_at: "ignored",
      updated_at: "ignored",
    };
    const slice = run(
      record("l1", LOC_OPERATIONS.create, 1, { location: made, new_roles: [] }),
      record("l2", LOC_OPERATIONS.update, 2, {
        location: "l1",
        changed: { lighting: "Blue neon" },
      }),
      record("l3", LOC_OPERATIONS.setRoles, 3, {
        roles: [{ key: "wide", label: "와이드" }],
      }),
      record("l4", LOC_OPERATIONS.addReferences, 4, {
        location: "l1",
        role: "wide",
        note: "exterior",
        added: ["a1"],
        moved: [],
        kept: [],
        new_role: null,
      }),
      record("l5", LOC_OPERATIONS.delete, 5, { location: "l1", name: "Neon Diner" }),
    );

    expect(slice.items).toEqual({});
    expect(slice.roles).toEqual([{ key: "wide", label: "와이드" }]);
    expect(locationReferenceKind.latest(slice, "l1")).toBeNull();
    expect(locationReferenceKind.createdBy(slice, "l1", 1)).toBe("l1");
    expect(locationReferenceKind.createdBy(slice, "l1", 2)).toBe("l2");
    expect(locationReferenceKind.createdBy(slice, "l1", 3)).toBe("l4");
  });

  it("summarizes live locations with location_roles and defaults safely", () => {
    const empty = initialSlice();
    expect(
      locReducer.agentSummary?.(
        empty,
        { url: () => "" },
        standIn<ProjectState>({}),
        brandString<SessionId>("s"),
      ),
    ).toEqual({});

    const populated = run(
      record("l1", LOC_OPERATIONS.create, 1, {
        location: {
          id: "ignored",
          name: "Neon Diner",
          summary: "d".repeat(LOC_LIMITS.summaryChars),
          space: "",
          era_time: "",
          lighting: "",
          props: "",
          atmosphere: "",
          restrictions: "",
          prompt_tags: [],
          negative_tags: [],
          notes: "",
          portrait: null,
          references: [],
          created_at: "ignored",
          updated_at: "ignored",
        },
        new_roles: [],
      }),
    );
    const summary = locReducer.agentSummary?.(
      populated,
      { url: () => "" },
      standIn<ProjectState>({}),
      brandString<SessionId>("s"),
    );
    expect(summary).toMatchObject({
      locations: [{ id: "l1", name: "Neon Diner" }],
      location_roles: ["wide", "interior", "detail", "time-variant"],
    });
    expect(summary).not.toHaveProperty("roles");
    const locations = summary?.["locations"];
    const first = Array.isArray(locations) ? locations[0] : undefined;
    const line =
      typeof first === "object" && first !== null && !Array.isArray(first)
        ? first["summary"]
        : undefined;
    expect(typeof line === "string" && Array.from(line).length).toBe(LOC_LIMITS.summaryLineChars);
    expect(typeof line === "string" && line.endsWith("…")).toBe(true);
  });
});
