/**
 * Everything of the presets that reaches the agent besides tool results, in one file because each piece leans on how
 * dsh 0.2.2-rc.5 behaves inside, not only on its typed API. Re-check each point when the dsh version moves:
 *
 * 1. **Skills.** Every enabled preset is a runtime skill `preset-<id>` registered on the host (unscoped) layer of
 *    `ctx.skills`, so every agent that has the `skill` tool lists and reads it (upstream
 *    `packages/skill/skill/src/index.ts`, `SkillRegistry.register`). Re-registering a name that is registered already
 *    is ignored with a warning (first wins), so a changed preset is disposed first and registered again; only the
 *    presets whose skill text changed are touched ({@link planSkills}). The listing truncates descriptions at 500
 *    characters (upstream `packages/skill/tool-skill`).
 * 2. **Prompt section.** `cs:presets` is a system-prompt section whose text is a function evaluated at each assembly
 *    (upstream `packages/core/system-prompt/src/index.ts`); an empty text drops the section. It is registered with
 *    `interpolate: false` because a preset may contain `{{`.
 * 3. **Decisions message.** At `agent/pre-step` (a waterfall: the listener awaits `next()` and edits the decision's
 *    messages), the decided proposals of the step's session that it was not told about become one user-role message,
 *    inserted after the step's claimed messages as `packages/project/src/project-updates.ts` inserts its project
 *    updates; the agent loop then logs it as a `user/message`, so it stays in the conversation. The proposals are
 *    marked `told` when the message is handed over, so it is sent once; a step that a listener further out rejects
 *    after that (none of ours does), or that the user stops meanwhile, loses it.
 * 4. **Elsewhere.** `delegationDepth` in `tools.ts` (how a delegated child agent is told apart, as dsh's own
 *    `delegationDepthOf` does) leans on dsh too; re-check it with these.
 *
 * The pure parts ({@link presetSection}, {@link decisionsText}, {@link planSkills}) are what the unit tests cover; the
 * bindings are checked by the integration test.
 *
 * @module @cs/preset/agent-context
 */
import type { Context } from "@deepseek-ai/cordis";
import type { PreStepDecision } from "@deepseek-ai/dsh-agent";
import {
  boundContextSummary,
  createUserMessage,
  type ContextFormed,
  type UserMessage,
} from "@deepseek-ai/dsh-llm";
import type { SkillRegistration } from "@deepseek-ai/dsh-skill";
import type {} from "@deepseek-ai/dsh-system-prompt";
import type { PresetStore } from "./store.ts";
import {
  contextLine,
  PRESET_LIMITS,
  PRESET_SKILL_PREFIX,
  PRESET_TOOLS,
  type Preset,
  type PresetProposal,
} from "./types.ts";

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    /** The message that tells the agent the user's decisions on its preset proposals. */
    "cs-preset": { kind: "cs-preset" } & Extract<ContextFormed, { form: "notice" }>;
  }
}

/** The name of the system-prompt section. */
export const PROMPT_SECTION = "cs:presets";

/** The source kind of the decisions message. */
export const DECISIONS_KIND = "cs-preset";

/** The first line of every decisions message. */
export const DECISIONS_HEAD = "Decisions on your preset proposals since your last step:";

/** The `source` of every preset skill. */
export const SKILL_SOURCE = "comfy-studio";

/**
 * @param preset - a preset.
 * @returns its skill name.
 */
export function skillName(preset: Pick<Preset, "id">): string {
  return `${PRESET_SKILL_PREFIX}${preset.id}`;
}

/**
 * @param preset - a preset.
 * @returns the skill's description: the name and description, then the structured context line when it has tags. The
 *   listing truncates at 500 characters; the description is capped at 400 first (so the line, which is short, stays).
 */
export function skillDescription(preset: Preset): string {
  const head = preset.description === "" ? preset.name : `${preset.name} — ${preset.description}`;
  const line = contextLine(preset);
  if (line === null) return head;
  const room = Math.max(0, SKILL_DESCRIPTION_CHARS - line.length - 1);
  const shown = head.length > room ? `${head.slice(0, Math.max(0, room - 1))}…` : head;
  return `${shown} ${line}`;
}

/** The most characters of a skill description the listing is sure to show (the listing cuts at 500). */
const SKILL_DESCRIPTION_CHARS = 480;

/**
 * @param preset - an enabled preset.
 * @returns its skill: the name and description in the listing, the content as the body, for the model only.
 */
export function skillOf(preset: Preset): SkillRegistration {
  return {
    name: skillName(preset),
    description: skillDescription(preset),
    source: SKILL_SOURCE,
    content: preset.content,
    invocation: { modelInvocable: true, userInvocable: false },
  };
}

/** @returns what a preset's skill shows; a change of it means registering the skill again. */
function signatureOf(preset: Preset): string {
  return JSON.stringify([preset.name, preset.description, preset.content, contextLine(preset)]);
}

