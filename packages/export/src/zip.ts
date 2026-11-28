/**
 * A streaming ZIP writer without dependencies, written from the format's specification (PKWARE APPNOTE 6.3.x).
 *
 * Choices:
 *
 * - Entries are stored (method 0). Each has a local header with bit 3 (data descriptor) and bit 11 (UTF-8 names), the
 *   data, and a data descriptor with the signature. The central directory and the end record come last.
 * - The size of an entry is known before its header is written (bytes: the length; a file: its size at the moment it
 *   is opened, capped by `maxBytes`, and never read past that). So ZIP64 is decided per entry up front: an entry of
 *   4 GiB - 1 or more gets a ZIP64 extra field in its local header (sizes 0xFFFFFFFF in the header, zeros in the
 *   extra) and an 8-byte-size data descriptor, as APPNOTE 4.3.9.2 prescribes for an entry that has the extra field.
 *   Smaller entries have no extra field and a 4-byte-size descriptor. Readers that use the central directory
 *   (Python `zipfile`, Info-ZIP `unzip`, the test reader) accept both; the plainest readers never see ZIP64 in a small
 *   archive. A file that is shorter at the end than at the start is written as what was read (its real size and CRC).
 * - The central record gets a ZIP64 extra field for a size or an offset that does not fit 32 bits. The end of the
 *   archive gets the ZIP64 end record and locator when the entry count reaches 65,535 or the central directory's
 *   size or offset reaches 4 GiB - 1.
 * - The writer is pull-based: one chunk per pull, a new entry is taken from the iterable only when the reader has
 *   taken everything before it.
 *
 * @module @cs/export/zip
 */

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { crc32 } from "node:zlib";
import type { ZipEntry, ZipOptions, ZipStream } from "./types.ts";

const READ_CHUNK = 1024 * 1024;
const MAX_U32 = 0xffffffff;
const MAX_U16 = 0xffff;
const MAX_NAME_BYTES = 200;
const encoder = new TextEncoder();

