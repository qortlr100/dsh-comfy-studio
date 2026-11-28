/**
 * Tests of the two archives with the real project layer, an asset store over real files, and the real archive writer;
 * the archives are read back with Python's `zipfile`.
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { z as zod } from "zod";
import { PROJECT_DIR } from "@cs/project/folder";
import { tempRoot } from "@cs/project/testing/support";
import type { AssetId, ExportSelection, ProjectId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  backupEntries,
  checkBackupRoot,
  collectMissing,
  exportEntries,
  lineBoundary,
  UnsafeFolderError,
  type ArchiveDeps,
  type MissingFile,
} from "./archive.ts";
import { mount, type Mounted } from "./testing/mount.ts";
import { collect, extractTo, readArchive, textOf } from "./testing/read-zip.ts";
import type { ZipEntry } from "./types.ts";
import { archiveNames, zipStream } from "./zip.ts";

const NOW = new Date("2026-03-04T05:06:07.000Z");

/** @returns the archive dependencies of a mounted stack. */
function depsOf(m: Mounted): ArchiveDeps {
  return { project: m.csProject, now: () => NOW };
}

/** Write an export archive and read it back. */
async function exportArchive(m: Mounted, selection?: ExportSelection) {
  const missing: MissingFile[] = [];
  const entries = exportEntries(depsOf(m), m.project, missing, selection);
  const bytes = await collect(zipStream(entries, { onMissing: collectMissing(missing) }));
  const archive = readArchive(bytes);
  const manifest = manifestShape.parse(JSON.parse(textOf(archive, "manifest.json")));
  return { archive, manifest };
}

const manifestShape = zod.looseObject({
  missing: zod.array(zod.object({ path: zod.string(), reason: zod.string() })),
  parts: zod.record(zod.string(), zod.unknown()),
});

/** Register the four exporters of the components as fakes that give a small project's things. */
function fakeExporters(m: Mounted, hero: AssetId): void {
  m.exporter("asset", {
    folder: "assets",
    entries: (_state, selection) => ({
      entries: [{ path: "hero.png", source: { asset: hero } }],
      manifest: { count: 1, selected: selection?.assets.length ?? null },
    }),
  });
  m.exporter("workflow", {
    folder: "workflows",
    entries: (_state, selection) =>
      selection === undefined
        ? {
            entries: [{ path: "Portrait.json", source: { text: '{\n  "3": {}\n}\n' } }],
            manifest: { count: 1 },
          }
        : { entries: [], manifest: { count: 0 } },
  });
  m.exporter("doc", {
    folder: "documents",
    entries: (_state, selection) =>
      selection === undefined
        ? {
            entries: [{ path: "Plot.md", source: { text: "Once upon a time" } }],
            manifest: { count: 1, links: 0 },
          }
        : { entries: [], manifest: { count: 0, links: 0 } },
  });
  m.exporter("char", {
    folder: "characters",
    entries: (_state, selection) =>
      selection === undefined
        ? {
            entries: [
              { path: "Mia/profile.md", source: { text: "# Mia\n" } },
              { path: "Mia/front/hero.png", source: { asset: hero } },
              { path: "Mia/raw.bin", source: { bytes: new Uint8Array([1, 2, 3]) } },
            ],
            manifest: { count: 1, references: 1 },
          }
        : { entries: [], manifest: { count: 0, references: 0 } },
  });
}

/** @returns every entry a generator gives. */
async function drain(entries: AsyncIterable<ZipEntry>): Promise<ZipEntry[]> {
  const all: ZipEntry[] = [];
  for await (const entry of entries) all.push(entry);
  return all;
}

