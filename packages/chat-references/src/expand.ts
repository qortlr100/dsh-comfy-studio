/**
 * Expansion of the user's mentions. A user points at a thing of the project in a chat message with the citation
 * `@[<label>](cs:<kind>/<id>)` (`@cs/project/grammar`); this module finds the citations in the user's text and says,
 * for each, what it is: the owner of the kind describes it (`csProject.describeMention`), and a `record` is described
 * here from the project state. The agent reads the result as one message and reads more with the tool of the kind.
 *
 * Mention URIs: `cs:<kind>/<id>` for `record` and for each kind that a component registered
 * (`csProject.listMentionKinds`). A kind or an ID that names nothing is one line, never a failure.
 *
 * Modelled on DreamVerse Harness `packages/dv/chat-references` (commit ec0ac62760, MIT).
 *
 * @module @cs/chat-references/expand
 */
import { citationTarget, parsePromptCitations } from "@cs/project/grammar";
import type { ProjectId, ProjectState } from "@cs/project/types";

/** The limits of one expansion. */
export const MENTION_LIMITS = {
  /** The most mentions of one message that are described; the rest is counted in the last line. */
  mentions: 20,
  /** The most characters of one description. */
  describeChars: 2000,
  /** The most characters of the whole block. */
  blockChars: 12_000,
  /** The most characters of a label in the block. */
  labelChars: 80,
  /** The most characters of a citation URI in the block. */
  uriChars: 200,
} as const;

/** The first line of a block whose mentions have a project. */
export const BLOCK_HEAD = "The message above points at these things of the project:";

/** The first line of a block of a conversation without a project. */
export const NO_PROJECT_HEAD =
  "The message above points at things with mentions, but this conversation has no project yet, so the mentions " +
  "name nothing. Ask the user what they meant, or make a project with cs_proj_create when they want to work on one.";

/** The mark at the end of a description that was cut. */
const CUT_MARK = "… [description cut]";

/** The room kept for the last line of a block that dropped mentions. */
const TAIL_RESERVE = 160;

/** One citation of a text. */
export interface Mention {
  /** The label as the user's editor wrote it. */
  label: string;
  /** The `cs:` URI. */
  uri: string;
  /** The kind the URI names; null for a URI that names nothing parseable. */
  kind: string | null;
  /** The decoded ID the URI names; null with a null kind. */
  id: string | null;
}

/** What expansion reads from the project layer; the service gives the real one, the tests a stand-in. */
export interface ExpansionSources {
  /** The current state of a project. */
  getState(project: ProjectId): ProjectState;
  /** The owner's description of a thing: null for an unregistered kind or an ID the kind does not have. Never rejects. */
  describe(state: ProjectState, kind: string, id: string): Promise<string | null>;
}

/**
 * @param text - a text.
 * @returns each citation of it once (the first of each URI), in order, with no limit.
 */
function uniqueMentions(text: string): Mention[] {
  const seen = new Set<string>();
  const found: Mention[] = [];
  for (const citation of parsePromptCitations(text)) {
    if (seen.has(citation.uri)) continue;
    seen.add(citation.uri);
    const target = citationTarget(citation.uri);
    found.push({
      label: citation.label,
      uri: citation.uri,
      kind: target?.kind ?? null,
      id: target?.id ?? null,
    });
  }
  return found;
}

/**
 * @param text - a text.
 * @returns its citations, each URI once, in order, at most {@link MENTION_LIMITS.mentions}.
 */
export function mentionsOf(text: string): Mention[] {
  return uniqueMentions(text).slice(0, MENTION_LIMITS.mentions);
}

/**
 * Cut a text at a number of UTF-16 code units, not between the halves of a surrogate pair.
 * @param text - the text.
 * @param max - the most code units to keep.
 * @returns the text, or its start.
 */
