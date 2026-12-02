/**
 * Finding a character and the answers of the read operations (`char.list`, `char.get`), as pure functions of the
 * project state. The report types are in `types.ts`; the design is `docs/archive/PLAN_2-3e.md`.
 *
 * @module @cs/character/read
 */
import { ProjectError } from "@cs/project";
import type { AssetId, AssetStore, ProjectState } from "@cs/project/types";
import { compareText, initialSlice, newestFirst } from "./reducer.ts";
import { nameKey, nfc } from "./fields.ts";
import {
  CHAR_LIMITS,
  type CharGetReport,
  type CharListReport,
  type CharReferenceEntry,
  type CharSlice,
  type CharacterItem,
} from "./types.ts";

/** The most characters a refusal lists by name. */
const NAMES_SHOWN = 20;

/**
 * @param state - a project's state.
 * @returns the `char` slice; the initial one while the component has written nothing.
 */
export function sliceOf(state: ProjectState): CharSlice {
  return state.components.char ?? initialSlice();
}

/**
 * @param value - any value.
 * @returns whether it is an object that can be read by key.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Whether the asset library marks an asset deleted. The `asset` slice is read by shape (a type guard, the way
 * generation reads review states): this package does not depend on the asset component.
 * @param state - a project's state.
 * @param asset - an asset.
 * @returns true when the asset is not in the library's `items` and the library has a deletion mark for it; false when
 *   it has none or is not loaded. The asset reducer keeps the mark when the same content comes back as an output, and
 *   then the asset is in `items` again and is live.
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
 * @param slice - the characters.
 * @param ref - a character's ID, or its name (the whole name, trimmed, any case).
 * @returns the character, or undefined for none. An ID is matched as an own key only.
 */
export function findCharacter(slice: CharSlice, ref: string): CharacterItem | undefined {
  const text = ref.trim();
  // `Object.entries` lists own keys only, so an ID such as `constructor` never finds an inherited member.
  const byId = Object.entries(slice.items).find(([id]) => id === text);
  if (byId !== undefined) return byId[1];
  const key = nameKey(text);
  return Object.values(slice.items).find((item) => nameKey(item.name) === key);
}

/**
 * @param slice - the characters.
 * @returns the names of the first characters, `"Hana" (id)` each, for a refusal that helps the caller pick one.
 */
function namesOf(slice: CharSlice): string {
  const items = newestFirst(slice);
  const shown = items
    .slice(0, NAMES_SHOWN)
    .map((item) => `${JSON.stringify(item.name)} (${item.id})`);
  const more = items.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? `, and ${String(more)} more` : ""}`;
}

/**
 * @param slice - the characters.
 * @param ref - the ID or name a call gave; undefined when the call left it out.
 * @param scope - how the refusal names the project (`This project`).
 * @returns the character. Without `ref`, the project's only character.
 * @throws ProjectError `invalid_params` when there is no such character, or `ref` is missing and the project does not
 *   have exactly one character; the message lists the names (at most 20).
 */
export function requireCharacter(
  slice: CharSlice,
  ref: string | undefined,
  scope = "This project",
): CharacterItem {
  const items = Object.values(slice.items);
  if (ref === undefined || ref.trim() === "") {
    const only = items.length === 1 ? items[0] : undefined;
    if (only !== undefined) return only;
    throw new ProjectError(
      "invalid_params",
      items.length === 0
        ? `${scope} has no characters.`
        : `Name the character with \`character\` (an ID or a name). ${scope} has: ${namesOf(slice)}.`,
    );
  }
  const found = findCharacter(slice, ref);
  if (found !== undefined) return found;
  throw new ProjectError(
    "invalid_params",
    items.length === 0
      ? `${scope} has no character ${JSON.stringify(ref)}; it has no characters.`
      : `${scope} has no character ${JSON.stringify(ref)}. It has: ${namesOf(slice)}.`,
  );
}

/**
 * @param slice - the characters.
 * @param query - words to look for, if any.
 * @returns the report: the characters whose name or summary contains every word (any case), the most recently updated
 *   first and then by name, at most `CHAR_LIMITS.listItems`.
 */
export function listReport(slice: CharSlice, query?: string): CharListReport {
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
  const shown = matching.slice(0, CHAR_LIMITS.listItems);
  return {
    characters: shown.map((item) => {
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
 * @param state - the project's state.
 * @param ref - the ID or name a call gave; undefined for the project's only character.
 * @param assets - the asset store, for the names of the images.
 * @returns the whole profile and the reference images by role: the project's roles in order (a role without images is
 *   left out), then the role keys the project no longer has, sorted, with the key as their label.
 * @throws ProjectError `invalid_params` as `requireCharacter`.
 */
export function getReport(
  state: ProjectState,
  ref: string | undefined,
  assets: Pick<AssetStore, "has" | "get">,
): CharGetReport {
  const slice = sliceOf(state);
  const { references, ...profile } = requireCharacter(slice, ref);
  const entryOf = (reference: (typeof references)[number]): CharReferenceEntry => ({
    asset: reference.asset,
    name: assets.has(reference.asset) ? assets.get(reference.asset).name : null,
    note: reference.note,
    deleted: isMarkedDeleted(state, reference.asset),
  });
  const groupOf = (role: string, label: string): CharGetReport["references"][number] | null => {
    const all = references.filter((reference) => reference.role === role);
    if (all.length === 0) return null;
    const left = all.length - CHAR_LIMITS.getImagesPerRole;
    return {
      role,
      label,
      images: all.slice(0, CHAR_LIMITS.getImagesPerRole).map(entryOf),
      ...(left > 0 ? { more: left } : {}),
    };
  };
  const groups: CharGetReport["references"] = [];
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
    character: {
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
