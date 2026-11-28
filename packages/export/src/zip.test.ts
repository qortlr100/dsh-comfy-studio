import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collect, hasPython, readZip } from "./testing/read-zip.ts";
import type { ZipEntry } from "./types.ts";
import {
  archiveNames,
  dosDateTime,
  safeArchivePath,
  uniquePaths,
  zipStream,
  zipStreamWith,
  type ZipFileHandle,
} from "./zip.ts";

const MiB = 1024 * 1024;
const enc = new TextEncoder();
const bytesOf = (text: string): { bytes: Uint8Array } => ({ bytes: enc.encode(text) });

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cs-zip-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// --- real tools ---

const hasTool = (command: string, args: string[]): boolean =>
  spawnSync(command, args, { stdio: "ignore" }).status === 0;
const hasUnzip = hasTool("unzip", ["-v"]);

const PY_LIST = [
  "import sys, zipfile, json",
  "z = zipfile.ZipFile(sys.argv[1])",
  "infos = z.infolist()",
  'print(json.dumps({"names": [i.filename for i in infos], "sizes": [i.file_size for i in infos], "bad": z.testzip()}))',
].join("\n");

/** Reads the archive with unzip and Python `zipfile` when they are on the machine. */
function checkWithTools(
  name: string,
  buf: Buffer,
  expected: { names: string[]; sizes?: number[] },
): void {
  const path = join(dir, `${name}.zip`);
  writeFileSync(path, buf);
  if (hasUnzip) execFileSync("unzip", ["-tq", path], { stdio: "pipe" });
  if (hasPython) {
    const out = execFileSync("python3", ["-I", "-c", PY_LIST, path], {
      encoding: "utf8",
      maxBuffer: 64 * MiB,
    });
    const info: { names: string[]; sizes: number[]; bad: string | null } = JSON.parse(out);
    expect(info.bad).toBeNull();
    expect(info.names).toEqual(expected.names);
    if (expected.sizes) expect(info.sizes).toEqual(expected.sizes);
  }
}

function openFds(path: string): number {
  if (!existsSync("/proc/self/fd")) return 0;
  let count = 0;
  for (const fd of readdirSync("/proc/self/fd")) {
    try {
      if (readlinkSync(`/proc/self/fd/${fd}`) === path) count += 1;
    } catch {
      // the descriptor of the directory listing itself
    }
  }
  return count;
}