describe("exportEntries", () => {
  it("writes every component's files and a manifest", async () => {
    const m = await mount('Story: "One"');
    const hero = m.assets.add(m.folder, "PNGDATA", { mime: "image/png", name: "hero.png" });
    fakeExporters(m, hero);
    const { archive, manifest } = await exportArchive(m);
    expect(archive.bad).toBeNull();
    expect(archive.names).toEqual([
      "assets/hero.png",
      "workflows/Portrait.json",
      "documents/Plot.md",
      "characters/Mia/profile.md",
      "characters/Mia/front/hero.png",
      "characters/Mia/raw.bin",
      "manifest.json",
    ]);
    expect(textOf(archive, "assets/hero.png")).toBe("PNGDATA");
    expect(textOf(archive, "characters/Mia/front/hero.png")).toBe("PNGDATA");
    expect([...(archive.files.get("characters/Mia/raw.bin") ?? [])]).toEqual([1, 2, 3]);
    expect(manifest).toEqual({
      format: "comfy-studio-export",
      version: 1,
      exported_at: "2026-03-04T05:06:07.000Z",
      project: { id: m.project, title: expect.any(String) },
      parts: {
        assets: { component: "asset", files: 1, count: 1, selected: null },
        workflows: { component: "workflow", files: 1, count: 1 },
        documents: { component: "doc", files: 1, count: 1, links: 0 },
        characters: { component: "char", files: 3, count: 1, references: 1 },
      },
      missing: [],
    });
  });

  it("reports an asset whose file is gone and goes on with the rest", async () => {
    const m = await mount();
    const hero = m.assets.add(m.folder, "PNGDATA", { mime: "image/png", name: "hero.png" });
    fakeExporters(m, hero);
    rmSync(join(m.folder, PROJECT_DIR, "assets", "objects", hero));
    const { archive, manifest } = await exportArchive(m);
    expect(archive.names).toContain("documents/Plot.md");
    expect(archive.names).not.toContain("assets/hero.png");
    expect(archive.bad).toBeNull();
    const missing = manifest.missing;
    expect(missing.map((each) => each.path)).toEqual([
      "assets/hero.png",
      "characters/Mia/front/hero.png",
    ]);
    expect(missing[0]?.reason).not.toBe("");
  });

  it("reports an asset the store does not have without writing an entry", async () => {
    const m = await mount();
    m.exporter("asset", {
      folder: "assets",
      entries: () => ({
        entries: [{ path: "ghost.png", source: { asset: brandString<AssetId>("f".repeat(64)) } }],
        manifest: { count: 1 },
      }),
    });
    const { archive, manifest } = await exportArchive(m);
    expect(archive.names).toEqual(["manifest.json"]);
    expect(manifest.missing).toEqual([
      { path: "assets/ghost.png", reason: "The asset store does not have the asset." },
    ]);
  });

  it("hands the selection to every exporter", async () => {
    const m = await mount();
    const hero = m.assets.add(m.folder, "PNGDATA", { mime: "image/png", name: "hero.png" });
    fakeExporters(m, hero);
    const { archive, manifest } = await exportArchive(m, { assets: [hero] });
    expect(archive.names).toEqual(["assets/hero.png", "manifest.json"]);
    expect(manifest.parts.assets).toEqual({
      component: "asset",
      files: 1,
      count: 1,
      selected: 1,
    });
  });

  it("names the part of an exporter that threw and exports the others", async () => {
    const m = await mount();
    m.exporter("asset", {
      folder: "assets",
      entries: () => {
        throw new Error("index unreadable");
      },
    });
    m.exporter("doc", {
      folder: "documents",
      entries: () => ({
        entries: [{ path: "a.md", source: { text: "A" } }],
        manifest: { count: 1 },
      }),
    });
    const { archive, manifest } = await exportArchive(m);
    expect(archive.names).toEqual(["documents/a.md", "manifest.json"]);
    expect(manifest.parts).toEqual({
      assets: { component: "asset", files: 0, error: "index unreadable" },
      documents: { component: "doc", files: 1, count: 1 },
    });
  });

  it("refuses an unknown project", async () => {
    const m = await mount();
    const entries = exportEntries(depsOf(m), brandString<ProjectId>("nope"), []);
    await expect(entries.next()).rejects.toMatchObject({ code: "unknown_project" });
  });

  it("keeps every entry below its folder and can be extracted, whatever the names are", async () => {
    for (const name of ["..", ".", "...", " . "]) {
      const m = await mount();
      const id = m.assets.add(m.folder, `data of ${name}`, { mime: "image/png", name });
      m.exporter("asset", {
        folder: "assets",
        entries: () => ({
          entries: [
            // What the asset exporter gives for an asset called `name`, and then one next to it.
            { path: name, source: { asset: id } },
            { path: `${name}/photo.png`, source: { asset: id } },
            { path: "photo.png", source: { asset: id } },
          ],
        }),
      });
      m.exporter("char", {
        folder: "characters",
        entries: () => ({
          entries: [
            { path: `${name}/profile.md`, source: { text: "# a\n" } },
            { path: `${name}/front/x.png`, source: { asset: id } },
          ],
        }),
      });
      const { archive } = await exportArchive(m);
      for (const entry of archive.names) {
        if (entry === "manifest.json") continue;
        expect(entry.split("/").length).toBeGreaterThanOrEqual(2);
        expect(entry.split("/").every((part) => part !== "" && part !== "." && part !== "..")).toBe(
          true,
        );
      }
      expect(archive.names.filter((entry) => entry.startsWith("assets/")).length).toBe(3);
      expect(archive.names.filter((entry) => entry.startsWith("characters/")).length).toBe(2);
      extractTo(archive, join(tempRoot(), "out"));
    }
  });

  it("tells apart a file and a folder of the same name, also when only the case differs", async () => {
    const m = await mount();
    const id = m.assets.add(m.folder, "DATA", { mime: "image/png", name: "a.png" });
    m.exporter("asset", {
      folder: "assets",
      entries: () => ({
        entries: [
          { path: "x", source: { asset: id } },
          { path: "x/y.png", source: { asset: id } },
          { path: "Shots/a.png", source: { asset: id } },
          { path: "shots/a.png", source: { asset: id } },
          { path: "SHOTS/b.png", source: { asset: id } },
          { path: "folder/in.png", source: { asset: id } },
          { path: "Folder", source: { asset: id } },
          { path: "folder/two.png", source: { asset: id } },
        ],
      }),
    });
    const { archive } = await exportArchive(m);
    expect(archive.names).toEqual([
      "assets/x",
      "assets/x (2)/y.png",
      "assets/Shots/a.png",
      "assets/Shots/a (2).png",
      "assets/Shots/b.png",
      "assets/folder/in.png",
      "assets/Folder (2)",
      "assets/folder/two.png",
      "manifest.json",
    ]);
    extractTo(archive, join(tempRoot(), "out"));
  });

  it("names missing files as the archive does, and the writer leaves those names as they are", async () => {
    const m = await mount();
    const one = m.assets.add(m.folder, "ONE", { mime: "image/png", name: "a.png" });
    const two = m.assets.add(m.folder, "TWO", { mime: "image/png", name: "b.png" });
    m.exporter("asset", {
      folder: "assets",
      entries: () => ({
        entries: [
          { path: "a.png", source: { asset: one } },
          { path: "A.png", source: { asset: two } },
          { path: "x", source: { asset: two } },
          { path: "x/y.png", source: { asset: one } },
        ],
      }),
    });
    rmSync(join(m.folder, PROJECT_DIR, "assets", "objects", one));
    rmSync(join(m.folder, PROJECT_DIR, "assets", "objects", two));
    const missing: MissingFile[] = [];
    const given = await drain(exportEntries(depsOf(m), m.project, missing));
    await collect(zipStream(given, { onMissing: collectMissing(missing) }));
    // The writer's own pass gives every entry the name it already has.
    const names = given.map((entry) => entry.name);
    const again = archiveNames();
    expect(names.map((name) => again(name))).toEqual(names);
    expect(names.slice(0, -1)).toEqual(missing.map((each) => each.path));
    expect(missing.map((each) => each.path)).toEqual([
      "assets/a.png",
      "assets/A (2).png",
      "assets/x",
      "assets/x (2)/y.png",
    ]);
  });
});

