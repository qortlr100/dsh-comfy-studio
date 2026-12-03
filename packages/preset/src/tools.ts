/**
 * The agent tools of the preset plugin: `cs_preset_update` (change one preset) and `cs_preset_create` (a new preset).
 * A call normally writes a proposal that the user accepts or rejects in the app; only the auto-improve path of the
 * store applies an update at once. A refusal is a tool error whose message says why and what to do; nothing is
 * stored then. Reading a preset is the dsh `skill` tool's job; there is no delete tool.
 *
 * Calls the store through {@link PresetToolDeps}. Called by the plugin, which registers the tools on the dsh `tools`
 * service. The design is `docs/archive/PLAN_2-3f.md` "에이전트 도구".
 *
 * @module @cs/preset/tools
 */
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { defineTool, type ToolDefinition, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import { z } from "zod";
import type { CallOrigin, ProposeOutcome, PresetStore } from "./store.ts";
import {
  PRESET_CONTEXT_LIMITS,
  PRESET_KINDS,
  PRESET_LIMITS,
  PRESET_ROLES,
  PRESET_SKILL_PREFIX,
  PRESET_TOOLS,
} from "./types.ts";

/** What the tools call. */
export interface PresetToolDeps {
  store: Pick<PresetStore, "proposeUpdate" | "proposeCreate">;
  /** The turn a call belongs to, unique together with its session; null outside any turn. */
  turnOf(exec: Pick<ToolRunContext, "agent">): string | null;
}

/** The value both tools return; the model reads its `summary`. */
export const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: {
      type: "string",
      required: true,
      description: "proposed (waits for the user) or applied (changed at once under auto-improve).",
    },
    proposal: { type: "string", required: true },
    preset: {
      type: "string",
      required: true,
      description: "The preset ID; empty for a proposed new preset.",
    },
    rev: {
      type: "string",
      required: true,
      description: "The preset's rev after an applied change; else empty.",
    },
    auto_left: {
      type: "integer",
      required: true,
      description:
        "Automatic changes of this preset left in this turn after an applied change; else 0.",
    },
    summary: { type: "string", required: true },
  },
} as const;

/** The value of a tool call. */
export type PresetToolValue = {
  status: string;
  proposal: string;
  preset: string;
  rev: string;
  auto_left: number;
  summary: string;
};

/** The `edits` parameter. */
const EDITS = {
  type: "array",
  description:
    `Exact-match edits, applied in order, ${String(PRESET_LIMITS.edits)} at most. Each old_text must occur exactly ` +
    "once in the preset as it is now; an empty new_text deletes it.",
  items: {
    type: "object",
    additionalProperties: false,
    properties: {
      old_text: { type: "string", required: true },
      new_text: { type: "string", required: true },
    },
  },
} as const;

/** The context tag parameters, shared by both tools. */
const TAGS = {
  families: {
    type: "array",
    items: { type: "string" },
    description:
      `Model family IDs the preset is about (at most ${String(PRESET_CONTEXT_LIMITS.perField)}), as the ` +
      "workflow family guide names them. On an update this is the whole new list; an empty list removes the tag. " +
      "A call with any tag is always a proposal.",
  },
  roles: {
    type: "array",
    items: { type: "string", enum: [...PRESET_ROLES] },
    description:
      "Roles the preset is for. On an update this is the whole new list; an empty list removes the tag. " +
      "A call with any tag is always a proposal.",
  },
  kinds: {
    type: "array",
    items: { type: "string", enum: [...PRESET_KINDS] },
    description:
      "Kinds of work the preset is for. On an update this is the whole new list; an empty list removes the tag. " +
      "A call with any tag is always a proposal.",
  },
} as const;

/**
 * The tag arguments of a call, copied so that a field not given stays out.
 * @param args - the call's arguments.
 * @returns the given tag lists.
 */
function tagsOf(args: {
  families?: string[] | undefined;
  roles?: string[] | undefined;
  kinds?: string[] | undefined;
}): { families?: string[]; roles?: string[]; kinds?: string[] } {
  return {
    ...(args.families === undefined ? {} : { families: args.families }),
    ...(args.roles === undefined ? {} : { roles: args.roles }),
    ...(args.kinds === undefined ? {} : { kinds: args.kinds }),
  };
}