function fakeHandle(options: {
  size: number;
  read(call: number, buffer: Uint8Array): number;
  isFile?: boolean;
}): ZipFileHandle & { closed: number } {
  let call = 0;
  const handle = {
    closed: 0,
    stat: () => Promise.resolve({ size: options.size, isFile: () => options.isFile ?? true }),
    read: (buffer: Uint8Array) => {
      call += 1;
      try {
        return Promise.resolve({ bytesRead: options.read(call, buffer) });
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
    close: () => {
      handle.closed += 1;
      return Promise.resolve();
    },
  };
  return handle;
}

// --- the archive ---

describe("zipStream", () => {
  it("writes an empty archive", async () => {
    const buf = await collect(zipStream([]));
    expect(buf.length).toBe(22);
    expect(readZip(buf).entries).toEqual([]);
    checkWithTools("empty", buf, { names: [] });
  });

  it("writes one small bytes entry that plain readers accept", async () => {
    const buf = await collect(zipStream([{ name: "a/hello.txt", source: bytesOf("hello") }]));
    const { entries, zip64End } = readZip(buf);
    expect(zip64End).toBe(false);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.name).toBe("a/hello.txt");
    expect(entries[0]?.data.toString()).toBe("hello");
    expect(entries[0]?.zip64Local).toBe(false);
    expect(entries[0]?.zip64Central).toBe(false);
    checkWithTools("small", buf, { names: ["a/hello.txt"], sizes: [5] });
  });

  it("streams a file from disk in several chunks", async () => {
    const path = join(dir, "three.bin");
    const content = Buffer.alloc(3 * MiB, 0);
    for (let i = 0; i < content.length; i++) content[i] = (i * 31) & 0xff;
    writeFileSync(path, content);
    const chunks: number[] = [];
    const reader = zipStream([{ name: "three.bin", source: { file: path } }]).getReader();
    const parts: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value.length);
      parts.push(value);
    }
    expect(chunks.filter((n) => n === MiB)).toHaveLength(3);
    const buf = Buffer.concat(parts);
    expect(readZip(buf).entries[0]?.data.equals(content)).toBe(true);
    checkWithTools("three", buf, { names: ["three.bin"], sizes: [3 * MiB] });
  });

  it("reads only the head of a file with maxBytes, even when the file grows", async () => {
    const path = join(dir, "log.txt");
    writeFileSync(path, "a".repeat(1000));
    const reader = zipStream([
      { name: "log.txt", source: { file: path, maxBytes: 300 } },
    ]).getReader();
    const parts: Uint8Array[] = [];
    const first = await reader.read(); // the header: the file is open and measured
    parts.push(first.value ?? new Uint8Array());
    appendFileSync(path, "b".repeat(5000));
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    const entry = readZip(Buffer.concat(parts)).entries[0];
    expect(entry?.data.toString()).toBe("a".repeat(300));
  });

  it("does not read past the size a file had when it was opened", async () => {
    const path = join(dir, "grows.txt");
    writeFileSync(path, "x".repeat(100));
    const reader = zipStream([{ name: "grows.txt", source: { file: path } }]).getReader();
    const parts: Uint8Array[] = [(await reader.read()).value ?? new Uint8Array()];
    appendFileSync(path, "y".repeat(100));
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    expect(readZip(Buffer.concat(parts)).entries[0]?.data.toString()).toBe("x".repeat(100));
  });

  it("keeps UTF-8 names (Korean, emoji) and Python reads them back", async () => {
    const names = ["한글/이름 🎬.txt", "emoji-😀.png", "plain.txt"];
    const buf = await collect(zipStream(names.map((name) => ({ name, source: bytesOf(name) }))));
    expect(readZip(buf).entries.map((e) => e.name)).toEqual(names);
    checkWithTools("utf8", buf, { names });
  });

  it("writes 70,000 entries with a ZIP64 end record", async () => {
    const count = 70_000;
    function* many(): Generator<ZipEntry> {
      for (let i = 0; i < count; i++) {
        yield { name: `d${i % 7}/f${i}`, source: { bytes: new Uint8Array([i & 0xff]) } };
      }
    }
    const buf = await collect(zipStream(many()));
    const { entries, zip64End } = readZip(buf);
    expect(zip64End).toBe(true);
    expect(entries).toHaveLength(count);
    expect(entries[69_999]?.name).toBe("d6/f69999");
    if (hasPython) {
      const path = join(dir, "many.zip");
      writeFileSync(path, buf);
      const out = execFileSync(
        "python3",
        [
          "-I",
          "-c",
          "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(len(z.infolist()), z.testzip())",
          path,
        ],
        { encoding: "utf8" },
      );
      expect(out.trim()).toBe(`${count} None`);
    }
    if (hasUnzip) execFileSync("unzip", ["-tq", join(dir, "many.zip")], { stdio: "pipe" });
  }, 60_000);

  it("uses ZIP64 for big entries, big offsets and many entries when the limits are low", async () => {
    // Sizes below 100 are "small"; an offset of 100 or more is "big"; three entries make the count "big".
    const stream = zipStreamWith({ limit32: 100, limit16: 3 });
    const big = "B".repeat(150);
    const buf = await collect(
      stream([
        { name: "small-first.txt", source: bytesOf("ab") },
        { name: "big.txt", source: bytesOf(big) },
        { name: "small-late.txt", source: bytesOf("cd") },
      ]),
    );
    const { entries, zip64End } = readZip(buf);
    expect(zip64End).toBe(true);
    expect(entries.map((e) => [e.name, e.data.toString()])).toEqual([
      ["small-first.txt", "ab"],
      ["big.txt", big],
      ["small-late.txt", "cd"],
    ]);
    expect(entries.map((e) => e.zip64Local)).toEqual([false, true, false]);
    // The first entry is at offset 0 and small: no extra field. The others carry their offsets or sizes.
    expect(entries.map((e) => e.zip64Central)).toEqual([false, true, true]);
    // A record with a ZIP64 extra field, also one that has it for the offset only, needs version 4.5.
    expect(entries.map((e) => e.versionNeeded)).toEqual([20, 45, 45]);
    checkWithTools("zip64-low", buf, {
      names: ["small-first.txt", "big.txt", "small-late.txt"],
      sizes: [2, 150, 2],
    });
  });

  it("uses ZIP64 for a big file entry and a big central directory", async () => {
    const path = join(dir, "sixty.bin");
    writeFileSync(path, Buffer.alloc(60, 9));
    const buf = await collect(
      zipStreamWith({ limit32: 50 })([{ name: "sixty.bin", source: { file: path } }]),
    );
    const { entries, zip64End } = readZip(buf);
    expect(zip64End).toBe(true); // the central directory is 46 + 9 + 28 bytes at offset 60 + header + descriptor
    expect(entries[0]?.zip64Local).toBe(true);
    expect(entries[0]?.data.length).toBe(60);
    checkWithTools("zip64-file", buf, { names: ["sixty.bin"], sizes: [60] });
  });

  describe("missing and unreadable files", () => {
    it("leaves out a file that cannot be opened and goes on, when onMissing is given", async () => {
      const seen: string[] = [];
      const buf = await collect(
        zipStream(
          [
            { name: "a.txt", source: bytesOf("a") },
            { name: "gone.txt", source: { file: join(dir, "no-such-file") } },
            { name: "b.txt", source: bytesOf("b") },
          ],
          { onMissing: (entry) => seen.push(entry.name) },
        ),
      );
      expect(seen).toEqual(["gone.txt"]);
      expect(readZip(buf).entries.map((e) => e.name)).toEqual(["a.txt", "b.txt"]);
      checkWithTools("missing", buf, { names: ["a.txt", "b.txt"] });
    });

    it("errors the stream for a missing file without onMissing", async () => {
      await expect(
        collect(zipStream([{ name: "gone.txt", source: { file: join(dir, "no-such-file") } }])),
      ).rejects.toThrow(/ENOENT/);
    });

    it("treats a directory as a file that cannot be read", async () => {
      const folder = join(dir, "folder");
      mkdirSync(folder, { recursive: true });
      const seen: unknown[] = [];
      const buf = await collect(
        zipStream([{ name: "folder", source: { file: folder } }], {
          onMissing: (_entry, error) => seen.push(error),
        }),
      );
      expect(seen).toHaveLength(1);
      expect(readZip(buf).entries).toEqual([]);
      await expect(
        collect(zipStream([{ name: "folder", source: { file: folder } }])),
      ).rejects.toThrow();
    });

    it("finishes an entry that fails mid-read with what was read and reports it", async () => {
      const handle = fakeHandle({
        size: 2.5 * MiB,
        read: (call, buffer) => {
          if (call === 2) throw new Error("disk error");
          buffer.fill(7);
          return buffer.length;
        },
      });
      const seen: unknown[] = [];
      const stream = zipStreamWith({ openFile: () => Promise.resolve(handle) });
      const buf = await collect(
        stream(
          [
            { name: "broken.bin", source: { file: "x" } },
            { name: "after.txt", source: bytesOf("ok") },
          ],
          { onMissing: (_entry, error) => seen.push(error) },
        ),
      );
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ message: "disk error" });
      const { entries } = readZip(buf);
      expect(entries.map((e) => e.name)).toEqual(["broken.bin", "after.txt"]);
      expect(entries[0]?.data.equals(Buffer.alloc(MiB, 7))).toBe(true);
      expect(handle.closed).toBe(1);
      checkWithTools("midread", buf, { names: ["broken.bin", "after.txt"], sizes: [MiB, 2] });
    });

    it("errors the stream when a file ends before its size without onMissing, and reports it with", async () => {
      // Cut short after it was opened: the reads give one chunk and then nothing.
      const cutShort = (): ReturnType<typeof fakeHandle> =>
        fakeHandle({
          size: 2 * MiB,
          read: (call, buffer) => {
            if (call === 2) return 0;
            buffer.fill(5);
            return buffer.length;
          },
        });
      const strict = cutShort();
      await expect(
        collect(
          zipStreamWith({ openFile: () => Promise.resolve(strict) })([
            { name: "records.jsonl", source: { file: "x" } },
          ]),
        ),
      ).rejects.toThrow(/shorter than it was/);
      expect(strict.closed).toBe(1);

      const lenient = cutShort();
      const seen: unknown[] = [];
      const buf = await collect(
        zipStreamWith({ openFile: () => Promise.resolve(lenient) })(
          [{ name: "hero.png", source: { file: "x" } }],
          { onMissing: (_entry, error) => seen.push(error) },
        ),
      );
      expect(seen).toHaveLength(1);
      expect(readZip(buf).entries[0]?.data.length).toBe(MiB);
      expect(lenient.closed).toBe(1);
    });

    it("errors the stream and closes the file when a read fails without onMissing", async () => {
      const handle = fakeHandle({
        size: 100,
        read: () => {
          throw new Error("disk error");
        },
      });
      const stream = zipStreamWith({ openFile: () => Promise.resolve(handle) });
      await expect(collect(stream([{ name: "x", source: { file: "x" } }]))).rejects.toThrow(
        "disk error",
      );
      expect(handle.closed).toBe(1);
    });

    it("reports a file that ended early and keeps the archive valid", async () => {
      const handle = fakeHandle({ size: 100, read: () => 0 });
      const seen: unknown[] = [];
      const buf = await collect(
        zipStreamWith({ openFile: () => Promise.resolve(handle) })(
          [{ name: "short", source: { file: "x" } }],
          { onMissing: (_entry, error) => seen.push(error) },
        ),
      );
      expect(seen).toHaveLength(1);
      expect(readZip(buf).entries[0]?.data.length).toBe(0);
    });
  });

  describe("abort and cancel", () => {
    it("errors with the reason and closes the open file when the signal aborts mid-file", async () => {
      const path = join(dir, "abort.bin");
      writeFileSync(path, Buffer.alloc(3 * MiB, 1));
      const controller = new AbortController();
      let returned = false;
      async function* entries(): AsyncGenerator<ZipEntry> {
        try {
          yield { name: "abort.bin", source: { file: path } };
          yield { name: "never.txt", source: bytesOf("never") };
        } finally {
          returned = true;
        }
      }
      const before = openFds(path);
      const reader = zipStream(entries(), { signal: controller.signal }).getReader();
      await reader.read(); // header
      await reader.read(); // first MiB
      expect(openFds(path)).toBe(before + 1);
      const reason = new Error("stop");
      controller.abort(reason);
      await expect(reader.read()).rejects.toBe(reason);
      await sleep(20);
      expect(openFds(path)).toBe(before);
      expect(returned).toBe(true);
    });

    it("errors at once for a signal that is already aborted", async () => {
      const controller = new AbortController();
      controller.abort(new Error("early"));
      let pulled = 0;
      function* entries(): Generator<ZipEntry> {
        pulled += 1;
        yield { name: "a", source: bytesOf("a") };
      }
      await expect(collect(zipStream(entries(), { signal: controller.signal }))).rejects.toThrow(
        "early",
      );
      expect(pulled).toBe(0);
    });

    it("closes the file, stops pulling and ends the iterator when the reader cancels", async () => {
      const path = join(dir, "cancel.bin");
      writeFileSync(path, Buffer.alloc(3 * MiB, 2));
      let pulled = 0;
      let returned = false;
      async function* entries(): AsyncGenerator<ZipEntry> {
        try {
          for (let i = 0; i < 5; i++) {
            pulled += 1;
            yield { name: `f${i}`, source: { file: path } };
          }
        } finally {
          returned = true;
        }
      }
      const before = openFds(path);
      const reader = zipStream(entries()).getReader();
      await reader.read();
      await reader.read();
      await reader.cancel();
      expect(openFds(path)).toBe(before);
      expect(returned).toBe(true);
      expect(pulled).toBe(1);
    });
  });

  it("takes an entry only when the consumer has read what came before", async () => {
    let pulled = 0;
    async function* entries(): AsyncGenerator<ZipEntry> {
      for (let i = 0; i < 4; i++) {
        pulled += 1;
        yield { name: `f${i}`, source: bytesOf(`data ${i}`) };
      }
    }
    const reader = zipStream(entries()).getReader();
    await sleep(20);
    expect(pulled).toBe(0);
    await reader.read(); // entry 0: a small entry is one chunk (header, data, descriptor)
    await sleep(20);
    expect(pulled).toBe(1);
    await reader.read(); // entry 1
    await sleep(20);
    expect(pulled).toBe(2);
  });

  it("lets a late entry depend on what happened earlier", async () => {
    const lost: string[] = [];
    async function* entries(): AsyncGenerator<ZipEntry> {
      yield { name: "gone", source: { file: join(dir, "no-such-file") } };
      yield { name: "manifest.json", source: bytesOf(JSON.stringify({ missing: lost })) };
    }
    const buf = await collect(zipStream(entries(), { onMissing: (e) => lost.push(e.name) }));
    const entry = readZip(buf).entries[0];
    expect(entry?.name).toBe("manifest.json");
    expect(entry?.data.toString()).toBe('{"missing":["gone"]}');
  });

  it("names equal paths apart as archiveNames tells", async () => {
    const given = ["A/Photo.PNG", "a/photo.png", "a/photo.png", "x\\y", "/a/../Photo.png"];
    const buf = await collect(zipStream(given.map((name) => ({ name, source: bytesOf("x") }))));
    const written = readZip(buf).entries.map((e) => e.name);
    const names = archiveNames();
    expect(given.map((n) => names(n))).toEqual(written);
    expect(written).toEqual([
      "A/Photo.PNG",
      "A/photo (2).png",
      "A/photo (3).png",
      "x_y",
      "A/Photo (4).png",
    ]);
  });
});

