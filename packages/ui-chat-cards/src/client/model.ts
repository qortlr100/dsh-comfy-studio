// The chat cards' reading of a tool result and of the project state: pure functions to the
// shapes of contract.ts. No React, no fetch. Spec: docs/archive/PLAN_3-4.md "카드", "규칙".

import type { WireState } from "@cs/api/wire";
import type { ProjectAsset } from "@cs/api/wire";
import { kindOfMime } from "@cs/asset/types";
import type { ProjectRecord, Proposal, RecordStatus } from "@cs/project/types";
import type { OperationInfo, ProjectFeed } from "@cs/ui-shell/service";
import type {
  CardAsset,
  ProposalCard,
  ResultCard,
  ToolCard,
  ToolMeta,
  ToolOutput,
  TurnTail,
} from "./contract.ts";
import { isAssetInLibrary, proposalJumpOf, recordJumpOf } from "./jump.ts";
import { summarize } from "./summary.ts";

/** The status of a tool result that wrote a proposal (`@cs/project` agent-tools.ts `PROPOSED`). */
export const PROPOSED = "proposed";

/**
 * @param operation - an operation name, such as `asset.delete`.
 * @returns the name of its agent tool: `cs_asset_delete` (`@cs/project` agent-tools.ts `toolNameOf`).
 */
export function toolNameOf(operation: string): string {
  return `cs_${operation.replaceAll(".", "_")}`;
}

const RECORD_STATUSES: readonly string[] = ["pending", "running", "done", "failed", "cancelled"];

