import { brandString } from "@deepseek-ai/dsh-brand";
import { describe, expect, it } from "vitest";
import type { ProjectRecord, ProjectState, RecordId, SessionId } from "@cs/project/types";
import { standIn } from "@cs/project/testing/support";
import { initialSlice, styleReducer, styleReferenceKind } from "./reducer.ts";
import { STYLE_LIMITS, STYLE_OPERATIONS, type StyleSlice } from "./types.ts";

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
    component: "style",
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

function run(...records: ProjectRecord[]): StyleSlice {
  let slice = initialSlice();
  for (const entry of records) slice = styleReducer.reduce(slice, entry) ?? slice;
  return slice;
}

describe("styleReducer", () => {
  it("tracks creation, updates, references, set_roles preserving revisions, and delete revisions", () => {
    const made = {
      id: "ignored",
      name: "Neo-Noir 35mm",
      summary: "Rain-slicked cyan and amber night film look",
      visual_style: "35mm live action cinematography",
      color_palette: "Deep cyan shadows, amber highlights",
      camera_lens: "Anamorphic 40mm",
      texture_grain: "Fine silver halide grain",
      lighting_mood: "Hard side key, low fill",
      restrictions: "Never flat pastel lighting",
      prompt_tags: ["35mm film", "anamorphic bokeh"],
      negative_tags: ["plastic skin"],
      notes: "",
      portrait: "p1",
      references: [],
      created_at: "ignored",
      updated_at: "ignored",
    };
    const slice = run(
      record("s1", STYLE_OPERATIONS.create, 1, { style: made, new_roles: [] }),
      record("s2", STYLE_OPERATIONS.update, 2, {
        style: "s1",
        changed: { lighting_mood: "Wet specular neon reflections" },
      }),
      record("s3", STYLE_OPERATIONS.setRoles, 3, {
        roles: [{ key: "look", label: "전체 룩" }],
      }),
      record("s4", STYLE_OPERATIONS.addReferences, 4, {
        style: "s1",
        role: "look",
        note: "hero still",
        added: ["a1"],
        moved: [],
        kept: [],
        new_role: null,
      }),
      record("s5", STYLE_OPERATIONS.delete, 5, { style: "s1", name: "Neo-Noir 35mm" }),
    );

    expect(slice.items).toEqual({});
    expect(slice.roles).toEqual([{ key: "look", label: "전체 룩" }]);
    expect(styleReferenceKind.latest(slice, "s1")).toBeNull();
    expect(styleReferenceKind.createdBy(slice, "s1", 1)).toBe("s1");
    expect(styleReferenceKind.createdBy(slice, "s1", 2)).toBe("s2");
    expect(styleReferenceKind.createdBy(slice, "s1", 3)).toBe("s4");
  });

  it("summarizes live styles with style_roles and defaults safely", () => {
    const empty = initialSlice();
    expect(
      styleReducer.agentSummary?.(
        empty,
        { url: () => "" },
        standIn<ProjectState>({}),
        brandString<SessionId>("s"),
      ),
    ).toEqual({});

    const populated = run(
      record("s1", STYLE_OPERATIONS.create, 1, {
        style: {
          id: "ignored",
          name: "Neo-Noir 35mm",
          summary: "s".repeat(STYLE_LIMITS.summaryChars),
          visual_style: "",
          color_palette: "",
          camera_lens: "",
          texture_grain: "",
          lighting_mood: "",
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
    const summary = styleReducer.agentSummary?.(
      populated,
      { url: () => "" },
      standIn<ProjectState>({}),
      brandString<SessionId>("s"),
    );
    expect(summary).toMatchObject({
      styles: [{ id: "s1", name: "Neo-Noir 35mm" }],
      style_roles: ["look", "palette", "lighting", "texture"],
    });
    expect(summary).not.toHaveProperty("roles");
    const styles = summary?.["styles"];
    const first = Array.isArray(styles) ? styles[0] : undefined;
    const line =
      typeof first === "object" && first !== null && !Array.isArray(first)
        ? first["summary"]
        : undefined;
    expect(typeof line === "string" && Array.from(line).length).toBe(STYLE_LIMITS.summaryLineChars);
    expect(typeof line === "string" && line.endsWith("…")).toBe(true);
  });
});
