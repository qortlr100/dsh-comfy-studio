import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { skillOf, SKILL_SOURCE } from "./index.ts";
import { DESCRIPTION_CHARS, PROCEDURES, procedureText } from "./skills.ts";

/** The components whose tools a procedure may name. */
const TOOL_NAME =
  /^cs_(?:proj|asset|audioedit|workflow|gen|char|loc|style|doc|preset|sched|media|blender|library|speech|image|timeline|review)_[a-z]+(?:_[a-z]+)*$/;

/**
 * Tools of dsh and of the old app that our agent does not have; a procedure must not send it to them. (`web_search` is
 * dsh's tool that our agent has when a search backend is configured: a procedure may name it as a tool that may be
 * there.)
 */
const ABSENT_TOOLS = [
  "bash",
  "read",
  "write",
  "edit",
  "read_image",
  "view_image",
  "view_media",
  "inspect_media",
  "schedule_create",
  "schedule_edit",
  "schedule_list",
];

/** @returns the words of a text set in backticks. */
function inBackticks(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? "");
}

describe("the procedures", () => {
  it("are the Markdown files of the skills folder, one each", () => {
    const files = readdirSync(new URL("../skills/", import.meta.url)).toSorted();
    expect(files).toEqual(PROCEDURES.map((procedure) => `${procedure.name}.md`).toSorted());
    expect(new Set(PROCEDURES.map((procedure) => procedure.name)).size).toBe(PROCEDURES.length);
  });

  it.each(PROCEDURES)(
    "$name has a skill name, a one-line description and a short text",
    (procedure) => {
      expect(procedure.name).toMatch(/^cs-[a-z]+(?:-[a-z]+)*$/);
      expect(procedure.description).not.toMatch(/[\r\n]/);
      expect(procedure.description.length).toBeLessThanOrEqual(DESCRIPTION_CHARS);
      expect(procedure.description).toMatch(/^Load /);
      const text = procedureText(procedure);
      expect(text).toMatch(/^# \S/);
      expect(text).toContain("Stop and ask when");
      expect(text).toContain("Do not");
      // Short enough to load whole: the skill tool does not cut a text.
      expect(text.split(/\s+/).length).toBeLessThanOrEqual(420);
      // No characters outside plain text (an emoji, a stray control character).
      expect(text).toMatch(/^[\t\n\x20-\x7e]*$/);
    },
  );

  it.each(PROCEDURES)(
    "$name names only tools of our components and procedures that exist",
    (procedure) => {
      const names = inBackticks(procedureText(procedure));
      for (const name of names.filter((word) => word.startsWith("cs_"))) {
        expect(name).toMatch(TOOL_NAME);
      }
      const known = new Set(PROCEDURES.map((other) => other.name));
      for (const name of names.filter((word) => word.startsWith("cs-"))) {
        expect(known).toContain(name);
      }
      for (const absent of ABSENT_TOOLS) {
        expect(names).not.toContain(absent);
      }
    },
  );

  it("become dsh skills the model loads and the user can call", () => {
    const [first] = PROCEDURES;
    if (first === undefined) throw new Error("There is no procedure.");
    expect(skillOf(first)).toEqual({
      name: first.name,
      description: first.description,
      source: SKILL_SOURCE,
      content: procedureText(first),
      invocation: { modelInvocable: true, userInvocable: true },
    });
  });
});