function isRecordStatus(value: string): value is RecordStatus {
  return RECORD_STATUSES.includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readOutput(value: unknown): ToolOutput | null {
  if (!isObject(value)) return null;
  const { role, asset_id: assetId, mime, url } = value;
  if (
    typeof role !== "string" ||
    typeof assetId !== "string" ||
    typeof mime !== "string" ||
    typeof url !== "string"
  ) {
    return null;
  }
  return { role, assetId, mime, url };
}

/**
 * Read a tool result's presentation meta.
 * @param meta - `block.meta` of a tool result; anything.
 * @returns the meta of one of our operation tools, or null when the value has another shape. Entries of `outputs`
 *   of another shape are dropped; keys the host adds (`cs_seen`) are ignored.
 */
export function readToolMeta(meta: unknown): ToolMeta | null {
  if (!isObject(meta)) return null;
  const { record, tool, status, outputs } = meta;
  if (typeof record !== "string" || typeof tool !== "string" || typeof status !== "string") {
    return null;
  }
  if (!Array.isArray(outputs)) return null;
  const entries: unknown[] = outputs;
  const read: ToolOutput[] = [];
  for (const entry of entries) {
    const output = readOutput(entry);
    if (output !== null) read.push(output);
  }
  return { record, operation: tool, status, outputs: read };
}

/**
 * @param toolName - an agent tool name, such as `cs_asset_delete`.
 * @param operations - the registered operations.
 * @returns the operation the tool belongs to (the inverse of {@link toolNameOf}); null when none matches.
 */
export function operationOfTool(
  toolName: string,
  operations: readonly OperationInfo[],
): OperationInfo | null {
  return operations.find((operation) => toolNameOf(operation.name) === toolName) ?? null;
}

/**
 * @param operations - the registered operations.
 * @returns every operation an agent can call (its `agent` is not `none`) with its tool name: the tools a view is
 *   registered for.
 */
export function agentTools(
  operations: readonly OperationInfo[],
): { tool: string; operation: OperationInfo }[] {
  return operations
    .filter((operation) => operation.agent !== "none")
    .map((operation) => ({ tool: toolNameOf(operation.name), operation }));
}

/** @returns the Korean label of an operation, or its name when it has none or is not registered. */
function labelOf(operation: string, operations: readonly OperationInfo[]): string {
  return operations.find((info) => info.name === operation)?.label ?? operation;
}

/** What the cards read out of one project state. */
interface Lookup {
  state: WireState | null;
  assets: ReadonlyMap<string, ProjectAsset>;
  records: readonly ProjectRecord[];
  proposals: readonly Proposal[];
}

const EMPTY_LOOKUP: Lookup = { state: null, assets: new Map(), records: [], proposals: [] };

function lookupOf(feed: ProjectFeed): Lookup {
  const { state } = feed;
  if (state === null) return EMPTY_LOOKUP;
  const { proj } = state.components;
  return {
    state,
    assets: new Map(state.assets.map((asset) => [asset.id, asset])),
    records: proj.records,
    proposals: Object.values(proj.proposals),
  };
}

function cardAssetOf(asset: ProjectAsset, inLibrary: boolean): CardAsset {
  return {
    id: asset.id,
    name: asset.name,
    mime: asset.mime,
    kind: kindOfMime(asset.mime),
    url: asset.url,
    thumbUrl: asset.thumb_url ?? null,
    inLibrary,
  };
}

function cardAssetOfOutput(output: ToolOutput, inLibrary: boolean): CardAsset {
  return {
    id: output.assetId,
    name: output.assetId,
    mime: output.mime,
    kind: kindOfMime(output.mime),
    url: output.url,
    thumbUrl: null,
    inLibrary,
  };
}

/** The result card of a record in the state, or of the meta alone when the state does not hold it. */
function resultOf(
  meta: ToolMeta,
  lookup: Lookup,
  operations: readonly OperationInfo[],
): ResultCard {
  const label = labelOf(meta.operation, operations);
  const record =
    meta.record === "" ? undefined : lookup.records.find((entry) => entry.id === meta.record);
  if (record === undefined) {
    return {
      kind: "result",
      record: meta.record,
      operation: meta.operation,
      label,
      status: isRecordStatus(meta.status) ? meta.status : "done",
      live: false,
      outputs: meta.outputs.map((output) => cardAssetOfOutput(output, false)),
      error: null,
      jump: null,
    };
  }
  const fromMeta = new Map(meta.outputs.map((output) => [output.assetId, output]));
  const outputs: CardAsset[] = [];
  for (const id of record.outputs) {
    const inLibrary = isAssetInLibrary(lookup.state, id);
    const asset = lookup.assets.get(id);
    if (asset !== undefined) {
      outputs.push(cardAssetOf(asset, inLibrary));
      continue;
    }
    const output = fromMeta.get(id);
    if (output !== undefined) outputs.push(cardAssetOfOutput(output, inLibrary));
  }
  return {
    kind: "result",
    record: record.id,
    operation: meta.operation,
    label,
    status: record.status,
    live: true,
    outputs,
    error: record.status === "failed" ? (record.error?.message ?? null) : null,
    jump: recordJumpOf(record, lookup.state),
  };
}

/** The assets among a proposal's inputs that the state lists, each once, in input order. */
function proposalInputs(proposal: Proposal, lookup: Lookup): CardAsset[] {
  const out: CardAsset[] = [];
  const seen = new Set<string>();
  for (const { ref } of proposal.inputs) {
    let id: string | undefined;
    if ("asset" in ref) {
      id = ref.asset;
    } else if ("record" in ref && "output" in ref) {
      const producer = lookup.records.find((entry) => entry.id === ref.record);
      id = producer?.outputs[ref.output];
    }
    if (id === undefined || seen.has(id)) continue;
    const asset = lookup.assets.get(id);
    if (asset === undefined) continue;
    seen.add(id);
    out.push(cardAssetOf(asset, isAssetInLibrary(lookup.state, id)));
  }
  return out;
}

/** The card of a proposal the state holds. */
function proposalOf(
  proposal: Proposal,
  sessionId: string,
  lookup: Lookup,
  operations: readonly OperationInfo[],
): ProposalCard {
  const result =
    proposal.status === "accepted" && proposal.record !== undefined
      ? resultOf(
          { record: proposal.record, operation: proposal.operation, status: "done", outputs: [] },
          lookup,
          operations,
        )
      : null;
  const jump =
    proposal.status === "accepted"
      ? (result?.jump ?? null)
      : proposalJumpOf(proposal, lookup.state);
  return {
    kind: "proposal",
    id: proposal.id,
    operation: proposal.operation,
    label: labelOf(proposal.operation, operations),
    reason: proposal.intent,
    status: proposal.status,
    inputs: proposalInputs(proposal, lookup),
    lines: summarize(proposal.operation, proposal.params),
    result,
    decidable:
      proposal.status === "pending" &&
      (proposal.session === sessionId || proposal.parent_session === sessionId),
    jump,
  };
}

/**
 * The card of one tool result, as the project state stands now.
 * @param meta - the result's meta.
 * @param feed - the shell's feed of the open project.
 * @param sessionId - the chat session the card is drawn in.
 * @param operations - the registered operations, for labels.
 * @returns a proposal card when the call wrote a proposal, else a result card.
 */
export function cardOf(
  meta: ToolMeta,
  feed: ProjectFeed,
  sessionId: string,
  operations: readonly OperationInfo[],
): ToolCard {
  const lookup = lookupOf(feed);
  if (meta.status !== PROPOSED) return resultOf(meta, lookup, operations);
  const proposal = lookup.proposals.find((entry) => entry.id === meta.record);
  if (proposal === undefined) {
    return {
      kind: "proposal",
      id: meta.record,
      operation: meta.operation,
      label: labelOf(meta.operation, operations),
      reason: "",
      status: "unknown",
      inputs: [],
      lines: [],
      result: null,
      decidable: false,
      jump: null,
    };
  }
  return proposalOf(proposal, sessionId, lookup, operations);
}

function byAge(a: Proposal, b: Proposal): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * What follows a finished turn.
 * @param feed - the shell's feed of the open project.
 * @param sessionId - the chat session.
 * @param turn - the dsh turn number.
 * @param operations - the registered operations, for labels.
 * @returns the proposals of that session and turn (oldest first), and the outputs of that session and turn's
 *   records (oldest record first, each asset once, only those the state lists).
 */
export function tailOf(
  feed: ProjectFeed,
  sessionId: string,
  turn: number,
  operations: readonly OperationInfo[],
): TurnTail {
  const lookup = lookupOf(feed);
  const turnId = String(turn);
  const proposals = lookup.proposals
    .filter((proposal) => proposal.session === sessionId && proposal.turn === turnId)
    .toSorted(byAge)
    .map((proposal) => proposalOf(proposal, sessionId, lookup, operations));
  const outputs: CardAsset[] = [];
  const seen = new Set<string>();
  for (const record of lookup.records) {
    if (record.session !== sessionId || record.turn !== turnId) continue;
    for (const id of record.outputs) {
      if (seen.has(id)) continue;
      const asset = lookup.assets.get(id);
      if (asset === undefined) continue;
      seen.add(id);
      outputs.push(cardAssetOf(asset, isAssetInLibrary(lookup.state, id)));
    }
  }
  return { proposals, outputs };
}

/**
 * The pending proposals of the sessions a chat delegated to: the child sessions whose calls name this chat's session
 * as their `parent_session`. The navigator lists no child session and its chat is nowhere on screen, so the user
 * decides them in this chat.
 * @param feed - the shell's feed of the open project.
 * @param sessionId - the chat session.
 * @param operations - the registered operations, for labels.
 * @returns the cards, oldest first; each is decidable here.
 */
export function delegatedProposalsOf(
  feed: ProjectFeed,
  sessionId: string,
  operations: readonly OperationInfo[],
): ProposalCard[] {
  const lookup = lookupOf(feed);
  return lookup.proposals
    .filter(
      (proposal) =>
        proposal.status === "pending" &&
        proposal.parent_session === sessionId &&
        proposal.session !== sessionId,
    )
    .toSorted(byAge)
    .map((proposal) => proposalOf(proposal, sessionId, lookup, operations));
}
