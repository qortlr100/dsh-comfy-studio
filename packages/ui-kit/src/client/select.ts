// The pure part of Select: which options a search keeps, and the rows the menu draws.
// Spec: docs/DESIGN.md "Select".

/** One choice of a `Select`. */
export interface SelectOption<T extends string = string> {
  /** What `onChange` receives. Also searched. */
  value: T;
  /** What the user reads. Also searched. */
  label: string;
  /** A second line of text, shown in the menu row only. Not searched. */
  description?: string;
  disabled?: boolean;
  /** Consecutive options with the same group sit under one heading row. */
  group?: string;
}

/** One row of the open menu: a group heading or an option. */
export type SelectEntry<T extends string = string> =
  { kind: "group"; id: string; text: string } | { kind: "option"; option: SelectOption<T> };

/**
 * Keep the options whose label or value contains the query, ignoring case and the spaces
 * around the query.
 * @param options - every option, in order.
 * @param query - what the user typed; an empty query keeps everything.
 * @returns the matching options in their original order.
 */
export function filterOptions<T extends string>(
  options: readonly SelectOption<T>[],
  query: string,
): SelectOption<T>[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...options];
  return options.filter(
    (option) =>
      option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
  );
}

/**
 * Lay the options out as menu rows: a heading row before each run of options that share a group.
 * Options without a group get no heading. A group that comes back later after another one gets
 * its own heading again.
 * @param options - the options to draw, in order.
 * @returns the rows, headings included.
 */
export function menuEntries<T extends string>(
  options: readonly SelectOption<T>[],
): SelectEntry<T>[] {
  const entries: SelectEntry<T>[] = [];
  let previous: string | undefined;
  options.forEach((option, index) => {
    if (option.group !== undefined && option.group !== previous) {
      entries.push({ kind: "group", id: `group:${String(index)}`, text: option.group });
    }
    previous = option.group;
    entries.push({ kind: "option", option });
  });
  return entries;
}