describe("dosDateTime", () => {
  it("encodes local time with a two-second step", () => {
    expect(dosDateTime(new Date(2024, 4, 17, 13, 45, 31))).toEqual({
      time: (13 << 11) | (45 << 5) | 15,
      date: (44 << 9) | (5 << 5) | 17,
    });
  });
  it("clamps to 1980 and 2107", () => {
    expect(dosDateTime(new Date(1970, 0, 1))).toEqual({ time: 0, date: (1 << 5) | 1 });
    expect(dosDateTime(new Date(2200, 5, 1))).toEqual({
      time: (23 << 11) | (59 << 5) | 29,
      date: (127 << 9) | (12 << 5) | 31,
    });
  });
  it("is written into the archive", async () => {
    const buf = await collect(
      zipStream([
        { name: "old", source: bytesOf("o"), modified: new Date(1970, 0, 1) },
        { name: "now", source: bytesOf("n"), modified: new Date(2020, 1, 29, 10, 20, 30) },
      ]),
    );
    const { entries } = readZip(buf);
    expect(entries[0]).toMatchObject({ time: 0, date: (1 << 5) | 1 });
    expect(entries[1]).toMatchObject({
      time: (10 << 11) | (20 << 5) | 15,
      date: (40 << 9) | (2 << 5) | 29,
    });
  });
});

