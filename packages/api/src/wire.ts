/**
 * The JSON the browser receives: the project's current state (`ProjectState` with its component slices sent verbatim)
 * with the assets the state mentions and the progress of its unfinished records, and the history list. Records travel as `ProjectRecord`; the state reply cuts
 * the long strings of their params (see {@link WIRE_PARAM_CHARS}). The operation declarations are in
 * `wire-operation.ts`.
 *
 * This module holds types and pure functions only and imports no host type, so a browser half can import its types
 * (checked by `@cs/ui-shell`'s browser program).
 *
 * @module @cs/api/wire
 */
import { brandString } from "@deepseek-ai/dsh-brand";
// The type-only face of the project layer, not its index: the index imports host modules
// (node:fs and the like), and the operation types pull in dsh's host types, whose
// `Context.sessions` would replace the client's in a browser program that reads this module.
// Whatever needs `OperationSpec` lives in wire-operation.ts.
import type {
  AssetId,
  ComponentStates,
  HistoryEntry,
  ProjectId,
  ProjectInfo,
  ProjectLine,
  ProjectRecord,
  ProjectState,
  Proposal,
  RecordId,
  RecordInputRef,
  RecordProgress,
} from "@cs/project/types";

/**
 * One entry of the generation catalog, as `GET /api/cs/catalog` lists it: its key, description, optional abilities and
 * facts; facts null and a problem when its server did not answer.
 */
export type { CatalogSummaryItem as WireCatalogEntry } from "@cs/catalog/types";
export type { WireProjectCover, WireProjectSummary } from "./summaries.ts";

/** An asset as the asset store describes it. */
export interface WireAsset {
  id: AssetId;
  /** The media type, such as `image/png` or `video/mp4`. */
  mime: string;
  /** The display name. */
  name: string;
  /** The URL that serves the bytes. */
  url: string;
  /** The size of the bytes; absent when the store does not say. */
  size_bytes?: number;
  /** When the store first received the bytes, ISO-8601 UTC; absent when the store does not say. */
  created_at?: string;
  /** Pixel width of an image or a video; null when the store could not read it. */
  width?: number | null;
  /** Pixel height of an image or a video; null when the store could not read it. */
  height?: number | null;
  /** Duration of audio or video in seconds; null when the store could not read it. */
  duration_sec?: number | null;
  /** The URL of a small preview image; null for an asset that has none. */
  thumb_url?: string | null;
}

/** An asset as one project sees it: the store entry and the operation that made it. */
export interface ProjectAsset extends WireAsset {
  /** The operation of the current-state record that created the asset; null for an asset the project only references. */
  made_by: string | null;
}

/** The project's current state as the browser reads it. */
export interface WireState {
  project: ProjectInfo;
  /** The current position: the step whose state this is. */
  head: RecordId;
  /** The last step of the history list; redo can move the current position up to it. */
  tip: RecordId;
  /**
   * One slice per registered reducer, as Project computed them, except that a string longer than
   * {@link WIRE_PARAM_CHARS} in the params of a record or a proposal of `proj` is cut.
   */
  components: ComponentStates;
  /** Every asset the current state mentions (see {@link mentionedAssets}) that the asset store holds. */
  assets: ProjectAsset[];
  /**
   * The progress each unfinished record last reported, by record (`csProject.progressOf`); a record that has reported
   * none is absent. It lives in memory only; the event stream's `progress` events carry each change after this read.
   */
  progress: Record<RecordId, RecordProgress>;
}

/** The history list as the browser reads it (`POST /api/cs/history`). */
export interface WireHistory {
  /** The entries, newest first, as `csProject.listHistory` returns them. */
  entries: HistoryEntry[];
  /** The store entry of every asset the entries name as an output or a resolved input. */
  assets: WireAsset[];
}

/** One project as the project list returns it. */
export interface WireProject {
  id: ProjectId;
  title: string;
  created_at: string;
  /** The project folder. */
  path: string;
}

/** What `POST /api/cs/proposal/decide` answers. */
export interface WireProposalDecision {
  /** The proposal after the decision. */
  proposal: Proposal;
  /** The record the accepted call wrote; null for a rejection or a proposal that was decided already. */
  record: ProjectRecord | null;
}

/**
 * The assets a version reference stands for, or null when no registered reference kind has the version; the view API
 * answers it with `csProject.assetsOf` on the current state.
 */
export type VersionAssets = (ref: RecordInputRef) => AssetId[] | null;

/**
 * Collect the assets the project's current state mentions: its created assets, the outputs and resolved inputs of
 * its records, and the assets that the inputs of its pending proposals name (an asset; an output of a record of the
 * current state that has it; a version, through `versionAssets`). An asset of a step after the current position, or of
 * a discarded step, is left out.
 * @param state - the project's current state.
 * @param versionAssets - the assets of a version reference; none by default.
 * @param more - the assets the component slices name (`csProject.mentionedAssets`); none by default.
 * @returns the asset IDs, each once, in first-mention order.
 */
