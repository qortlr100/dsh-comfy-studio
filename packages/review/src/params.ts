/**
 * The checks of `@cs/review`'s params: zod shapes plus the rules the shapes cannot say (a `fail` has issues, a `pass`
 * has none, no target twice, labels on one line). Each parser returns the stored form: strings trimmed, empty
 * optional strings left out, targets normalized (`normalizeTarget`). Contract: docs/archive/PLAN_8-0.md "계약".
 *
 * @module @cs/review/params
 */
import { ProjectError } from "@cs/project";
import { z as zod } from "zod";
import {
  ISSUE_SEVERITIES,
  REVIEW_LIMITS,
  REVIEW_STAGES,
  REVIEW_VERDICTS,
  normalizeTarget,
  targetKey,
  type ReviewIssue,
  type ReviewItem,
  type ReviewResolveParams,
  type ReviewSubmitParams,
} from "./types.ts";

const issueSchema = zod
  .object({
    severity: zod.enum(ISSUE_SEVERITIES),
    category: zod.string(),
    detail: zod.string(),
    fix: zod.string().optional(),
    root_stage: zod.enum(REVIEW_STAGES),
  })
  .strict();

const itemSchema = zod
  .object({
    target: zod.string(),
    verdict: zod.enum(REVIEW_VERDICTS),
    note: zod.string().optional(),
    issues: zod.array(issueSchema).optional(),
  })
  .strict();

const submitSchema = zod
  .object({
    summary: zod.string().optional(),
    items: zod.array(itemSchema),
  })
  .strict();

const resolveSchema = zod
  .object({
    targets: zod.array(zod.string()),
    note: zod.string().optional(),
  })
  .strict();

function invalid(message: string): ProjectError {
  return new ProjectError("invalid_params", message);
}

function hasLineBreak(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function length(text: string): number {
  return Array.from(text).length;
}

/** A required text: trimmed, not empty, at most `max` characters, and on one line when `line`. */
function requiredText(value: string, where: string, max: number, line: boolean): string {
  const text = value.trim();
  if (text === "") throw invalid(`${where} must not be empty.`);
  if (line && hasLineBreak(text)) throw invalid(`${where} must be one line.`);
  if (length(text) > max) throw invalid(`${where} must be at most ${String(max)} characters.`);
  return text;
}

/** An optional text: trimmed, left out when empty, at most `max` characters. */
function optionalText(value: string | undefined, where: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  if (length(text) > max) throw invalid(`${where} must be at most ${String(max)} characters.`);
  return text;
}

/** The first problem zod found, as `(path)`. */
function whereOf(error: zod.ZodError): string {
  const issue = error.issues[0];
  return issue === undefined || issue.path.length === 0 ? "" : ` (${issue.path.join(".")})`;
}

/**
 * The stored form of a target.
 * @param value - a target as given.
 * @param where - where it stands, for the message.
 * @returns the target, normalized and checked.
 */
export function parseTarget(value: string, where: string): string {
  const target = normalizeTarget(value);
  return requiredText(target, where, REVIEW_LIMITS.targetChars, true);
}

function parseIssue(issue: zod.infer<typeof issueSchema>, where: string): ReviewIssue {
  const fix = optionalText(issue.fix, `${where}.fix`, REVIEW_LIMITS.fixChars);
  return {
    severity: issue.severity,
    category: requiredText(issue.category, `${where}.category`, REVIEW_LIMITS.categoryChars, true),
    detail: requiredText(issue.detail, `${where}.detail`, REVIEW_LIMITS.detailChars, false),
    ...(fix === undefined ? {} : { fix }),
    root_stage: issue.root_stage,
  };
}

function parseItem(item: zod.infer<typeof itemSchema>, index: number): ReviewItem {
  const where = `items[${String(index)}]`;
  const target = parseTarget(item.target, `${where}.target`);
  const note = optionalText(item.note, `${where}.note`, REVIEW_LIMITS.noteChars);
  const raw = item.issues ?? [];
  if (raw.length > REVIEW_LIMITS.issuesPerItem) {
    throw invalid(
      `${where} has ${String(raw.length)} issues; give at most ${String(REVIEW_LIMITS.issuesPerItem)}.`,
    );
  }
  const issues = raw.map((issue, at) => parseIssue(issue, `${where}.issues[${String(at)}]`));
  if (item.verdict === "fail" && issues.length === 0) {
    throw invalid(`${where} fails ${target}, so it needs at least one issue.`);
  }
  if (item.verdict === "pass" && issues.length > 0) {
    throw invalid(
      `${where} passes ${target}, so it must have no issues; use fail or needs_human instead.`,
    );
  }
  return { target, verdict: item.verdict, ...(note === undefined ? {} : { note }), issues };
}

/**
 * Check `review.submit`'s params.
 * @param raw - the params as given.
 * @returns the stored form.
 * @throws ProjectError `invalid_params` naming the first problem.
 */
export function parseSubmitParams(raw: Record<string, unknown>): ReviewSubmitParams {
  const parsed = submitSchema.safeParse(raw);
  if (!parsed.success) {
    throw invalid(`The review parameters are not valid${whereOf(parsed.error)}.`);
  }
  const { data } = parsed;
  if (data.items.length === 0) throw invalid("`items` must name at least one target.");
  if (data.items.length > REVIEW_LIMITS.items) {
    throw invalid(
      `\`items\` has ${String(data.items.length)} targets; give at most ${String(REVIEW_LIMITS.items)} per review.`,
    );
  }
  const items = data.items.map(parseItem);
  const seen = new Set<string>();
  for (const item of items) {
    const key = targetKey(item.target);
    if (seen.has(key)) {
      throw invalid(`The target ${item.target} is given twice; give one item per target.`);
    }
    seen.add(key);
  }
  const summary = optionalText(data.summary, "`summary`", REVIEW_LIMITS.summaryChars);
  return { ...(summary === undefined ? {} : { summary }), items };
}

/**
 * Check `review.resolve`'s params.
 * @param raw - the params as given.
 * @returns the stored form, each target once.
 * @throws ProjectError `invalid_params` naming the first problem.
 */
export function parseResolveParams(raw: Record<string, unknown>): ReviewResolveParams {
  const parsed = resolveSchema.safeParse(raw);
  if (!parsed.success) {
    throw invalid(`The resolve parameters are not valid${whereOf(parsed.error)}.`);
  }
  const { data } = parsed;
  if (data.targets.length === 0) throw invalid("`targets` must name at least one target.");
  if (data.targets.length > REVIEW_LIMITS.items) {
    throw invalid(`\`targets\` may name at most ${String(REVIEW_LIMITS.items)} targets.`);
  }
  const targets: string[] = [];
  const seen = new Set<string>();
  data.targets.forEach((value, index) => {
    const target = parseTarget(value, `targets[${String(index)}]`);
    const key = targetKey(target);
    if (seen.has(key)) return;
    seen.add(key);
    targets.push(target);
  });
  const note = optionalText(data.note, "`note`", REVIEW_LIMITS.noteChars);
  return { targets, ...(note === undefined ? {} : { note }) };
}
