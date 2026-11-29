// Joins class names. The kit carries no class-name library (docs/DESIGN.md "쓰는 법").

/**
 * Join the class names that are set.
 * @param names - class names; `false`, `null`, `undefined` and `""` are skipped.
 * @returns the names separated by one space.
 */
export function cx(...names: readonly (string | false | null | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ");
}