function head(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * @param text - a text.
 * @returns it with every run of white space and control characters as one space, trimmed. (`\s` covers the line and
 *   paragraph separators; `\p{Cc}` the control characters.)
 */
function flat(text: string): string {
  return text.replaceAll(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}

/**
 * A label made safe for one line of the block. A label is anything but `]`, so it may hold line breaks, `[`, and text
 * that looks like a line of the block: every run of white space and control characters becomes one space, and the
 * label is cut at {@link MENTION_LIMITS.labelChars}. The URI that follows it is the thing that counts.
 * @param label - the label of a mention.
 * @param fallback - what an empty label shows.
 * @returns one line.
 */
function labelLine(label: string, fallback: string): string {
  const one = flat(label) === "" ? flat(fallback) : flat(label);
  return one.length > MENTION_LIMITS.labelChars
    ? `${head(one, MENTION_LIMITS.labelChars - 1)}…`
    : one;
}

/**
 * @param text - an owner's description.
 * @returns it cut at {@link MENTION_LIMITS.describeChars} with a visible mark, as indented lines.
 */
/**
 * @param uri - a citation's URI as the user's text holds it.
 * @returns the URI on one line, cut at the limit: it is printed, never parsed again.
 */
function uriLine(uri: string): string {
  const one = flat(uri);
  return one.length > MENTION_LIMITS.uriChars ? `${head(one, MENTION_LIMITS.uriChars - 1)}…` : one;
}

function indented(text: string): string[] {
  const cut = text.length > MENTION_LIMITS.describeChars;
  const shown = cut ? `${head(text, MENTION_LIMITS.describeChars)}\n${CUT_MARK}` : text;
  // Every line break Unicode knows, so no line of an owner's text starts at the margin like an entry.
  return shown.split(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/u).map((line) => `  ${line}`);
}

/**
 * Describe a record from the project state.
 * @param state - the project's current state.
 * @param id - a record ID.
 * @returns the description, or null for a record that is not among the records up to the current position.
 */
function describeRecord(state: ProjectState, id: string): string | null {
  const record = state.components.proj.records.find((each) => each.id === id);
  if (record === undefined) return null;
  const outputs =
    record.outputs.length === 0
      ? "It output no assets."
      : `It output the assets ${record.outputs.join(", ")}.`;
  return [
    `record ${record.id}: operation ${record.operation ?? record.kind}, status ${record.status}.`,
    outputs,
  ].join("\n");
}

/**
 * @param mention - a mention.
 * @param state - the project's current state.
 * @param sources - the reads of the project layer.
 * @returns the lines of its entry in the block: the head line `- <label> (<uri>):`, then the description or the line
 *   that says nothing is there.
 */
async function entryLines(
  mention: Mention,
  state: ProjectState,
  sources: ExpansionSources,
): Promise<string[]> {
  const first = `- ${labelLine(mention.label, mention.id ?? mention.uri)} (${uriLine(mention.uri)}):`;
  const { kind, id } = mention;
  if (kind === null || id === null) {
    return [first, "  This mention names nothing that can be read. Ask the user what they meant."];
  }
  const text =
    kind === "record" ? describeRecord(state, id) : await sources.describe(state, kind, id);
  if (text === null || text === "") {
    return [
      first,
      `  Nothing in this project has the ${flat(kind)} ${JSON.stringify(id)}. Ask the user what they meant.`,
    ];
  }
  return [first, ...indented(text)];
}

/**
 * The context block for the mentions in one user text.
 * @param text - the text the user wrote.
 * @param project - the session's project, or null when none is bound.
 * @param sources - the reads of the project layer.
 * @returns the block; null when the text has no citation. The first {@link MENTION_LIMITS.mentions} different mentions
 *   are described, and a last line counts those left out for that limit or for {@link MENTION_LIMITS.blockChars}.
 */
export async function expansionBlock(
  text: string,
  project: ProjectId | null,
  sources: ExpansionSources,
): Promise<string | null> {
  const all = uniqueMentions(text);
  if (all.length === 0) return null;
  const mentions = all.slice(0, MENTION_LIMITS.mentions);
  if (project === null) {
    return [
      NO_PROJECT_HEAD,
      ...mentions.map(
        (mention) =>
          `- ${labelLine(mention.label, mention.id ?? mention.uri)} (${uriLine(mention.uri)})`,
      ),
    ].join("\n");
  }
  const state = sources.getState(project);
  const entries = await Promise.all(
    mentions.map(async (mention) => (await entryLines(mention, state, sources)).join("\n")),
  );
  const build = (budget: number): { kept: string[]; left: number } => {
    const kept: string[] = [];
    let used = BLOCK_HEAD.length;
    for (const entry of entries) {
      // An entry that does not fit is left out; a shorter one after it may still fit.
      if (used + 1 + entry.length > budget) continue;
      kept.push(entry);
      used += 1 + entry.length;
    }
    return { kept, left: all.length - kept.length };
  };
  let { kept, left } = build(MENTION_LIMITS.blockChars);
  if (left > 0) ({ kept, left } = build(MENTION_LIMITS.blockChars - TAIL_RESERVE));
  const tail =
    left === 0
      ? []
      : [
          `… ${String(left)} more mention${left === 1 ? "" : "s"} left out because of the limits ` +
            `(${String(MENTION_LIMITS.mentions)} mentions, ${String(MENTION_LIMITS.blockChars)} characters); ask the user which they mean.`,
        ];
  return [BLOCK_HEAD, ...kept, ...tail].join("\n");
}
