/**
 * Read an archive in a test. {@link readZip} is a small reader of our own that follows the central directory and
 * checks every CRC and the local headers; it needs nothing installed. When Python is on the machine,
 * {@link readArchive} also lets `zipfile` read the archive and compares what it sees (an independent reader).
 *
 * @module @cs/export/testing/read-zip
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32 } from "node:zlib";
import { expect } from "vitest";
import { tempRoot } from "@cs/project/testing/support";

/** One entry as {@link readZip} reads it. */
export interface ReadEntry {
  name: string;
  data: Buffer;
  time: number;
  date: number;
  /** The local header has a ZIP64 extra field (the descriptor then has 8-byte sizes). */
  zip64Local: boolean;
  /** The central record has a ZIP64 extra field. */
  zip64Central: boolean;
  /** The "version needed to extract" of the central record. */
  versionNeeded: number;
}

/**
 * @param buf - an archive.
 * @returns its entries, read through the central directory; throws (a failed expectation) for a CRC, a size, a local
 *   header or a data descriptor that does not match.
 */
export function readZip(buf: Buffer): { entries: ReadEntry[]; zip64End: boolean } {
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  let zip64End = false;
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    zip64End = true;
    expect(buf.readUInt32LE(eocd - 20)).toBe(0x07064b50);
    const at = Number(buf.readBigUInt64LE(eocd - 20 + 8));
    expect(at).toBe(eocd - 20 - 56);
    expect(buf.readUInt32LE(at)).toBe(0x06064b50);
    count = Number(buf.readBigUInt64LE(at + 32));
    cdSize = Number(buf.readBigUInt64LE(at + 40));
    cdOffset = Number(buf.readBigUInt64LE(at + 48));
  }
  expect(cdOffset + cdSize + (zip64End ? 76 : 0)).toBe(eocd);
  const entries: ReadEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(pos)).toBe(0x02014b50);
    const versionNeeded = buf.readUInt16LE(pos + 6);
    expect(buf.readUInt16LE(pos + 8) & 0x0808).toBe(0x0808);
    expect(buf.readUInt16LE(pos + 10)).toBe(0);
    const time = buf.readUInt16LE(pos + 12);
    const date = buf.readUInt16LE(pos + 14);
    const crc = buf.readUInt32LE(pos + 16);
    let csize = buf.readUInt32LE(pos + 20);
    let usize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    let offset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    let zip64Central = false;
    let x = pos + 46 + nameLen;
    const extraEnd = x + extraLen;
    while (x < extraEnd) {
      const id = buf.readUInt16LE(x);
      const size = buf.readUInt16LE(x + 2);
      if (id === 1) {
        zip64Central = true;
        let y = x + 4;
        if (usize === 0xffffffff) {
          usize = Number(buf.readBigUInt64LE(y));
          y += 8;
        }
        if (csize === 0xffffffff) {
          csize = Number(buf.readBigUInt64LE(y));
          y += 8;
        }
        if (offset === 0xffffffff) {
          offset = Number(buf.readBigUInt64LE(y));
          y += 8;
        }
        expect(y).toBe(x + 4 + size);
      }
      x += 4 + size;
    }
    pos = extraEnd + commentLen;

    expect(buf.readUInt32LE(offset)).toBe(0x04034b50);
    expect(buf.readUInt16LE(offset + 6) & 0x0808).toBe(0x0808);
    expect(buf.toString("utf8", offset + 30, offset + 30 + buf.readUInt16LE(offset + 26))).toBe(
      name,
    );
    const localExtra = buf.readUInt16LE(offset + 28);
    const start = offset + 30 + nameLen + localExtra;
    const data = buf.subarray(start, start + csize);
    expect(csize).toBe(usize);
    expect(crc32(data)).toBe(crc);
    const zip64Local = localExtra > 0;
    let d = start + csize;
    expect(buf.readUInt32LE(d)).toBe(0x08074b50);
    expect(buf.readUInt32LE(d + 4)).toBe(crc);
    if (zip64Local) {
      expect(Number(buf.readBigUInt64LE(d + 8))).toBe(csize);
      expect(Number(buf.readBigUInt64LE(d + 16))).toBe(usize);
      d += 24;
    } else {
      expect(buf.readUInt32LE(d + 8)).toBe(csize);
      expect(buf.readUInt32LE(d + 12)).toBe(usize);
      d += 16;
    }
    entries.push({ name, data, time, date, zip64Local, zip64Central, versionNeeded });
  }
  expect(pos).toBe(cdOffset + cdSize);
  return { entries, zip64End };
}