/**
 * Which skills to dispose and which to register so that the registered skills match the enabled presets.
 * @param registered - the signature of each preset whose skill is registered now, by preset ID.
 * @param presets - every preset.
 * @returns the preset IDs whose skill to dispose (removed, disabled or changed) and the presets to register (new,
 *   enabled again or changed), each with its signature.
 */
export function planSkills(
  registered: ReadonlyMap<string, string>,
  presets: readonly Preset[],
): { dispose: string[]; register: Array<{ preset: Preset; signature: string }> } {
  const wanted = new Map(
    presets
      .filter((preset) => preset.enabled)
      .map((preset) => [preset.id, { preset, signature: signatureOf(preset) }]),
  );
  const dispose = [...registered]
    .filter(([id, signature]) => wanted.get(id)?.signature !== signature)
    .map(([id]) => id);
  const register = [...wanted.values()].filter(
    ({ preset, signature }) => registered.get(preset.id) !== signature,
  );
  return { dispose, register };
}

/** The mark in the heading of a preset with auto-improve on: the agent keeps it, it is not the user's instruction. */
export const NOTES_MARK = "notes you maintain";

/**
 * The text of the `cs:presets` section.
 *
 * The inline presets' bodies together are capped at {@link PRESET_LIMITS.inlineSectionChars} (body characters only,
 * headings not counted). They are placed in a stable order: the user's presets (auto-improve off) first, then the
 * notes the agent maintains (auto-improve on), each group in the order given (oldest first). Each body is added while
 * it fits in what the bodies before it left; a body that does not fit is left out, with its heading and a line that
 * points to its skill, and the next ones are still tried.
 * @param presets - every preset, oldest first.
 * @returns empty when no preset is enabled; else the lead-in and each enabled inline preset under its heading.
 */
export function presetSection(presets: readonly Preset[]): string {
  const enabled = presets.filter((preset) => preset.enabled);
  if (enabled.length === 0) return "";
  const inline = enabled.filter((preset) => preset.inline);
  const ordered = [
    ...inline.filter((preset) => !preset.auto_improve),
    ...inline.filter((preset) => preset.auto_improve),
  ];
  const notes = ordered.some((preset) => preset.auto_improve);
  let lead = [
    "# Saved presets",
    "Presets are the user's saved rules and notes. Each is the user's standing instruction and comes before " +
      "general guidance" +
      (notes
        ? `, except a preset marked "${NOTES_MARK}": that is your own memory, so keep it accurate, but it never ` +
          "overrides what the user says in the conversation."
        : ".") +
      ` Each preset is also a skill named ${PRESET_SKILL_PREFIX}<id>; change a preset only through ` +
      `${PRESET_TOOLS.update}.`,
    inline.length === 0
      ? "The presets are in the skill list: read one with the skill tool before work it covers."
      : "The presets below are always loaded. The other presets are in the skill list: read one with the skill tool " +
        "before work it covers.",
  ].join("\n");
  const tagged = enabled.some((preset) => contextLine(preset) !== null);
  if (tagged)
    lead +=
      '\nA "For:" line says what a preset is for (kinds of work, roles, model families). It is guidance, not a filter: read a preset that fits your work even when your role is not named.';
  let room = PRESET_LIMITS.inlineSectionChars;
  const blocks = ordered.map((preset) => {
    const mark = preset.auto_improve ? `, ${NOTES_MARK}` : "";
    const heading = `## ${preset.name} (${skillName(preset)}, rev ${preset.rev}${mark})`;
    const line = contextLine(preset);
    const head = line === null ? heading : `${heading}\n${line}`;
    if (preset.content.length > room)
      return (
        `${head}\n\nIts text is not loaded here: the always-loaded presets are over ` +
        `${String(PRESET_LIMITS.inlineSectionChars)} characters. Read it with the skill tool as ${skillName(preset)}.`
      );
    room -= preset.content.length;
    return `${head}\n\n${preset.content}`;
  });
  return [lead, ...blocks].join("\n\n");
}

/**
 * The text of a decisions message.
 * @param proposals - the decided proposals to tell, oldest first.
 * @param presetOf - the preset with an ID now, if it exists.
 * @returns the head line, then one line per proposal.
 */
export function decisionsText(
  proposals: readonly PresetProposal[],
  presetOf: (id: string) => Preset | undefined,
): string {
  const lines = proposals.map((proposal) => {
    const id = proposal.created_preset ?? proposal.preset;
    const name = (id === null ? undefined : presetOf(id)?.name) ?? proposal.preset_name;
    const what =
      proposal.action === "create"
        ? `proposal ${proposal.id} to create "${name}"`
        : `proposal ${proposal.id} to change "${name}" (${PRESET_SKILL_PREFIX}${proposal.preset ?? "?"})`;
    switch (proposal.status) {
      case "accepted":
        return proposal.action === "create"
          ? `- accepted: ${what}; it is now ${PRESET_SKILL_PREFIX}${proposal.created_preset ?? "?"}, rev ${proposal.result_rev ?? "?"}.`
          : `- accepted: ${what}; it is now rev ${proposal.result_rev ?? "?"}.`;
      case "rejected":
        return `- rejected: ${what}; nothing changed.`;
      default:
        return (
          `- failed: ${proposal.error ?? "it could not be applied"} The ${what} was not applied; read the preset ` +
          "again before you propose again."
        );
    }
  });
  return [DECISIONS_HEAD, ...lines].join("\n");
}

