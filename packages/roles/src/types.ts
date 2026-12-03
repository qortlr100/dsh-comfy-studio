/**
 * The agent presets of ComfyStudio and the role each one plays in the drama production team. This file is the client
 * face `@cs/roles/types`: it imports no host module, so the shell's browser half reads it too. The preset ids must
 * equal the `config.id` of the preset rows in `packages/bundle/cordis.patch.yml`. The design is `docs/archive/PLAN_8-1.md`.
 *
 * @module @cs/roles/types
 */

/** The general single-agent preset: no role, every tool. New chats use it unless the user picks another. */
export const GENERAL_PRESET = "comfy-studio";

/** The preset of each role. */
export const ROLE_PRESETS = {
  director: "cs-director",
  writer: "cs-writer",
  planner: "cs-planner",
  producer: "cs-producer",
  reviewer: "cs-reviewer",
} as const;

/** A role of the team. */
export type RoleId = keyof typeof ROLE_PRESETS;

/** The roles, in the order the team works. */
export const ROLE_IDS: readonly RoleId[] = [
  "director",
  "writer",
  "planner",
  "producer",
  "reviewer",
];

/**
 * Every agent preset that is ours: what the shell takes as "one of ours" and the order of its new-chat menu
 * (the director team first, then the general preset, then the single roles).
 */
export const CS_AGENT_PRESETS: readonly string[] = [
  ROLE_PRESETS.director,
  GENERAL_PRESET,
  ROLE_PRESETS.writer,
  ROLE_PRESETS.planner,
  ROLE_PRESETS.producer,
  ROLE_PRESETS.reviewer,
];

/**
 * @param presetId - an agent preset id; null when the session's preset is not known.
 * @returns the role the preset plays, or null for the general preset and for presets that are not ours.
 */
export function roleOfPreset(presetId: string | null): RoleId | null {
  if (presetId === null) return null;
  return ROLE_IDS.find((role) => ROLE_PRESETS[role] === presetId) ?? null;
}

/**
 * @param presetId - an agent preset id.
 * @returns whether it is one of ours ({@link CS_AGENT_PRESETS}).
 */
export function isCsAgentPreset(presetId: string | null | undefined): boolean {
  return typeof presetId === "string" && CS_AGENT_PRESETS.includes(presetId);
}
