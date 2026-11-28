/**
 * Names for the folders an exporter makes for things that must stay apart (a character, a folder of the asset
 * library). An archive writer tells apart two FILES that end up with the same path, but two folders with the same
 * path are one folder, and their contents would be filed together. An exporter that makes one folder per thing gives
 * each its name through {@link distinctFolders}.
 *
 * It has no dependencies; components import it as `@cs/project/export-names`.
 *
 * @module @cs/project/export-names
 */

/** The most code points of a folder name: short enough that an archive writer never cuts it. */
export const EXPORT_FOLDER_CHARS = 40;

/**
 * @param name - a name a person typed.
 * @returns the name as one path part: separators become `_`, so a name cannot make folders, and a name of only dots
 *   or spaces (`.`, `..`), which is a path part that means something else, becomes `_`.
 */
export function exportName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, "_").trim();
  return /^[.\s]*$/.test(cleaned) ? "_" : cleaned;
}

/**
 * @param folder - a folder name.
 * @returns what two folder names share when an archive could file them together: case, Unicode form, and every run
 *   of characters that are not letters or digits count as nothing. It is stricter than any archive writer, so two
 *   names it tells apart stay apart, and it may number two names a writer would have kept apart.
 */
function folderKey(folder: string): string {
  return folder
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * @returns a function that gives each thing of one parent folder a folder name of its own, in the order it is asked:
 *   the name as {@link exportName} makes it, cut to {@link EXPORT_FOLDER_CHARS} code points, and ` (2)`, ` (3)`…
 *   after it when an earlier name would be the same folder in an archive (the same name, names that differ only in
 *   case, or only in characters an archive cannot hold).
 */
export function distinctFolders(): (name: string) => string {
  const taken = new Set<string>();
  return (name) => {
    const cut = Array.from(exportName(name)).slice(0, EXPORT_FOLDER_CHARS).join("").trim();
    const base = cut === "" ? "_" : cut;
    let folder = base;
    for (let n = 2; taken.has(folderKey(folder)); n += 1) folder = `${base} (${String(n)})`;
    taken.add(folderKey(folder));
    return folder;
  };
}
