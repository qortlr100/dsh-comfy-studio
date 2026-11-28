/**
 * The `asset` mention kind: what the agent reads about an asset of the project's library when the user points at it
 * in a chat message (`@[label](cs:asset/<id>)`). A few English lines: the ID and name, the kind and media facts, the
 * review state, folder and tags, and the record that made it; the rest is `cs_asset_list`. The design is
 * `docs/PLAN_2-5.md` ("언급 풀이", the `asset` row).
 *
 * @module @cs/asset/mention
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import { toolNameOf } from "@cs/project";
import type { AssetId, ProjectState } from "@cs/project/types";
import { ASSET_OPERATIONS, folderPath, kindOfMime, type StoredAsset } from "./types.ts";

/** What the description needs from the host. */
export interface MentionDeps {
  /** The store's entry of an asset; undefined when no project folder holds it. */
  entry(asset: AssetId): StoredAsset | undefined;
  /** The agent tool name of a registered operation; null for an unknown operation or one without a tool. */
  toolOf(operation: string): string | null;
}

const ASSET_ID = /^[0-9a-f]{64}$/;
const NAME_CHARS = 80;
const MIME_CHARS = 60;
const FOLDER_CHARS = 80;
const TAG_CHARS = 100;

/**
 * @param text - a text.
 * @param limit - the most UTF-16 code units.
 * @returns the text, ending in `…` when it was cut; a surrogate pair is never split.
 */
function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit - 1;
  const code = text.charCodeAt(end - 1);
  // A high surrogate as the last unit kept would be half of a pair.
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/**
 * @param tags - an asset's tags.
 * @returns the tags joined by `, ` within {@link TAG_CHARS}, with the count of the rest; `none` for no tag.
 */
function tagList(tags: readonly string[]): string {
  if (tags.length === 0) return "none";
  const shown: string[] = [];
  let length = 0;
  for (const tag of tags) {
    const next = length + (shown.length === 0 ? 0 : 2) + tag.length;
    if (next > TAG_CHARS) break;
    shown.push(tag);
    length = next;
  }
  const rest = tags.length - shown.length;
  return rest === 0 ? shown.join(", ") : `${shown.join(", ")} (+${String(rest)} more)`;
}

/**
 * @param seconds - a duration.
 * @returns it with at most one decimal.
 */
function duration(seconds: number): string {
  return `${String(Math.round(seconds * 10) / 10)} s`;
}

/**
 * Describe one asset of the project's library for the agent.
 * @param state - the project's current state.
 * @param id - the ID the citation names.
 * @param deps - the store's entries and the tool names.
 * @returns the lines, under about 600 characters; null when the project's library has no such asset.
 */
export function describeAsset(state: ProjectState, id: string, deps: MentionDeps): string | null {
  if (!ASSET_ID.test(id)) return null;
  const asset = brandString<AssetId>(id);
  const slice = state.components.asset;
  const item = slice?.items[asset];
  if (slice === undefined || item === undefined) return null;
  const entry = deps.entry(asset);
  const lines: string[] = [];
  lines.push(
    entry === undefined
      ? `asset ${asset}: its file is missing from the project folder`
      : // JSON keeps quotes and line breaks of a name from breaking the line.
        `asset ${asset}: ${JSON.stringify(cut(entry.name, NAME_CHARS))}`,
  );
  if (entry !== undefined) {
    const facts = [kindOfMime(entry.mime), cut(entry.mime, MIME_CHARS)];
    if (entry.width !== null && entry.height !== null)
      facts.push(`${String(entry.width)}×${String(entry.height)}`);
    if (entry.duration_sec !== null) facts.push(duration(entry.duration_sec));
    lines.push(facts.join(", "));
  }
  const folder = item.folder === null ? null : folderPath(slice.folders, item.folder);
  lines.push(
    `review: ${item.review}; folder: ${folder === null ? "the project root" : cut(folder, FOLDER_CHARS)}; ` +
      `tags: ${tagList(item.tags)}`,
  );
  if (item.origin === "import") {
    lines.push(`uploaded by the user (record ${item.record})`);
  } else {
    const proj = state.components.proj;
    const recordId = proj.created_by[asset] ?? item.record;
    const operation = proj.records.find((record) => record.id === recordId)?.operation ?? null;
    const tool = operation === null ? null : deps.toolOf(operation);
    const how =
      operation === null ? "" : ` (operation ${operation}${tool === null ? "" : `, tool ${tool}`})`;
    lines.push(`made by record ${recordId}${how}`);
  }
  lines.push(
    `${toolNameOf({ name: ASSET_OPERATIONS.list })} lists and searches the library's assets.`,
  );
  return lines.join("\n");
}
