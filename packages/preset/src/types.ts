/**
 * Types of the preset plugin: a preset (a saved rule or note for the agent), its versions, the proposals an agent
 * makes to change presets, and what the routes answer.
 *
 * This file is the client face `@cs/preset/types`: it imports no host module, so a browser half can read it. The
 * design is `docs/archive/PLAN_2-3f.md`.
 *
 * @module @cs/preset/types
 */

/**
 * The name of the dsh storage domain that holds the presets, their versions and the proposals. dsh takes lower-case
 * letters, digits and `_` in a domain name (no `-`).
 */
export const PRESET_DOMAIN = "cs_presets";

/** The prefix of the dsh skill name a preset is registered under: `preset-<id>`. */
export const PRESET_SKILL_PREFIX = "preset-";

/** The names of the agent tools. */
export const PRESET_TOOLS = {
  update: "cs_preset_update",
  create: "cs_preset_create",
} as const;

/** The routes the views call. */
export const PRESET_ROUTES = {
  /** GET: every preset, without content. */
  list: "/api/cs/presets",
  /** GET `?id=`: one preset with its content. POST: create. */
  one: "/api/cs/preset",
  /** POST `{id, ...fields}`: change a preset as the user. */
  update: "/api/cs/preset/update",
  /** POST `{id}`: delete a preset with its versions; its pending proposals end `failed`. */
  delete: "/api/cs/preset/delete",
  /** GET `?id=`: the versions without content; `&seq=` one version with its content. */
  versions: "/api/cs/preset/versions",
  /** POST `{id, seq}`: keep the current text as a version and bring that version back. */
  restore: "/api/cs/preset/restore",
  /** GET `?status=`: the proposals, newest first. */
  proposals: "/api/cs/preset/proposals",
  /** POST `{id, decision}`: accept or reject a proposal. */
  decide: "/api/cs/preset/proposal/decide",
  /** POST: add the built-in presets that are missing; answers {@link PresetTemplatesAnswer}. */
  templates: "/api/cs/preset/templates",
} as const;

/** The limits enforced before anything is stored. */
export const PRESET_LIMITS = {
  nameChars: 100,
  descriptionChars: 500,
  contentChars: 200_000,
  /** The most characters of an inline preset an automatic change may leave. */
  inlineAutoChars: 8000,
  /** The versions kept for one preset. */
  versions: 20,
  /** The most edits of one proposal. */
  edits: 50,
  noteChars: 300,
  /** Automatic changes of one preset within one turn. */
  autoPerTurn: 3,
  /** The most presets. */
  presets: 500,
  /** Decided proposals kept; older ones are dropped. */
  decidedProposals: 200,
  /** Pending proposals at most; an agent's call that would store one more is refused. */
  pendingProposals: 50,
  /** The most characters of inline preset bodies the system-prompt section holds together. */
  inlineSectionChars: 40_000,
} as const;

/** The roles a preset may be tagged with: who does the work the preset helps with. The same ids as `ROLE_IDS` of `@cs/roles/types` (a unit test holds them equal). */
export const PRESET_ROLES = ["director", "writer", "planner", "producer", "reviewer"] as const;

/** One role tag. */
export type PresetRole = (typeof PRESET_ROLES)[number];

/** The kinds of work a preset may be tagged with. */
export const PRESET_KINDS = ["character", "location", "style", "shot", "audio"] as const;

/** One kind tag. */
export type PresetKind = (typeof PRESET_KINDS)[number];

/** The limits of the context tags. */
export const PRESET_CONTEXT_LIMITS = { perField: 12 } as const;

/**
 * The context tags of a preset: guidance for the agent, never a filter (every agent sees every enabled preset).
 * A field that is empty is absent.
 */
export interface PresetContext {
  /** Model family IDs (`@cs/comfy/model-families`). */
  families?: string[];
  roles?: PresetRole[];
  kinds?: PresetKind[];
}

/** One preset. */
export interface Preset {
  /** Ten characters, lower-case letters and digits. */
  id: string;
  /** Unique, compared trimmed and without case. */
  name: string;
  /** One line on when to use it; may be empty. */
  description: string;
  /** Markdown; never empty. */
  content: string;
  /** Off: no agent sees it. */
  enabled: boolean;
  /** The whole content is always in the agent's context. */
  inline: boolean;
  /** An agent's partial edits apply without the user's accept. */
  auto_improve: boolean;
  /** Model family IDs the preset is about; absent for none (and on records from before the tags). */
  families?: string[];
  /** Roles the preset is for; absent for none. */
  roles?: PresetRole[];
  /** Kinds of work the preset is for; absent for none. */
  kinds?: PresetKind[];
  /** The first eight hex characters of the SHA-256 of the content. */
  rev: string;
  created_at: string;
  updated_at: string;
  /**
   * Internal bookkeeping; a view ignores it. The IDs of accepted proposals whose change is in this record while their
   * own record may not say so yet: the receipt is written in the same record as the change, so a crash cannot tear
   * them apart, and accepting such a proposal again only finishes it. Never set from a route body or a tool argument;
   * the next write of the record drops the IDs of proposals that no longer wait. `rev` does not depend on it.
   */
  applied?: string[];
}

/** A preset without its content (and without its bookkeeping), for lists. */
export type PresetInfo = Omit<Preset, "content" | "applied"> & {
  /** The length of the content in characters. */
  chars: number;
};