export function mentionedAssets(
  state: ProjectState,
  versionAssets: VersionAssets = () => null,
  more: readonly AssetId[] = [],
): AssetId[] {
  const { proj } = state.components;
  const seen = new Set<AssetId>();
  for (const id of Object.keys(proj.created_by)) seen.add(brandString<AssetId>(id));
  for (const record of proj.records) {
    for (const id of record.outputs) seen.add(id);
    for (const input of record.inputs) {
      if (input.resolved_asset !== null) seen.add(input.resolved_asset);
    }
  }
  // A proposal card draws what the proposed call would read.
  const byId = new Map(proj.records.map((record) => [record.id, record]));
  for (const proposal of Object.values(proj.proposals)) {
    if (proposal.status !== "pending") continue;
    for (const { ref } of proposal.inputs) {
      if ("asset" in ref) seen.add(ref.asset);
      else if ("record" in ref) {
        const output = byId.get(ref.record)?.outputs[ref.output];
        if (output !== undefined) seen.add(output);
      } else for (const id of versionAssets(ref) ?? []) seen.add(id);
    }
  }
  for (const id of more) seen.add(id);
  return [...seen];
}

/**
 * The longest string in the params of a record or of a proposal that the state reply carries whole. A longer one (a
 * document's text, which every step of the history would otherwise repeat on each state read) is cut to this many
 * characters and ends with `…`. The record file and the event stream keep it whole.
 */
export const WIRE_PARAM_CHARS = 4000;

/**
 * @param value - a JSON value of a record's params.
 * @returns the value with its long strings cut; the same value (by identity) when it holds none.
 */
function cutLongStrings(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length <= WIRE_PARAM_CHARS) return value;
    // Not between the two halves of a surrogate pair.
    const last = value.charCodeAt(WIRE_PARAM_CHARS - 1);
    const end = last >= 0xd800 && last <= 0xdbff ? WIRE_PARAM_CHARS - 1 : WIRE_PARAM_CHARS;
    return `${value.slice(0, end)}…`;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    const cut = items.map(cutLongStrings);
    return cut.some((item, index) => item !== items[index]) ? cut : value;
  }
  if (typeof value !== "object" || value === null) return value;
  return cutParams(value);
}

/**
 * @param params - an object of a record's params.
 * @returns it with the long strings below it cut; the same object when it holds none.
 */
function cutParams<T extends object>(params: T): T | Record<string, unknown> {
  const entries = Object.entries(params);
  const cut = entries.map(([key, item]): [string, unknown] => [key, cutLongStrings(item)]);
  return cut.some(([, item], index) => item !== entries[index]?.[1])
    ? Object.fromEntries(cut)
    : params;
}

/**
 * @param holder - a record or a proposal.
 * @returns it with the long strings of its params cut; the same object when there is none.
 */
function withCutParams<T extends { params: Record<string, unknown> }>(holder: T): T {
  // A sample record of a test may lack params.
  const given: Record<string, unknown> | undefined = holder.params;
  if (given === undefined) return holder;
  const params = cutParams(given);
  return params === given ? holder : { ...holder, params };
}

/**
 * @param components - the slices as Project computed them.
 * @returns the slices for the wire: the records and the proposals of `proj` with the long strings of their params cut.
 *   The same object when nothing is cut.
 */
function wireComponents(components: ComponentStates): ComponentStates {
  const { proj } = components;
  const records = proj.records.map(withCutParams);
  const given = Object.entries(proj.proposals);
  const proposals = given.map(([id, proposal]): [string, Proposal] => [
    id,
    withCutParams(proposal),
  ]);
  const sameRecords = records.every((record, index) => record === proj.records[index]);
  const sameProposals = proposals.every(([, proposal], index) => proposal === given[index]?.[1]);
  if (sameRecords && sameProposals) return components;
  return {
    ...components,
    proj: {
      ...proj,
      records: sameRecords ? proj.records : records,
      proposals: sameProposals ? proj.proposals : Object.fromEntries(proposals),
    },
  };
}

/**
 * Turn the project's current state into the wire form.
 * @param state - the current state.
 * @param line - the last step and the current position.
 * @param asset - looks an asset up; unknown IDs return null and are left out.
 * @param versionAssets - the assets of a version reference that a pending proposal's input names; none by default.
 * @param more - the assets the component slices name (`csProject.mentionedAssets`); none by default.
 * @param progress - the progress of the unfinished records (`csProject.progressOf`); none by default.
 * @returns the wire state.
 */
export function toWireState(
  state: ProjectState,
  line: ProjectLine,
  asset: (id: AssetId) => WireAsset | null,
  versionAssets: VersionAssets = () => null,
  more: readonly AssetId[] = [],
  progress: Record<RecordId, RecordProgress> = {},
): WireState {
  const { proj } = state.components;
  const byId = new Map(proj.records.map((record) => [record.id, record]));
  const assets = mentionedAssets(state, versionAssets, more).flatMap((id): ProjectAsset[] => {
    const found = asset(id);
    if (found === null) return [];
    const creator = proj.created_by[id];
    const madeBy = creator === undefined ? null : (byId.get(creator)?.operation ?? null);
    return [{ ...found, made_by: madeBy }];
  });
  return {
    project: state.project,
    head: line.at,
    tip: line.tip,
    components: wireComponents(state.components),
    assets,
    progress,
  };
}

/**
 * The project ID a request names, or null when it is missing or malformed.
 * @param value - the raw query or body value.
 * @returns the project ID.
 */
export function projectIdOf(value: unknown): ProjectId | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)
    ? brandString<ProjectId>(value)
    : null;
}
