/**
 * The work procedures: what each is for, and its text. A procedure says in which order to use the feature
 * components' tools for one kind of task, what to check between the steps and when to stop and ask; the tools carry
 * their own parameters and limits. The texts are the Markdown files in `../skills/`, one per procedure, written for
 * the agent (English). The design is `docs/archive/PLAN_2-4.md`.
 *
 * A procedure names tools exactly (`cs_gen_run`). The integration test `tests/integration/procedures.test.ts` checks
 * every such name against the tools a real agent gets, so a renamed or removed tool fails there.
 *
 * @module @cs/procedures/skills
 */
import { readFileSync } from "node:fs";

/** One work procedure, registered as a dsh skill. */
export interface Procedure {
  /** The skill's name: kebab-case, starting with `cs-`. The text is `../skills/<name>.md`. */
  name: string;
  /** One line that tells the agent when to load it; dsh shows it in the skill list. */
  description: string;
}

/** The longest description; dsh cuts a longer one in the skill list (at 500 characters). */
export const DESCRIPTION_CHARS = 200;

/** The procedures, in the order an agent would meet them in a project's work. */
export const PROCEDURES: readonly Procedure[] = [
  {
    name: "cs-drama-directing",
    description:
      "Load before making a drama scene or episode from an idea: story, check-ins, shot list, references, shots, dialogue, review and rework by role, timeline and export.",
  },
  {
    name: "cs-generate",
    description:
      "Load before making images, video or audio by running a workflow: choosing the workflow and target, setting fields, media inputs, running, reporting results by ID.",
  },
  {
    name: "cs-write-prompts",
    description:
      "Load before writing or revising prompts for a workflow: tag or sentence style by model family, negative prompt rules, keeping the user's exact wording.",
  },
  {
    name: "cs-edit-workflow",
    description:
      "Load when a workflow must change beyond its form fields (add or rewire nodes, swap loaders): read the graph, check a patch, save a variant.",
  },
  {
    name: "cs-characters",
    description:
      "Load when a request involves a named character: reading the profile, using its tags and reference images, adding references, proposing profile changes.",
  },
  {
    name: "cs-locations-styles",
    description:
      "Load when a request involves a location or a visual style: reading the profile, its tags and references, lineage, proposing changes, shared library imports.",
  },
  {
    name: "cs-shot-continuity",
    description:
      "Load before a shot marked continue_previous: reading the previous shot's ending, its last frame as input, the continuity state, checking the boundary after.",
  },
  {
    name: "cs-timeline-editing",
    description:
      "Load when shots, dialogue, music or subtitles go on a timeline, a timeline must change, or an episode is exported: edits, stale clips, proposals.",
  },
  {
    name: "cs-organise-assets",
    description:
      "Load when the user wants results listed, tagged, filed into folders, or rejects removed: what you can do and what only the user decides.",
  },
  {
    name: "cs-documents",
    description:
      "Load when plans, briefs, prompt sheets or review notes should be kept as project documents: creating, reading, editing passages, links.",
  },
  {
    name: "cs-remember",
    description:
      "Load after a mistake was fixed or the user corrected you in a lasting way: recording the lesson in a preset, versus a project document.",
  },
  {
    name: "cs-schedules",
    description:
      "Load when the user wants work done later or on a repeat: choosing the target, writing a standalone prompt, the rrule form, pausing, deletion.",
  },
  {
    name: "cs-check-media",
    description:
      "Load when you must know what an image, video or sound really shows: checking a result against the request, comparing takes, finding defects, reading speech.",
  },
  {
    name: "cs-render-blender",
    description:
      "Load when a shot needs a Blender render (controlled camera motion, layout, depth) as a preview or an input: one frame first, then the animation.",
  },
];

/**
 * @param procedure - a procedure.
 * @returns its text, read from the package's `skills` folder.
 */
export function procedureText(procedure: Procedure): string {
  return readFileSync(new URL(`../skills/${procedure.name}.md`, import.meta.url), "utf8");
}