/** Who made a change that left a version behind. */
export type PresetVersionSource = "user" | "agent" | "auto" | "restore";

/** The name and content a preset had before a change. */
export interface PresetVersion {
  preset: string;
  /** Counts up from 1 for each preset. */
  seq: number;
  name: string;
  content: string;
  /** Who made the change that replaced this text. */
  source: PresetVersionSource;
  /** The proposal whose accept made that change (source `agent`); absent otherwise. */
  proposal?: string;
  created_at: string;
}

/** A version without its content, for lists. */
export type PresetVersionInfo = Omit<PresetVersion, "content"> & { chars: number };

/** One exact-match edit of a preset's content. */
export interface PresetEdit {
  old_text: string;
  new_text: string;
}

/**
 * `pending` waits for the user; `accepted` was applied by the user's accept; `rejected`; `failed` could not be
 * applied when the user accepted (the reason is in `error`); `auto` was applied at once under auto-improve.
 */
export type PresetProposalStatus = "pending" | "accepted" | "rejected" | "failed" | "auto";

/** An agent's proposal to create or change a preset. */
export interface PresetProposal {
  id: string;
  action: "create" | "update";
  /** The preset an update changes; null for a create. */
  preset: string | null;
  /** The preset's name when the proposal was made (an update), or the proposed name (a create). */
  preset_name: string;
  /** The chat session and turn the proposal came from; null when the call had none. */
  session: string | null;
  turn: string | null;
  /** One line on why. */
  note: string;
  /** Partial edits of the content; not together with `content`. */
  edits?: PresetEdit[];
  /** A whole new content. */
  content?: string;
  /** A new name. */
  name?: string;
  /** A new description; empty clears it. */
  description?: string;
  /** For a create: whether the preset is inline. */
  inline?: boolean;
  /**
   * Context tag changes. For a create: the tags the preset gets. For an update: the whole new list of that field;
   * an empty list removes the field. Tags are not versioned: a change of them leaves no version.
   */
  families?: string[];
  roles?: PresetRole[];
  kinds?: PresetKind[];
  /** The preset's rev when the proposal was made; null for a create. */
  base_rev: string | null;
  status: PresetProposalStatus;
  /** Why a `failed` proposal could not be applied. */
  error?: string;
  /** The preset's rev after the change. */
  result_rev?: string;
  /** The preset an accepted create made. */
  created_preset?: string;
  /** The version (`seq`) that holds the text this change replaced. */
  previous_version?: number;
  created_at: string;
  decided_at?: string;
  /** Whether the decision has been told to the agent of its session. */
  told: boolean;
}

/** The body of a create request (`POST /api/cs/preset`). */
export interface PresetCreateBody {
  name: string;
  description?: string;
  content: string;
  enabled?: boolean;
  inline?: boolean;
  auto_improve?: boolean;
  families?: string[];
  roles?: string[];
  kinds?: string[];
}

/** The body of an update request (`POST /api/cs/preset/update`): the fields to change. */
export interface PresetUpdateBody {
  id: string;
  name?: string;
  description?: string;
  content?: string;
  enabled?: boolean;
  inline?: boolean;
  auto_improve?: boolean;
  /** The whole new list of the field; an empty list removes it. */
  families?: string[];
  roles?: string[];
  kinds?: string[];
}

/** One model family a preset may be tagged with. */
export interface PresetFamilyChoice {
  id: string;
  name: string;
}

/** The answer of `GET /api/cs/presets`: the presets and the families the editor offers. */
export interface PresetListAnswer {
  presets: PresetInfo[];
  family_choices: PresetFamilyChoice[];
}

/** The answer of `POST /api/cs/preset/templates`. */
export interface PresetTemplatesAnswer {
  /** The presets this call created. */
  presets: PresetInfo[];
  /** The names created. */
  created: string[];
  /** The names skipped because a preset of that name exists. */
  skipped: string[];
}

/**
 * The structured line that tells the agent what a preset is for, in the skill description and the prompt section.
 * @param preset - a preset's tags.
 * @returns for example `For: kinds character; roles producer; families sdxl, flux.`; null when it has no tag.
 */
export function contextLine(preset: PresetContext): string | null {
  const parts: string[] = [];
  if (preset.kinds !== undefined && preset.kinds.length > 0)
    parts.push(`kinds ${preset.kinds.join(", ")}`);
  if (preset.roles !== undefined && preset.roles.length > 0)
    parts.push(`roles ${preset.roles.join(", ")}`);
  if (preset.families !== undefined && preset.families.length > 0)
    parts.push(`families ${preset.families.join(", ")}`);
  return parts.length === 0 ? null : `For: ${parts.join("; ")}.`;
}

/** The answer of a decide request: the proposal after the decision and, when it applied, the preset. */
export interface PresetDecideAnswer {
  proposal: PresetProposal;
  preset: PresetInfo | null;
}

/** The body of an error answer. */
export interface PresetErrorBody {
  code: PresetErrorCode;
  message: string;
}

/** Why a request or a tool call was refused. */
export type PresetErrorCode =
  | "invalid_params"
  | "unknown_preset"
  | "unknown_version"
  | "unknown_proposal"
  | "name_taken"
  | "busy"
  | "agent_not_allowed";
