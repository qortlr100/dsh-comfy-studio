/**
 * Finding a location and the answers of `loc.list` and `loc.get`, as pure functions of project state.
 *
 * @module @cs/location/read
 */
import { ProjectError } from "@cs/project";
import type { AssetId, AssetStore, ProjectState } from "@cs/project/types";
import { compareText, initialSlice, newestFirst } from "./reducer.ts";
import { nameKey, nfc } from "./fields.ts";
import {
  LOC_LIMITS,
  type LocGetReport,
  type LocListReport,
  type LocReferenceEntry,
  type LocSlice,
  type LocationItem,
} from "./types.ts";

/** The most locations a refusal lists by name. */
const NAMES_SHOWN = 20;

/**
 * @param state - a project's state.
 * @returns the `loc` slice; initial slice while unwritten.
 */
export function sliceOf(state: ProjectState): LocSlice {
  return state.components.loc ?? initialSlice();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Read an asset's review state (`pending`, `adopted`, `held`) by shape when `@cs/asset` is mounted.
 * @param state - a project's state.
 * @param asset - an asset ID.
 * @returns the review string, `null` when missing/deleted from a mounted asset slice, or `undefined` when unloaded.
 */
export function reviewOf(state: ProjectState, asset: AssetId): string | null | undefined {
  const slice: unknown = Reflect.get(state.components, "asset");
  if (!isObject(slice) || !isObject(slice["items"])) return undefined;
  const items = slice["items"];
  if (!Object.hasOwn(items, asset)) return null;
  const item = items[asset];
  return isObject(item) && typeof item["review"] === "string" ? item["review"] : null;
}

/**
 * Whether the asset library marks an asset deleted.
 * @param state - a project's state.
 * @param asset - an asset.
 * @returns true when deleted in `asset.marks` and absent from `asset.items`.
 */
export function isMarkedDeleted(state: ProjectState, asset: AssetId): boolean {
  const slice: unknown = Reflect.get(state.components, "asset");
  if (!isObject(slice) || !isObject(slice["marks"])) return false;
  const items = slice["items"];
  if (isObject(items) && Object.hasOwn(items, asset)) return false;
  const marks = slice["marks"];
  if (!Object.hasOwn(marks, asset)) return false;
  const mark = marks[asset];
  return isObject(mark) && typeof mark["deleted_at"] === "string";
}

/**
 * @param slice - the locations.
 * @param ref - a location ID or whole name (trimmed, any case).
 * @returns the location, or undefined.
 */
export function findLocation(slice: LocSlice, ref: string): LocationItem | undefined {
  const text = ref.trim();
  const byId = Object.entries(slice.items).find(([id]) => id === text);
  if (byId !== undefined) return byId[1];
  const key = nameKey(text);
  return Object.values(slice.items).find((item) => nameKey(item.name) === key);
}

function namesOf(slice: LocSlice): string {
  const items = newestFirst(slice);
  const shown = items
    .slice(0, NAMES_SHOWN)
    .map((item) => `${JSON.stringify(item.name)} (${item.id})`);
  const more = items.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? `, and ${String(more)} more` : ""}`;
}

/**
 * @param slice - the locations.
 * @param ref - ID or name; undefined picks the only location when there is one.
 * @param scope - prefix for errors.
 * @returns resolved location.
 * @throws ProjectError `invalid_params` when missing or unknown.
 */
export function requireLocation(
  slice: LocSlice,
  ref: string | undefined,
  scope = "This project",
): LocationItem {
  const items = Object.values(slice.items);
  if (ref === undefined || ref.trim() === "") {
    const only = items.length === 1 ? items[0] : undefined;
    if (only !== undefined) return only;
    throw new ProjectError(
      "invalid_params",
      items.length === 0
        ? `${scope} has no locations.`
        : `Name the location with \`location\` (an ID or a name). ${scope} has: ${namesOf(slice)}.`,
    );
  }
  const found = findLocation(slice, ref);
  if (found !== undefined) return found;
  throw new ProjectError(
    "invalid_params",
    items.length === 0
      ? `${scope} has no location ${JSON.stringify(ref)}; it has no locations.`
      : `${scope} has no location ${JSON.stringify(ref)}. It has: ${namesOf(slice)}.`,
  );
}

/**
 * @param slice - the locations.
 * @param query - filter words matched across name and summary.
 * @returns paginated `loc.list` report.
 */
export function listReport(slice: LocSlice, query?: string): LocListReport {
  const words = nfc(query ?? "")
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const matching = Object.values(slice.items)
    .filter((item) => {
      const text = nfc(`${item.name}\n${item.summary}`).toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .toSorted(
      (a, b) =>
        compareText(b.updated_at, a.updated_at) ||
        compareText(a.name, b.name) ||
        compareText(a.id, b.id),
    );
  const shown = matching.slice(0, LOC_LIMITS.listItems);
  return {
    locations: shown.map((item) => {
      const counts = new Map<string, number>();
      for (const reference of item.references) {
        counts.set(reference.role, (counts.get(reference.role) ?? 0) + 1);
      }
      return {
        id: item.id,
        name: item.name,
        summary: item.summary,
        portrait: item.portrait,
        references: Object.fromEntries(counts),
        ...(item.shared_id === undefined ? {} : { shared_id: item.shared_id }),
        ...(item.shared_rev === undefined ? {} : { shared_rev: item.shared_rev }),
      };
    }),
    more: matching.length - shown.length,
    roles: slice.roles.map((role) => ({ ...role })),
  };
}

/**
 * @param state - the project state.
 * @param ref - ID or name; undefined picks the only location.
 * @param assets - asset store for file names.
 * @returns full `loc.get` report.
 */
export function getReport(
  state: ProjectState,
  ref: string | undefined,
  assets: Pick<AssetStore, "has" | "get">,
): LocGetReport {
  const slice = sliceOf(state);
  const { references, ...profile } = requireLocation(slice, ref);
  const entryOf = (reference: (typeof references)[number]): LocReferenceEntry => ({
    asset: reference.asset,
    name: assets.has(reference.asset) ? assets.get(reference.asset).name : null,
    note: reference.note,
    deleted: isMarkedDeleted(state, reference.asset),
  });
  const groupOf = (role: string, label: string): LocGetReport["references"][number] | null => {
    const all = references.filter((reference) => reference.role === role);
    if (all.length === 0) return null;
    const left = all.length - LOC_LIMITS.getImagesPerRole;
    return {
      role,
      label,
      images: all.slice(0, LOC_LIMITS.getImagesPerRole).map(entryOf),
      ...(left > 0 ? { more: left } : {}),
    };
  };
  const groups: LocGetReport["references"] = [];
  const known = new Set<string>();
  for (const role of slice.roles) {
    known.add(role.key);
    const group = groupOf(role.key, role.label);
    if (group !== null) groups.push(group);
  }
  const orphans = [
    ...new Set(references.map((reference) => reference.role).filter((key) => !known.has(key))),
  ].toSorted(compareText);
  for (const key of orphans) {
    const group = groupOf(key, key);
    if (group !== null) groups.push(group);
  }
  return {
    location: {
      ...profile,
      prompt_tags: [...profile.prompt_tags],
      negative_tags: [...profile.negative_tags],
    },
    prompt: {
      positive: profile.prompt_tags.join(", "),
      negative: profile.negative_tags.join(", "),
    },
    references: groups,
  };
}