/** @returns the archive paths and what the archive holds of the given file names. */
async function backupOf(m: Mounted, entries?: ZipEntry[]) {
  const given = entries ?? (await drain(backupEntries(depsOf(m), m.project)));
  return readArchive(await collect(zipStream(given)));
}

describe("backupEntries", () => {
  it("holds the project folder as it is, without previews, partial uploads and temporary files", async () => {
    const m = await mount();
    const id = m.assets.add(m.folder, "PNGDATA", { mime: "image/png", name: "hero.png" });
    const dir = join(m.folder, PROJECT_DIR);
    mkdirSync(join(dir, "assets", "thumbs"), { recursive: true });
    writeFileSync(join(dir, "assets", "thumbs", `${id}.webp`), "thumb");
    writeFileSync(join(dir, "assets", "objects", `.${"1".repeat(36)}.partial`), "half");
    writeFileSync(join(dir, "line.json.tmp"), "tmp");
    symlinkSync("/etc/hostname", join(dir, "link.txt"));
    // The user's own files beside the folder are not part of the project's folder.
    writeFileSync(join(m.folder, "notes.txt"), "mine");
    const archive = await backupOf(m);
    expect(archive.bad).toBeNull();
    expect(archive.names).toEqual([
      "backup.json",
      ".comfy-studio/line.json",
      ".comfy-studio/records.jsonl",
      ".comfy-studio/assets/index.jsonl",
      `.comfy-studio/assets/objects/${id}`,
    ]);
    expect(textOf(archive, `.comfy-studio/assets/objects/${id}`)).toBe("PNGDATA");
    expect(textOf(archive, ".comfy-studio/records.jsonl")).toContain('"proj.create"');
    const info: unknown = JSON.parse(textOf(archive, "backup.json"));
    expect(info).toEqual({
      format: "comfy-studio-backup",
      version: 1,
      created_at: "2026-03-04T05:06:07.000Z",
      project: { id: m.project, title: expect.any(String) },
      restore: expect.stringContaining("Unzip this archive into an empty folder"),
    });
  });

  it("is the project again when it is unzipped into a folder and the folder is opened as a workspace", async () => {
    const m = await mount();
    const id = m.assets.add(m.folder, "PNGDATA", { mime: "image/png", name: "hero.png" });
    const before = m.csProject.getState(m.project);
    const archive = await backupOf(m);
    // What the archive's own instructions say: unzip into an empty folder, open it as a workspace.
    const restored = join(tempRoot(), "restored");
    for (const [name, data] of archive.files) {
      const path = join(restored, ...name.split("/"));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    const workspace = await m.services.workspaces.create(restored);
    const project = brandString<ProjectId>(workspace.id);
    expect(project).not.toBe(m.project);
    expect(m.csProject.listProjects().map((info) => info.id)).toContain(project);
    const after = m.csProject.getState(project);
    expect(after.head).toBe(before.head);
    expect(after.components).toEqual(before.components);
    expect(readFileSync(join(restored, PROJECT_DIR, "assets", "objects", id), "utf8")).toBe(
      "PNGDATA",
    );
  });

  it("fails instead of leaving out a log that is there and cannot be read", async () => {
    const m = await mount();
    // A directory where the records should be: there, and not readable as a file, whoever runs the test.
    const records = join(m.folder, PROJECT_DIR, "records.jsonl");
    rmSync(records);
    mkdirSync(records);
    await expect(collect(zipStream(backupEntries(depsOf(m), m.project)))).rejects.toThrow(
      /records\.jsonl is not a regular file/,
    );
  });

  it("cuts a log at its size when the walk reached it, so a later append is not in the archive", async () => {
    const m = await mount();
    const records = join(m.folder, PROJECT_DIR, "records.jsonl");
    const entries: ZipEntry[] = [];
    let before = -1;
    for await (const entry of backupEntries(depsOf(m), m.project)) {
      entries.push(entry);
      if (entry.name === ".comfy-studio/records.jsonl") {
        before = statSync(records).size;
        // A record arrives while the download is under way.
        appendFileSync(records, '{"appended":"later"}\n');
      }
    }
    expect(before).toBeGreaterThan(0);
    const archive = await backupOf(m, entries);
    const copy = archive.files.get(".comfy-studio/records.jsonl");
    expect(copy?.length).toBe(before);
    expect(copy?.toString("utf8").endsWith("\n")).toBe(true);
    expect(copy?.toString("utf8")).not.toContain("appended");
  });

  it("does not take a torn last line of a log", async () => {
    const m = await mount();
    const records = join(m.folder, PROJECT_DIR, "records.jsonl");
    const whole = statSync(records).size;
    appendFileSync(records, '{"torn":');
    const archive = await backupOf(m);
    expect(archive.files.get(".comfy-studio/records.jsonl")?.length).toBe(whole);
  });

  it("refuses a .comfy-studio that is a symbolic link", async () => {
    const m = await mount();
    const real = join(m.folder, "real-store");
    renameSync(join(m.folder, PROJECT_DIR), real);
    symlinkSync(real, join(m.folder, PROJECT_DIR));
    await expect(backupEntries(depsOf(m), m.project).next()).rejects.toBeInstanceOf(
      UnsafeFolderError,
    );
    await expect(checkBackupRoot(depsOf(m), m.project)).rejects.toMatchObject({
      code: "unsafe_folder",
    });
  });

  it("refuses a project that is gone with its records", async () => {
    const m = await mount();
    rmSync(join(m.folder, PROJECT_DIR), { recursive: true });
    await expect(backupEntries(depsOf(m), m.project).next()).rejects.toMatchObject({
      code: "unknown_project",
    });
  });
});

describe("lineBoundary", () => {
  it("finds the end of the last whole line, also across a read chunk", async () => {
    const m = await mount();
    const file = join(m.folder, "log.jsonl");
    const long = "x".repeat(200_000);
    writeFileSync(file, `a\n${long}\ntail`);
    expect(await lineBoundary(file, statSync(file).size)).toBe(2 + long.length + 1);
    expect(await lineBoundary(file, 1)).toBe(0);
    writeFileSync(file, "");
    expect(await lineBoundary(file, 0)).toBe(0);
  });
});