const NOTE = {
  type: "string",
  required: true,
  description: `One line on why, shown to the user (${String(PRESET_LIMITS.noteChars)} characters at most).`,
} as const;

/** The description of `cs_preset_update`. */
export const UPDATE_DESCRIPTION =
  "Change one of the user's saved presets (rules and notes). The call normally writes a proposal that the user " +
  "accepts or rejects in the app; nothing changes until then, and the decision reaches you in a later step, so do " +
  "not repeat the call. Read the preset with the skill tool first and copy each old_text exactly. Prefer short " +
  "edits over a whole new content. Record only what is confirmed and durable, never one-off circumstances. A call with edits only is applied at once when the " +
  "preset has auto-improve on. Optional families, roles and kinds tag what it is for; a call with any tag is " +
  "always a proposal.";

/** The description of `cs_preset_create`. */
export const CREATE_DESCRIPTION =
  "Propose a new saved preset: a rule or note the user wants applied in every project. The call writes a " +
  "proposal that the user accepts or rejects in the app; nothing exists until then, and the decision reaches you " +
  "in a later step, so do not repeat the call. Before creating one, check the skill list for a preset that covers " +
  "the topic and change that one with cs_preset_update instead. Record only what is confirmed and durable, never " +
  "one-off circumstances. The description says when the preset applies. " +
  "Optional families, roles and kinds tag what the preset is for.";

/**
 * The result of a call that the store answered.
 * @param outcome - what the store did.
 * @returns the value the model reads.
 */
export function resultOf(outcome: ProposeOutcome): PresetToolValue {
  const { proposal } = outcome;
  if (outcome.kind === "applied") {
    const { preset, left } = outcome;
    return {
      status: "applied",
      proposal: proposal.id,
      preset: preset.id,
      rev: preset.rev,
      auto_left: left,
      summary:
        `Applied without approval: auto-improve is on for "${preset.name}" (${PRESET_SKILL_PREFIX}${preset.id}), ` +
        `which is now rev ${preset.rev}. ${String(left)} automatic change${left === 1 ? "" : "s"} of this preset ` +
        "left in this turn.",
    };
  }
  const waits =
    `waits as proposal ${proposal.id} for the user to accept or reject in the app; nothing has changed yet. ` +
    "Do not propose it again; the decision reaches you in a later step.";
  const leads: Record<typeof outcome.reason, string> = {
    approval:
      proposal.action === "create" ? `The new preset "${proposal.preset_name}" ` : "The change ",
    auto_used_up: `The automatic changes of "${proposal.preset_name}" for this turn are used up, so this change `,
    no_turn:
      "This call belongs to no chat turn, so it cannot be applied automatically; the change ",
    delegated: "A delegated agent cannot change presets on its own, so this change ",
    inline_too_long:
      `The change would leave this always-loaded preset over ${String(PRESET_LIMITS.inlineAutoChars)} ` +
      "characters, more than an automatic change may, so it ",
  };
  const lead = leads[outcome.reason];
  return {
    status: "proposed",
    proposal: proposal.id,
    preset: proposal.preset ?? "",
    rev: "",
    auto_left: 0,
    summary: `${lead}${waits}`,
  };
}

/** The model-facing text of a result. */
function render(_args: unknown, value: PresetToolValue): ContentBlock[] {
  return [{ type: "text", text: value.summary }];
}

/** What {@link delegationDepth} reads of an agent; a depth that is there must be a non-negative integer. */
const DEPTH_SHAPE = z.object({
  session: z.object({
    header: z.object({ delegationDepth: z.number().int().nonnegative().optional() }),
  }),
  options: z.object({ subagentDepth: z.number().int().nonnegative().optional() }),
});

