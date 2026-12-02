/**
 * Content-addressed blob storage for `@cs/library` (`$DSH_HOME/cs-library-blobs/<sha256>`).
 * Blobs are immutable, keyed by SHA-256 hex digest, written atomically via temp file + rename,
 * and verified on read and deduplicated write.
 *
 * @module @cs/library/blobs
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LIBRARY_LIMITS, type LibraryErrorCode } from "./types.ts";

/** Lowercase 64-character SHA-256 hex digest pattern. */
export const SHA256_RE = /^[0-9a-f]{64}$/;

/** Error class thrown by store and blob operations. */
export class LibraryError extends Error {
  readonly code: LibraryErrorCode;

  /**
   * @param code - contract error code.
   * @param message - human-readable explanation.
   */
  constructor(code: LibraryErrorCode, message: string) {
    super(message);
    this.name = "LibraryError";
    this.code = code;
  }
}

/** Abstraction over the physical blob store so unit tests can run in memory. */
export interface BlobStore {
  /** Store bytes under their SHA-256 digest atomically and return the digest. */
  put(bytes: Uint8Array): Promise<string>;
  /** True when the digest is syntactically valid and its blob exists. */
  has(sha256: string): boolean;
  /** Read and digest-verify a stored blob; throws `LibraryError("missing_blob")` when absent or corrupt. */
  read(sha256: string): Uint8Array;
  /** Remove a blob when no library item references it anymore. */
  remove(sha256: string): Promise<void>;
}

/**
 * Compute lowercase hex SHA-256 digest of raw bytes.
 * @param bytes - input byte buffer.
 * @returns 64-character lowercase hex digest.
 */
export function hashBlobBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Disk-backed content-addressed blob store under a single directory. */
export class FileBlobStore implements BlobStore {
  private readonly dir: string;
  private tempSeq = 0;

  /**
   * @param dir - absolute path of the blobs directory (`$DSH_HOME/cs-library-blobs`).
   */
  constructor(dir: string) {
    this.dir = dir;
  }

  /** @returns whether `sha256` is valid and present as a regular file on disk. */
  has(sha256: string): boolean {
    if (!SHA256_RE.test(sha256)) return false;
    const file = join(this.dir, sha256);
    if (!existsSync(file)) return false;
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  }

  /** @returns verified bytes for `sha256`, or throws `LibraryError("missing_blob")`. */
  read(sha256: string): Uint8Array {
    if (!SHA256_RE.test(sha256)) {
      throw new LibraryError("missing_blob", `Invalid shared blob digest '${sha256}'.`);
    }
    const file = join(this.dir, sha256);
    let raw: Buffer;
    try {
      raw = readFileSync(file);
    } catch {
      throw new LibraryError("missing_blob", `Shared blob ${sha256.slice(0, 8)} is missing.`);
    }
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    if (hashBlobBytes(bytes) !== sha256) {
      throw new LibraryError("missing_blob", `Shared blob ${sha256.slice(0, 8)} is corrupted.`);
    }
    return new Uint8Array(bytes);
  }

  /**
   * Store bytes atomically under their SHA-256 digest. Reuses an existing intact file with the
   * same digest and overwrites if the existing file is corrupted.
   */
  async put(bytes: Uint8Array): Promise<string> {
    if (bytes.byteLength > LIBRARY_LIMITS.blobBytes) {
      throw new LibraryError(
        "limit_exceeded",
        `Shared blob exceeds the ${String(LIBRARY_LIMITS.blobBytes / (1024 * 1024))} MiB limit.`,
      );
    }
    const sha256 = hashBlobBytes(bytes);
    const dest = join(this.dir, sha256);
    if (this.has(sha256)) {
      try {
        if (hashBlobBytes(readFileSync(dest)) === sha256) return sha256;
      } catch {
        // Fall through to rewrite the blob if inspecting it fails.
      }
    }
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    this.tempSeq += 1;
    const temp = join(this.dir, `.tmp-${String(process.pid)}-${String(this.tempSeq)}`);
    try {
      await writeFile(temp, bytes, { mode: 0o600 });
      await rename(temp, dest);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
    return sha256;
  }

  /** Delete a blob file if it exists. Ignores malformed digests. */
  async remove(sha256: string): Promise<void> {
    if (!SHA256_RE.test(sha256)) return;
    await rm(join(this.dir, sha256), { force: true });
  }
}