/** What the writer needs of an open file. `node:fs/promises` `FileHandle` fits. */
export interface ZipFileHandle {
  stat(): Promise<{ size: number; isFile(): boolean }>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

/** Knobs for tests. The defaults are the format's real limits. */
export interface ZipInternals {
  /** A 32-bit field at or above this needs ZIP64. Default `0xFFFFFFFF`. */
  limit32?: number;
  /** An entry count at or above this needs ZIP64. Default `0xFFFF`. */
  limit16?: number;
  /** Opens a file for reading. Default: `fs.promises.open`. */
  openFile?: (path: string) => Promise<ZipFileHandle>;
}

// --- names ---

// Control characters (C0, DEL, C1), characters Windows refuses, and the backslash.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f<>:"|?*\\]/g;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** Cuts `text` to at most `bytes` UTF-8 bytes without splitting a code point. */
function cutBytes(text: string, bytes: number): string {
  let used = 0;
  let out = "";
  for (const char of text) {
    const size = utf8Length(char);
    if (used + size > bytes) break;
    used += size;
    out += char;
  }
  return out;
}

function trimEnd(text: string): string {
  return text.replace(/[. ]+$/, "");
}

/** Splits the last `.` of a file name off, unless it starts the name. */
function splitExtension(part: string): { stem: string; ext: string } {
  const dot = part.lastIndexOf(".");
  return dot > 0 ? { stem: part.slice(0, dot), ext: part.slice(dot) } : { stem: part, ext: "" };
}

function safePart(part: string, last: boolean): string {
  let clean = trimEnd(part.replace(UNSAFE_CHARS, "_"));
  if (clean === "") return "";
  const base = clean.slice(0, clean.indexOf(".") === -1 ? undefined : clean.indexOf("."));
  if (RESERVED_NAME.test(trimEnd(base))) clean = `_${clean}`;
  if (utf8Length(clean) > MAX_NAME_BYTES) {
    const { stem, ext } = last ? splitExtension(clean) : { stem: clean, ext: "" };
    // An absurdly long extension is not worth keeping.
    const keep = utf8Length(ext) <= 20 ? ext : "";
    const cut = trimEnd(cutBytes(stem, MAX_NAME_BYTES - utf8Length(keep)));
    clean = (cut === "" ? "_" : cut) + keep;
  }
  return clean;
}

/**
 * Makes one path safe for every extractor. `/` is the only separator (a backslash becomes `_`); empty, `.` and `..`
 * parts are dropped, so a leading `/` and a drive letter's colon cannot survive; control characters and
 * `< > : " | ? *` become `_`; trailing dots and spaces of a part are trimmed; reserved Windows device names get a
 * `_` prefix; a part is cut to 200 UTF-8 bytes (the last part keeps its extension); the result is NFC. An empty
 * result is `_`.
 */
export function safeArchivePath(name: string): string {
  const parts = name.normalize("NFC").split("/");
  const out: string[] = [];
  parts.forEach((part, index) => {
    const clean = safePart(part, index === parts.length - 1);
    if (clean !== "" && clean !== "." && clean !== "..") out.push(clean);
  });
  return out.length === 0 ? "_" : out.join("/");
}

/**
 * @param part - one path part.
 * @param n - the number of the copy.
 * @param file - whether it is the last part (a file name keeps its extension).
 * @returns the part with ` (n)` before the extension, cut to {@link MAX_NAME_BYTES} bytes by its stem.
 */
function numbered(part: string, n: number, file: boolean): string {
  const { stem, ext } = file ? splitExtension(part) : { stem: part, ext: "" };
  const suffix = ` (${String(n)})`;
  const room = MAX_NAME_BYTES - utf8Length(suffix) - utf8Length(ext);
  const cut = utf8Length(stem) > room ? trimEnd(cutBytes(stem, Math.max(room, 0))) : stem;
  return `${cut === "" ? "_" : cut}${suffix}${ext}`;
}

/**
 * The rule that tells apart entries whose paths clash on a case-insensitive file system. Returns a function that takes
 * an already safe path and gives the path to write. Everything is compared case-insensitively, because extractors on
 * case-insensitive file systems would merge the spellings:
 *
 * - A file whose path equals an earlier file, or an earlier directory (a prefix of an earlier path), gets ` (2)`,
 *   ` (3)`… before its extension: `A.txt`, `a.txt` give `A.txt`, `a (2).txt`; `x/y`, then `x` give `x/y`, `x (2)`.
 * - A directory part whose path equals an earlier file is renamed the same way (`x`, `x/y.png` give `x`,
 *   `x (2)/y.png`), and every later entry under that directory lands in the renamed one. The new name is the renamed
 *   directory's alone: it is free of every directory before it, and a directory that asks for that very name later
 *   gets another (`x`, `x/y.png`, `x (2)/z.png` give `x`, `x (2)/y.png`, `x (2) (2)/z.png`).
 * - Directories that differ only in case are one directory, with the spelling seen first: `Shots/a.png`,
 *   `shots/b.png` give `Shots/a.png`, `Shots/b.png`; `Shots/a.png`, `shots/A.png` give `Shots/a.png`,
 *   `Shots/a (2).png`.
 * - A part with a suffix is cut by its stem to stay within 200 UTF-8 bytes.
 *
 * The result of the function over its own output is the same names (it is idempotent over a conflict-free sequence).
 */
export function uniquePaths(): (path: string) => string {
  /** Lower-case paths of the files issued. */
  const files = new Set<string>();
  /** Lower-case path of a directory issued → its one spelling, the first seen. */
  const spellings = new Map<string, string>();
  /** Lower-case path a caller asked for (under the renamed parents) → the directory it was given. */
  const given = new Map<string, string>();
  /**
   * Lower-case paths of the directories that were renamed away from a file: each belongs to the one directory it was
   * made for, so another directory that asks for that very name does not join it.
   */
  const renamed = new Set<string>();
  const counters = new Map<string, number>();
  return (path) => {
    const parts = path.split("/");
    let base = "";
    for (const part of parts.slice(0, -1)) {
      const asked = `${base}${part}`.toLowerCase();
      let spelling = given.get(asked);
      if (spelling === undefined) {
        let candidate = `${base}${part}`;
        let n = 2;
        let moved = false;
        // A directory keeps its name unless a file or a renamed directory has it; once it is being renamed, the new
        // name must be free of every directory too, or two directories would become one.
        const taken = (key: string): boolean =>
          files.has(key) || renamed.has(key) || (moved && spellings.has(key));
        while (taken(candidate.toLowerCase())) {
          candidate = `${base}${numbered(part, n, false)}`;
          n += 1;
          moved = true;
        }
        spelling = moved ? candidate : (spellings.get(candidate.toLowerCase()) ?? candidate);
        if (moved) renamed.add(spelling.toLowerCase());
        spellings.set(spelling.toLowerCase(), spelling);
        given.set(asked, spelling);
      }
      base = `${spelling}/`;
    }
    const last = parts.at(-1) ?? "";
    const clashes = (candidate: string): boolean => {
      const key = candidate.toLowerCase();
      return files.has(key) || spellings.has(key);
    };
    let result = `${base}${last}`;
    if (clashes(result)) {
      const key = result.toLowerCase();
      let n = counters.get(key) ?? 2;
      for (;;) {
        result = `${base}${numbered(last, n, true)}`;
        n += 1;
        if (!clashes(result)) break;
      }
      counters.set(key, n);
    }
    files.add(result.toLowerCase());
    return result;
  };
}

/**
 * The name the writer gives each entry, as a pure helper: `safeArchivePath` then {@link uniquePaths}. A caller that
 * wants to know the final name of an entry runs the names of its entries through one such function **in the same
 * order, for every entry the writer is given** (an entry that is left out through `onMissing` still takes its name).
 */
export function archiveNames(): (name: string) => string {
  const unique = uniquePaths();
  return (name) => unique(safeArchivePath(name));
}

// --- records ---

/**
 * MS-DOS time and date of a moment, in local time like other ZIP writers, clamped to 1980-01-01 00:00:00 …
 * 2107-12-31 23:59:58. An invalid date is the current time.
 */
export function dosDateTime(moment: Date): { time: number; date: number } {
  const at = Number.isNaN(moment.getTime()) ? new Date() : moment;
  const year = at.getFullYear();
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

function alloc(size: number): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(size);
  return { bytes, view: new DataView(bytes.buffer) };
}

function localHeader(
  name: Uint8Array,
  stamp: { time: number; date: number },
  zip64: boolean,
): Uint8Array {
  const extra = zip64 ? 20 : 0;
  const { bytes, view } = alloc(30 + name.length + extra);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, zip64 ? 45 : 20, true);
  view.setUint16(6, 0x0808, true); // bit 3: data descriptor, bit 11: UTF-8
  view.setUint16(10, stamp.time, true);
  view.setUint16(12, stamp.date, true);
  // CRC and sizes are in the data descriptor.
  if (zip64) {
    view.setUint32(18, MAX_U32, true);
    view.setUint32(22, MAX_U32, true);
  }
  view.setUint16(26, name.length, true);
  view.setUint16(28, extra, true);
  bytes.set(name, 30);
  if (zip64) {
    view.setUint16(30 + name.length, 1, true);
    view.setUint16(32 + name.length, 16, true); // sizes follow, zero
  }
  return bytes;
}