describe("safeArchivePath", () => {
  const cases: [string, string, string][] = [
    ["a plain path stays", "docs/a b/c.txt", "docs/a b/c.txt"],
    ["a leading slash goes", "/etc/passwd", "etc/passwd"],
    ["empty parts go", "a//b///c", "a/b/c"],
    ["dot parts go", "a/./b/../c", "a/b/c"],
    ["a path of dots is nothing", "../..", "_"],
    ["a backslash is not a separator", "a\\b\\c.txt", "a_b_c.txt"],
    ["a Windows drive does not survive", "C:\\Windows\\x", "C__Windows_x"],
    ["a drive with slashes does not survive", "C:/x", "C_/x"],
    ["C0 controls", "a/b\u0000c\u0007d\u001fe", "a/b_c_d_e"],
    ["DEL and C1 controls", "a\u007fb\u0085c\u009fd", "a_b_c_d"],
    ["characters Windows refuses", 'a<b>c:d"e|f?g*h', "a_b_c_d_e_f_g_h"],
    ["trailing dots and spaces", "dir. /file. . ", "dir/file"],
    ["a reserved name", "CON", "_CON"],
    ["a reserved name with an extension", "nul.txt", "_nul.txt"],
    ["a reserved name in a folder", "a/com1.tar.gz/LPT9", "a/_com1.tar.gz/_LPT9"],
    ["a reserved name with a trailing space", "nul .", "_nul"],
    [
      "names that only start like reserved ones",
      "console/com10/auxiliary",
      "console/com10/auxiliary",
    ],
    ["nothing at all", "", "_"],
    ["only a slash", "/", "_"],
    ["NFC", "e\u0301.txt", "\u00e9.txt"],
    ["a dot file", ".gitignore", ".gitignore"],
  ];
  it.each(cases)("%s", (_title, input, expected) => {
    expect(safeArchivePath(input)).toBe(expected);
  });

  it("cuts a part to 200 UTF-8 bytes without splitting a code point", () => {
    const korean = safeArchivePath("가".repeat(100));
    expect(enc.encode(korean).length).toBeLessThanOrEqual(200);
    expect(korean).toBe("가".repeat(66));
    const emoji = safeArchivePath("😀".repeat(80));
    expect(emoji).toBe("😀".repeat(50));
    expect(emoji.includes("\ufffd")).toBe(false);
  });

  it("keeps the extension of the last part when it cuts", () => {
    const last = safeArchivePath(`${"가".repeat(100)}.txt`);
    expect(last.endsWith(".txt")).toBe(true);
    expect(enc.encode(last).length).toBeLessThanOrEqual(200);
    const folder = safeArchivePath(`${"a".repeat(300)}.d/x.txt`);
    expect(folder.split("/")[0]).toBe("a".repeat(200));
    expect(folder.split("/")[1]).toBe("x.txt");
  });
});