/**
 * An agent's delegation depth: 0 for a top-level agent, 1 and more for a delegated child (dsh `tool-subagent`).
 *
 * This is dsh 0.2.2-rc.5's own rule (`delegationDepthOf`, upstream `packages/subagent/subagent/src/depth.ts`, which
 * the schedule tool also uses to refuse children), written out here because `@deepseek-ai/dsh-subagent` is not a
 * dependency: the larger of the persisted session header's `delegationDepth` (typed in `@deepseek-ai/dsh-session`,
 * set for every child by `childSessionMeta`) and the runtime `AgentOptions.subagentDepth` (an augmentation of
 * `dsh-subagent`), absence counting as 0. Re-check both fields when the dsh version moves.
 * @param agent - the calling agent.
 * @returns the depth, or null when it cannot be read (missing session header or options, or a malformed value).
 */
export function delegationDepth(agent: unknown): number | null {
  const parsed = DEPTH_SHAPE.safeParse(agent);
  if (!parsed.success) return null;
  return Math.max(
    parsed.data.session.header.delegationDepth ?? 0,
    parsed.data.options.subagentDepth ?? 0,
  );
}

/**
 * The session and turn of a call, and whether a delegated agent makes it.
 * @param deps - the turn of a call.
 * @param exec - the call.
 * @returns the origin; session and turn null and not delegated for a call without an agent (it has no turn, so it is
 *   proposed anyway). An agent whose depth cannot be read counts as delegated.
 */
function originOf(deps: PresetToolDeps, exec: ToolRunContext): CallOrigin {
  const depth = exec.agent === undefined ? 0 : delegationDepth(exec.agent);
  return {
    session: exec.agent?.id ?? null,
    turn: deps.turnOf(exec),
    delegated: depth === null || depth > 0,
  };
}

/**
 * The preset tools.
 * @param deps - the store and the turn of a call.
 * @returns the definitions of {@link PRESET_TOOLS}.
 */
export function presetTools(deps: PresetToolDeps): ToolDefinition[] {
  const output = {
    schema: RESULT_SCHEMA,
    render,
    // What the chat card reads to find its proposal: IDs and the status only, nothing of the preset's text.
    presentationMeta: (_args: unknown, value: PresetToolValue) => ({
      proposal: value.proposal,
      status: value.status,
      preset: value.preset,
    }),
  };
  return [
    defineTool({
      name: PRESET_TOOLS.update,
      description: UPDATE_DESCRIPTION,
      parameters: {
        preset: {
          type: "string",
          required: true,
          description: `The preset: its ID, its skill name (${PRESET_SKILL_PREFIX}<id>), or its exact name.`,
        },
        edits: EDITS,
        content: {
          type: "string",
          description:
            "A whole new content (Markdown), only when edits cannot express the change; not with edits.",
        },
        name: { type: "string", description: "A new name." },
        description: {
          type: "string",
          description: "A new one-line description of when the preset applies.",
        },
        ...TAGS,
        note: NOTE,
      },
      output,
      execute: async (args, exec) => {
        const outcome = await deps.store.proposeUpdate(
          {
            preset: args.preset,
            note: args.note,
            ...(args.edits === undefined ? {} : { edits: args.edits }),
            ...(args.content === undefined ? {} : { content: args.content }),
            ...(args.name === undefined ? {} : { name: args.name }),
            ...(args.description === undefined ? {} : { description: args.description }),
            ...tagsOf(args),
          },
          originOf(deps, exec),
        );
        return resultOf(outcome);
      },
    }),
    defineTool({
      name: PRESET_TOOLS.create,
      description: CREATE_DESCRIPTION,
      parameters: {
        name: { type: "string", required: true, description: "A short unique name." },
        description: {
          type: "string",
          required: true,
          description: "One line on when the preset applies; the skill list shows it.",
        },
        content: { type: "string", required: true, description: "The preset's text, in Markdown." },
        inline: {
          type: "boolean",
          description:
            "Keep the whole text in every conversation's context; only for short notes. Default false.",
        },
        ...TAGS,
        note: NOTE,
      },
      output,
      execute: async (args, exec) => {
        const outcome = await deps.store.proposeCreate(
          {
            name: args.name,
            description: args.description,
            content: args.content,
            note: args.note,
            ...(args.inline === undefined ? {} : { inline: args.inline }),
            ...tagsOf(args),
          },
          originOf(deps, exec),
        );
        return resultOf(outcome);
      },
    }),
  ];
}