function descriptor(crc: number, size: number, zip64: boolean): Uint8Array {
  const { bytes, view } = alloc(zip64 ? 24 : 16);
  view.setUint32(0, 0x08074b50, true);
  view.setUint32(4, crc, true);
  if (zip64) {
    view.setBigUint64(8, BigInt(size), true);
    view.setBigUint64(16, BigInt(size), true);
  } else {
    view.setUint32(8, size, true);
    view.setUint32(12, size, true);
  }
  return bytes;
}

interface CentralInput {
  name: Uint8Array;
  stamp: { time: number; date: number };
  crc: number;
  size: number;
  /** The entry has a ZIP64 local header, so its sizes go to the extra field. */
  bigSize: boolean;
  offset: number;
  bigOffset: boolean;
}

function centralRecord(input: CentralInput): Uint8Array {
  const values: bigint[] = [];
  if (input.bigSize) values.push(BigInt(input.size), BigInt(input.size));
  if (input.bigOffset) values.push(BigInt(input.offset));
  const extra = values.length === 0 ? 0 : 4 + 8 * values.length;
  const { bytes, view } = alloc(46 + input.name.length + extra);
  const version = values.length === 0 ? 20 : 45;
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, (3 << 8) | version, true); // made on Unix, so the permission bits below count
  view.setUint16(6, version, true);
  view.setUint16(8, 0x0808, true);
  view.setUint16(12, input.stamp.time, true);
  view.setUint16(14, input.stamp.date, true);
  view.setUint32(16, input.crc, true);
  view.setUint32(20, input.bigSize ? MAX_U32 : input.size, true);
  view.setUint32(24, input.bigSize ? MAX_U32 : input.size, true);
  view.setUint16(28, input.name.length, true);
  view.setUint16(30, extra, true);
  view.setUint32(38, (0o100644 << 16) >>> 0, true);
  view.setUint32(42, input.bigOffset ? MAX_U32 : input.offset, true);
  bytes.set(input.name, 46);
  if (extra > 0) {
    let at = 46 + input.name.length;
    view.setUint16(at, 1, true);
    view.setUint16(at + 2, 8 * values.length, true);
    at += 4;
    for (const value of values) {
      view.setBigUint64(at, value, true);
      at += 8;
    }
  }
  return bytes;
}