describe("uniquePaths", () => {
  it("adds (2), (3) before the extension of the last part, case-insensitively", () => {
    const unique = uniquePaths();
    expect(unique("a/Photo.png")).toBe("a/Photo.png");
    expect(unique("a/photo.PNG")).toBe("a/photo (2).PNG");
    // A directory that differs only in case is the first spelling.
    expect(unique("A/PHOTO.png")).toBe("a/PHOTO (3).png");
    expect(unique("dir.d/file")).toBe("dir.d/file");
    expect(unique("dir.d/file")).toBe("dir.d/file (2)");
    expect(unique("a.tar.gz")).toBe("a.tar.gz");
    expect(unique("a.tar.gz")).toBe("a.tar (2).gz");
  });
  it("does not hand out a name that is taken by a real file", () => {
    const unique = uniquePaths();
    expect(unique("x (2).txt")).toBe("x (2).txt");
    expect(unique("x.txt")).toBe("x.txt");
    expect(unique("x.txt")).toBe("x (3).txt");
  });
  it("renames a file that is an earlier directory, and a directory that is an earlier file", () => {
    const unique = uniquePaths();
    expect(unique("x/y.png")).toBe("x/y.png");
    expect(unique("x")).toBe("x (2)");
    expect(unique("X")).toBe("X (3)");
    expect(unique("f")).toBe("f");
    expect(unique("f/y.png")).toBe("f (2)/y.png");
    // Every later entry under that directory lands in the renamed one.
    expect(unique("f/z.png")).toBe("f (2)/z.png");
    expect(unique("F/z.png")).toBe("f (2)/z (2).png");
    expect(unique("f/deep/a.txt")).toBe("f (2)/deep/a.txt");
  });
  it("keeps a renamed directory apart from a directory that has that name already or asks for it later", () => {
    // Asked later: the real `Shots (2)` does not join the `Shots` that was renamed to it.
    const later = uniquePaths();
    expect(later("assets/Shots")).toBe("assets/Shots");
    expect(later("assets/Shots/one.png")).toBe("assets/Shots (2)/one.png");
    expect(later("assets/Shots (2)/two.png")).toBe("assets/Shots (2) (2)/two.png");
    expect(later("assets/shots (2)/three.png")).toBe("assets/Shots (2) (2)/three.png");
    expect(later("assets/Shots/four.png")).toBe("assets/Shots (2)/four.png");
    // There already: the rename steps past it.
    const earlier = uniquePaths();
    expect(earlier("assets/Shots (2)/two.png")).toBe("assets/Shots (2)/two.png");
    expect(earlier("assets/Shots")).toBe("assets/Shots");
    expect(earlier("assets/Shots/one.png")).toBe("assets/Shots (3)/one.png");
    expect(earlier("assets/Shots (2)/five.png")).toBe("assets/Shots (2)/five.png");
    // A second pass over these names changes nothing.
    const again = uniquePaths();
    for (const name of [
      "assets/Shots",
      "assets/Shots (2)/one.png",
      "assets/Shots (2) (2)/two.png",
      "assets/Shots (2) (2)/three.png",
      "assets/Shots (2)/four.png",
    ]) {
      expect(again(name)).toBe(name);
    }
  });

  it("makes directories that differ in case one directory", () => {
    const unique = uniquePaths();
    expect(unique("Shots/a.png")).toBe("Shots/a.png");
    expect(unique("shots/b.png")).toBe("Shots/b.png");
    expect(unique("SHOTS/A.png")).toBe("Shots/A (2).png");
    expect(unique("Shots/Sub/c")).toBe("Shots/Sub/c");
    expect(unique("shots/sub/C")).toBe("Shots/Sub/C (2)");
  });
  it("keeps a numbered name within 200 bytes", () => {
    const unique = uniquePaths();
    const long = `${"a".repeat(196)}.txt`;
    expect(unique(long)).toBe(long);
    const second = unique(long);
    expect(second).toBe(`${"a".repeat(192)} (2).txt`);
    expect(enc.encode(second).length).toBeLessThanOrEqual(200);
    const folder = "d".repeat(200);
    unique(folder);
    const moved = unique(`${folder}/f`);
    expect(moved).toBe(`${"d".repeat(196)} (2)/f`);
  });
  it("is unchanged by a second pass over its own output", () => {
    const names = [
      "x",
      "x/y.png",
      "X/Y.png",
      "x/y.png",
      "Shots/a",
      "shots/a",
      "f/a",
      "f",
      "f (2)",
      "f (2)/q",
    ];
    const first = archiveNames();
    const final = names.map((name) => first(name));
    const second = archiveNames();
    expect(final.map((name) => second(name))).toEqual(final);
    expect(new Set(final.map((name) => name.toLowerCase())).size).toBe(final.length);
  });
});

describe("symbolic links", () => {
  it("does not follow a link: the file counts as one that cannot be opened", async () => {
    const target = join(dir, "link-target.txt");
    const link = join(dir, "link.txt");
    writeFileSync(target, "secret");
    symlinkSync(target, link);
    const missing: string[] = [];
    const buf = await collect(
      zipStream([{ name: "link.txt", source: { file: link } }], {
        onMissing: (entry) => {
          missing.push(entry.name);
        },
      }),
    );
    expect(missing).toEqual(["link.txt"]);
    expect(readZip(buf).entries).toEqual([]);
    await expect(
      collect(zipStream([{ name: "link.txt", source: { file: link } }])),
    ).rejects.toThrow();
  });
});
