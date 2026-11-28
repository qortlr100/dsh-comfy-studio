import { describe, expect, it } from "vitest";
import { distinctFolders, EXPORT_FOLDER_CHARS, exportName } from "./export-names.ts";

describe("exportName", () => {
  it("makes one path part of a name, and never a part that means another folder", () => {
    expect(exportName("a/b\\c")).toBe("a_b_c");
    expect(exportName("  Mia  ")).toBe("Mia");
    for (const name of ["", ".", "..", "...", " . ", "   "])
      expect(exportName(name), name).toBe("_");
    expect(exportName(".hidden")).toBe(".hidden");
  });
});

describe("distinctFolders", () => {
  it("numbers the names that would be one folder in an archive", () => {
    const folderOf = distinctFolders();
    expect(
      ["A/B", "A_B", "a b", "Mia", "Mia", "MIA.", "Mia (2)", "", ".."].map((name) =>
        folderOf(name),
      ),
    ).toEqual([
      "A_B",
      "A_B (2)",
      // `a b (2)` would be the folder of the second name on a file system that ignores what is not a letter.
      "a b (3)",
      "Mia",
      "Mia (2)",
      "MIA. (3)",
      // A name that is numbered already keeps apart from the folder that was given that number.
      "Mia (2) (2)",
      "_",
      "_ (2)",
    ]);
  });

  it("cuts a long name before it tells names apart, so the cut cannot merge two", () => {
    const folderOf = distinctFolders();
    const long = "가".repeat(100);
    expect(folderOf(long)).toBe("가".repeat(EXPORT_FOLDER_CHARS));
    expect(folderOf(`${long}나`)).toBe(`${"가".repeat(EXPORT_FOLDER_CHARS)} (2)`);
  });

  it("keeps no two folders that differ only in case, Unicode form or punctuation", () => {
    const folderOf = distinctFolders();
    const folders = ["Café", "Café", "CAFÉ", "café!", "café?"].map((name) => folderOf(name));
    const folded = folders.map((folder) => folder.normalize("NFC").toLowerCase());
    expect(new Set(folded).size).toBe(folders.length);
    expect(folders[0]).toBe("Café");
  });

  it("starts anew for another parent", () => {
    expect(distinctFolders()("Mia")).toBe("Mia");
    expect(distinctFolders()("Mia")).toBe("Mia");
  });
});