function endRecords(count: number, cdSize: number, cdOffset: number, zip64: boolean): Uint8Array {
  const tail = zip64 ? 56 + 20 : 0;
  const { bytes, view } = alloc(tail + 22);
  if (zip64) {
    view.setUint32(0, 0x06064b50, true);
    view.setBigUint64(4, 44n, true); // the rest of this record
    view.setUint16(12, 45, true);
    view.setUint16(14, 45, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(cdSize), true);
    view.setBigUint64(48, BigInt(cdOffset), true);
    view.setUint32(56, 0x07064b50, true);
    view.setBigUint64(64, BigInt(cdOffset + cdSize), true);
    view.setUint32(72, 1, true);
  }
  const at = tail;
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, zip64 ? MAX_U16 : count, true);
  view.setUint16(at + 10, zip64 ? MAX_U16 : count, true);
  view.setUint32(at + 12, zip64 ? MAX_U32 : cdSize, true);
  view.setUint32(at + 16, zip64 ? MAX_U32 : cdOffset, true);
  return bytes;
}

// --- the writer ---

/** Bytes entries up to this size leave the writer as one chunk with their header and descriptor. */
const SMALL_ENTRY = 64 * 1024;

/**
 * Opens a file for reading without following a symbolic link in its last part (`O_NOFOLLOW` where the platform has
 * it): a link is the "cannot be opened" case, so an archive never carries what a link points at.
 */
function defaultOpen(path: string): Promise<ZipFileHandle> {
  return open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
}