/** Whether `python3` runs on this machine. */
export const hasPython = spawnSync("python3", ["-c", "pass"], { stdio: "ignore" }).status === 0;

const SCRIPT = [
  "import sys, zipfile, json",
  "z = zipfile.ZipFile(sys.argv[1])",
  'print(json.dumps({"names": [i.filename for i in z.infolist()], "sizes": [i.file_size for i in z.infolist()], "bad": z.testzip()}))',
].join("\n");

/** An archive as a test sees it. */
export interface ReadArchive {
  /** The entry names, in archive order. */
  names: string[];
  /** Name → content. */
  files: Map<string, Buffer>;
  /** The first entry whose CRC does not match, or null. {@link readZip} fails on a bad CRC, so this is always null. */
  bad: string | null;
}

/**
 * @param stream - an archive stream.
 * @returns all its bytes.
 */
export async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * @param bytes - an archive.
 * @returns what {@link readZip} reads from it; with Python installed, `zipfile` must read the same names and sizes and
 *   find no bad CRC.
 */
export function readArchive(bytes: Buffer): ReadArchive {
  const { entries } = readZip(bytes);
  if (hasPython) {
    const path = join(tempRoot(), "archive.zip");
    writeFileSync(path, bytes);
    const out = execFileSync("python3", ["-I", "-c", SCRIPT, path], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const seen: { names: string[]; sizes: number[]; bad: string | null } = JSON.parse(
      out.toString("utf8"),
    );
    expect(seen.bad).toBeNull();
    expect(seen.names).toEqual(entries.map((entry) => entry.name));
    expect(seen.sizes).toEqual(entries.map((entry) => entry.data.length));
  }
  return {
    names: entries.map((entry) => entry.name),
    files: new Map(entries.map((entry) => [entry.name, entry.data])),
    bad: null,
  };
}

/**
 * Write an archive's files into a folder as an extractor does.
 * @param archive - a read archive.
 * @param folder - the folder; made when missing.
 * @throws Error when two entries clash on a case-insensitive file system (a file against a file or a directory,
 *   compared without case), and the failure the real file system reports for a file against a directory.
 */
export function extractTo(archive: ReadArchive, folder: string): void {
  const files = new Set<string>();
  const dirs = new Set<string>();
  for (const name of archive.names) {
    const parts = name.toLowerCase().split("/");
    const whole = parts.join("/");
    if (files.has(whole) || dirs.has(whole)) throw new Error(`clash: ${name}`);
    for (let n = 1; n < parts.length; n += 1) {
      const prefix = parts.slice(0, n).join("/");
      if (files.has(prefix)) throw new Error(`clash: ${name}`);
      dirs.add(prefix);
    }
    files.add(whole);
  }
  for (const [name, data] of archive.files) {
    const path = join(folder, ...name.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: "wx" });
  }
}

/**
 * @param archive - a read archive.
 * @param name - an entry name.
 * @returns its content as UTF-8 text.
 * @throws Error when the archive has no such entry.
 */
export function textOf(archive: ReadArchive, name: string): string {
  const found = archive.files.get(name);
  if (found === undefined) throw new Error(`no entry ${name} in ${archive.names.join(", ")}`);
  return found.toString("utf8");
}