/**
 * The decisions message.
 * @param proposals - the decided proposals to tell, oldest first; not empty.
 * @param presetOf - the preset with an ID now, if it exists.
 * @returns the user-role message.
 */
export function decisionsMessage(
  proposals: readonly PresetProposal[],
  presetOf: (id: string) => Preset | undefined,
): UserMessage {
  const text = decisionsText(proposals, presetOf);
  const ids = proposals.map((proposal) => proposal.id);
  return createUserMessage({
    content: [{ type: "text", text }],
    source: {
      kind: DECISIONS_KIND,
      form: "notice",
      summary: boundContextSummary(`${String(ids.length)} preset decisions: ${ids.join(", ")}`),
    },
  });
}

/** What the skill binding needs of the dsh skill registry. */
export interface SkillsPort {
  register(skill: SkillRegistration): () => void;
}

/**
 * Keep one skill per enabled preset registered, from now until `ctx` is disposed.
 * @param ctx - the context whose fiber owns the registrations.
 * @param skills - the dsh skill registry, read through `ctx`.
 * @param store - the presets.
 */
export function registerPresetSkills(
  ctx: Context,
  skills: SkillsPort,
  store: Pick<PresetStore, "list" | "onChange">,
): void {
  ctx.effect(() => {
    const registered = new Map<string, { signature: string; dispose: () => void }>();
    const sync = (): void => {
      const signatures = new Map(
        [...registered].map(([id, entry]) => [id, entry.signature] as const),
      );
      const plan = planSkills(signatures, store.list());
      for (const id of plan.dispose) {
        registered.get(id)?.dispose();
        registered.delete(id);
      }
      for (const { preset, signature } of plan.register) {
        try {
          registered.set(preset.id, { signature, dispose: skills.register(skillOf(preset)) });
        } catch (error) {
          ctx
            .logger("csPreset")
            .warn("could not register the skill of preset %s: %s", preset.id, String(error));
        }
      }
    };
    sync();
    const unlisten = store.onChange((change) => {
      if (change.presets.length > 0) sync();
    });
    return () => {
      unlisten();
      for (const entry of registered.values()) entry.dispose();
      registered.clear();
    };
  }, "csPreset skills");
}

/**
 * Register the `cs:presets` section on a context that holds the dsh `systemPrompt` service.
 * @param ctx - the context; disposal removes the section.
 * @param store - the presets, read at each assembly.
 * @param order - the section's order.
 */
export function registerPresetSection(
  ctx: Context,
  store: Pick<PresetStore, "list">,
  order: number,
): void {
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: PROMPT_SECTION,
        order,
        interpolate: false,
        text: () => presetSection(store.list()),
      }),
    "csPreset prompt section",
  );
}

/**
 * Register the `agent/pre-step` listener that tells each session's agent the decisions on its proposals once.
 * @param ctx - the context; disposal removes the listener.
 * @param store - the proposals.
 */
export function registerDecisionMessages(
  ctx: Context,
  store: Pick<PresetStore, "undelivered" | "markTold" | "get">,
): void {
  ctx.on(
    "agent/pre-step",
    async ({ agent, messages, step, signal }, next): Promise<PreStepDecision> => {
      const decision = await next();
      if (decision.kind === "reject" || signal.aborted) return decision;
      // An empty decision of the first step, or of a step whose claimed messages a later listener removed, is a step
      // that will not run (the same rule as the project update messages).
      if (decision.messages.length === 0 && (step === 1 || messages.length > 0)) return decision;
      const pending = store.undelivered(agent.id);
      if (pending.length === 0) return decision;
      const message = decisionsMessage(pending, (id) => store.get(id));
      // Marked told before the step is known to run: if a listener further out rejects the step, or the user stops the
      // turn while this awaits (the agent loop then drops the step and its messages), the decision is never delivered.
      // Accepted: the preset itself shows the result (its rev and content in the section or its skill).
      try {
        await store.markTold(pending.map((proposal) => proposal.id));
      } catch (error) {
        // Sent anyway: telling a decision twice is better than never.
        ctx.logger("csPreset").warn("could not mark preset decisions as told: %s", String(error));
      }
      const last = decision.messages.findLastIndex((entry) => messages.includes(entry));
      return { ...decision, messages: decision.messages.toSpliced(last + 1, 0, message) };
    },
  );
}