async function* archive(
  entries: Iterable<ZipEntry> | AsyncIterable<ZipEntry>,
  options: ZipOptions,
  internals: ZipInternals,
): AsyncGenerator<Uint8Array, void, undefined> {
  const limit32 = internals.limit32 ?? MAX_U32;
  const limit16 = internals.limit16 ?? MAX_U16;
  const openFile = internals.openFile ?? defaultOpen;
  const { signal } = options;
  const onMissing = options.onMissing
    ? (entry: ZipEntry, error: unknown): void => options.onMissing?.(entry, error)
    : undefined;
  const nameOf = archiveNames();
  const central: Uint8Array[] = [];
  let offset = 0;

  const out = (chunk: Uint8Array): Uint8Array => {
    offset += chunk.length;
    return chunk;
  };

  async function* writeEntry(entry: ZipEntry): AsyncGenerator<Uint8Array, void, undefined> {
    const name = encoder.encode(nameOf(entry.name));
    const stamp = dosDateTime(entry.modified ?? new Date());
    const start = offset;
    const finish = (crc: number, size: number, zip64: boolean): Uint8Array => {
      central.push(
        centralRecord({
          name,
          stamp,
          crc,
          size,
          bigSize: zip64,
          offset: start,
          bigOffset: start >= limit32,
        }),
      );
      return out(descriptor(crc, size, zip64));
    };

    if ("bytes" in entry.source) {
      const bytes = entry.source.bytes;
      const zip64 = bytes.length >= limit32;
      const header = out(localHeader(name, stamp, zip64));
      if (bytes.length <= SMALL_ENTRY) {
        // One chunk for a small entry: an archive of many small files is not three pulls per file.
        out(bytes);
        const tail = finish(crc32(bytes), bytes.length, zip64);
        yield concat([header, bytes, tail], header.length + bytes.length + tail.length);
        return;
      }
      yield header;
      yield out(bytes);
      yield finish(crc32(bytes), bytes.length, zip64);
      return;
    }

    // Opening and checking cost nothing in the archive: a file that cannot be opened is left out whole.
    const { file, maxBytes } = entry.source;
    let handle: ZipFileHandle;
    let expected: number;
    try {
      handle = await openFile(file);
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw new Error(`not a regular file: ${file}`);
        expected = Math.min(info.size, Math.max(0, Math.floor(maxBytes ?? Infinity)));
      } catch (error) {
        await handle.close().catch(() => undefined);
        throw error;
      }
    } catch (error) {
      if (!onMissing) throw error;
      onMissing(entry, error);
      return;
    }

    // Past this point the entry is in the archive. A read that fails ends it with what was read, and the failure is
    // reported through `onMissing` (without `onMissing` the stream errors).
    const zip64 = expected >= limit32;
    let crc = 0;
    let position = 0;
    let failure: unknown;
    try {
      yield out(localHeader(name, stamp, zip64));
      while (position < expected) {
        signal?.throwIfAborted();
        const buffer = new Uint8Array(Math.min(READ_CHUNK, expected - position));
        let bytesRead: number;
        try {
          ({ bytesRead } = await handle.read(buffer, 0, buffer.length, position));
        } catch (error) {
          if (!onMissing) throw error;
          failure = error;
          break;
        }
        if (bytesRead === 0) {
          // Cut short since it was opened. Without `onMissing` that is an error like any failed read: a caller that
          // wants a whole archive or none (a backup) must not get a valid archive with a shortened file.
          const short = new Error(`file is shorter than it was: ${file}`);
          if (!onMissing) throw short;
          failure = short;
          break;
        }
        const chunk = bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
        crc = crc32(chunk, crc);
        position += bytesRead;
        yield out(chunk);
      }
    } finally {
      await handle.close();
    }
    yield finish(crc, position, zip64);
    if (failure !== undefined && onMissing) onMissing(entry, failure);
  }

  for await (const entry of entries) {
    signal?.throwIfAborted();
    yield* writeEntry(entry);
  }
  signal?.throwIfAborted();

  const cdOffset = offset;
  let cdSize = 0;
  let batch: Uint8Array[] = [];
  let batched = 0;
  for (const record of central) {
    cdSize += record.length;
    batch.push(record);
    batched += record.length;
    if (batched >= 64 * 1024) {
      yield out(concat(batch, batched));
      batch = [];
      batched = 0;
    }
  }
  if (batched > 0) yield out(concat(batch, batched));
  const zip64 = central.length >= limit16 || cdSize >= limit32 || cdOffset >= limit32;
  yield out(endRecords(central.length, cdSize, cdOffset, zip64));
}

function concat(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** {@link zipStream} with the limits and the file opener of a test. */
export function zipStreamWith(internals: ZipInternals): ZipStream {
  return (entries, options = {}) => {
    const generator = archive(entries, options, internals);
    const { signal } = options;
    let finished = false;
    let onAbort: (() => void) | undefined;
    const cleanup = (): void => {
      finished = true;
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    };
    return new ReadableStream<Uint8Array>(
      {
        start(controller) {
          if (!signal) return;
          onAbort = () => {
            cleanup();
            try {
              controller.error(signal.reason);
            } catch {
              // already closed
            }
            // Closes an open file handle and the caller's iterator.
            void generator.return(undefined).catch(() => undefined);
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        },
        async pull(controller) {
          if (finished) return;
          let step: IteratorResult<Uint8Array, void>;
          try {
            step = await generator.next();
          } catch (error) {
            cleanup();
            throw error;
          }
          if (finished) return;
          if (step.done) {
            cleanup();
            controller.close();
          } else {
            controller.enqueue(step.value);
          }
        },
        async cancel() {
          cleanup();
          await generator.return(undefined);
        },
      },
      // Nothing is read ahead: an entry is pulled only when the consumer asks for bytes.
      { highWaterMark: 0 },
    );
  };
}

/**
 * Writes a ZIP archive as a stream. Names are made safe and unique as {@link archiveNames} does; a caller learns the
 * final name of its entries by running that helper over the same names in the same order. Without `options.onMissing`
 * a file that cannot be opened or read errors the stream; with it, a file that cannot be opened is left out and a file
 * that fails mid-read is kept with what was read (the archive stays valid) and reported. The signal errors the stream
 * and closes the open file; cancelling the stream does the same and ends the caller's iterator.
 */
export const zipStream: ZipStream = zipStreamWith({});
