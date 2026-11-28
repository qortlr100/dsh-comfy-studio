/**
 * The health check of the bucket: write a small object under `<prefix>/.cs-check/<random>`, read it back and compare,
 * then delete it. The delete is tried whenever the write succeeded, whatever the read gave. It is the only remote
 * delete of the plugin, and it deletes only the object it has just written. Stage plan: `docs/PLAN_2-8.md`.
 *
 * @module @cs/storage/check
 */
import { randomBytes } from "node:crypto";
import { S3Error, type S3Client } from "./s3.ts";
import type { StorageCheck } from "./types.ts";

/** The most milliseconds the whole check may take. */
export const CHECK_MS = 60_000;
/** Where the check's objects go, under the prefix. */
export const CHECK_DIR = ".cs-check";

/**
 * @param error - what a step threw.
 * @returns a sentence without secrets.
 */
function messageOf(error: unknown): string {
  return error instanceof S3Error ? error.message : "The request could not be made.";
}

/**
 * @param error - what a step threw.
 * @returns whether it is about the settings or the keys rather than the bucket.
 */
function isConfiguration(error: unknown): boolean {
  return error instanceof S3Error && (error.kind === "config" || error.kind === "credentials");
}

/**
 * Run the health check.
 * @param client - makes the client of the configured bucket; throws {@link S3Error} `config` for unusable settings.
 * @param signal - stops the check; it also ends after {@link CHECK_MS}.
 * @returns what failed, if anything, with a sentence without secrets.
 */
export async function runCheck(
  client: () => S3Client,
  signal?: AbortSignal,
): Promise<StorageCheck> {
  let s3: S3Client;
  try {
    s3 = client();
  } catch (error) {
    return { ok: false, failed: "configure", message: messageOf(error) };
  }
  const budget = new AbortController();
  const timer = setTimeout(() => {
    budget.abort();
  }, CHECK_MS);
  const options = {
    signal: signal === undefined ? budget.signal : AbortSignal.any([signal, budget.signal]),
  };
  try {
    const key = `${CHECK_DIR}/${randomBytes(16).toString("hex")}`;
    const bytes = new TextEncoder().encode(
      `cs-storage check ${new Date().toISOString()} ${randomBytes(8).toString("hex")}\n`,
    );
    try {
      await s3.putBytes(key, bytes, options);
    } catch (error) {
      return {
        ok: false,
        failed: isConfiguration(error) ? "configure" : "put",
        message: messageOf(error),
      };
    }

    let failure: StorageCheck | null = null;
    try {
      const back = await s3.get(key, options);
      if (back === null) {
        failure = {
          ok: false,
          failed: "get",
          message: `The test object was written to ${s3.host}, but reading it back found no object.`,
        };
      } else if (!Buffer.from(back).equals(Buffer.from(bytes))) {
        failure = {
          ok: false,
          failed: "get",
          message: `The test object read back from ${s3.host} differs from what was written.`,
        };
      }
    } catch (error) {
      failure = { ok: false, failed: "get", message: messageOf(error) };
    }

    try {
      await s3.delete(key, options);
    } catch (error) {
      if (failure !== null) {
        return {
          ...failure,
          message: `${failure.message} The test object ${key} could not be deleted either: ${messageOf(error)}`,
        };
      }
      return {
        ok: false,
        failed: "delete",
        message: `The test object was written and read back, but could not be deleted: ${messageOf(error)}`,
      };
    }
    return (
      failure ?? {
        ok: true,
        failed: null,
        message: `Wrote, read back and deleted a test object in the bucket at ${s3.host}.`,
      }
    );
  } finally {
    clearTimeout(timer);
  }
}
