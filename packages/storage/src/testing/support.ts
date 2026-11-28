/**
 * Shared fixtures of the `@cs/storage` unit tests: the fake service with the settings that point at it, a credential
 * service stand-in that counts its calls, a project folder with the files of a real one, and the check that no test
 * secret appears in what the code hands back.
 *
 * @module @cs/storage/testing/support
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished } from "vitest";
import type { KeyCredentials } from "../credentials.ts";
import type { S3Config } from "../types.ts";
import { FakeS3, TEST_BUCKET, TEST_KEYS, TEST_REGION } from "./fake-s3.ts";

/**
 * The reference names the test settings use; the stand-in credential service holds the test keys under them. They are
 * shaped like keys on purpose (an access key ID, a 40-character secret), as if the user had pasted keys into the
 * reference settings: they pass as reference names, so the suite's leak check treats them as secrets too.
 */
export const ACCESS_REF = "AKIAEXAMPLEEXAMPLE00";
export const SECRET_REF = "Zq7rT0pLm2Xv9Kd4Nw8Hs1Jb6Fy3Gc5Ue0Ra7Tq2";

/**
 * Start the fake service for the current test.
 * @returns it; it closes when the test finishes.
 */
export async function fakeS3(): Promise<FakeS3> {
  const fake = await FakeS3.start();
  onTestFinished(async () => {
    await fake.close();
  });
  return fake;
}

/**
 * @param endpoint - the service's address.
 * @param overrides - settings to change.
 * @returns path-style settings for the test bucket.
 */
export function settings(endpoint: string, overrides: Partial<S3Config> = {}): S3Config {
  return {
    endpoint,
    region: TEST_REGION,
    bucket: TEST_BUCKET,
    prefix: "",
    pathStyle: true,
    accessKeyEnv: ACCESS_REF,
    secretKeyEnv: SECRET_REF,
    ...overrides,
  };
}

/**
 * @param values - reference → stored value; the test keys under {@link ACCESS_REF} and {@link SECRET_REF} by default.
 * @returns a credential service stand-in and the references it was asked for, in order.
 */
export function credentialService(
  values: Record<string, string> = {
    [ACCESS_REF]: TEST_KEYS.accessKeyId,
    [SECRET_REF]: TEST_KEYS.secretAccessKey,
  },
): { service: KeyCredentials; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    service: {
      resolve: (ref) => {
        asked.push(ref);
        const value = values[ref];
        return Promise.resolve(value === undefined ? undefined : { value, source: "file" });
      },
    },
  };
}

/** The test keys and the key-shaped references, in every form a careless message could hold them in. */
const SECRET_FORMS = [
  TEST_KEYS.accessKeyId,
  TEST_KEYS.secretAccessKey,
  ACCESS_REF,
  SECRET_REF,
].flatMap((key) => [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)]);

/**
 * Fail the test when a value the code handed back (a result, a thrown error, a job) holds a test key.
 * @param values - the values.
 */
export function expectNoSecrets(...values: unknown[]): void {
  for (const value of values) {
    const text =
      value instanceof Error
        ? `${value.name} ${value.message} ${JSON.stringify(value)} ${String(value.cause)}`
        : (JSON.stringify(value) ?? String(value));
    for (const form of SECRET_FORMS) expect(text).not.toContain(form);
  }
}

/**
 * @param promise - a call expected to fail.
 * @returns what it threw, checked for test keys.
 */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    expectNoSecrets(error);
    return error;
  }
  throw new Error("Expected the call to fail.");
}

/**
 * A temporary directory that is removed when the current test finishes.
 * @returns its path.
 */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cs-storage-test-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A project folder made by {@link projectFolder}. */
export interface TestFolder {
  folder: string;
  dir: string;
  /** The objects' SHA-256 names, in path order. */
  objects: string[];
}

/**
 * Make a project folder with the files of a real one: two logs, `line.json`, objects, and the files that are not
 * part of a replica (a thumbnail, a partial upload, a temporary file).
 * @param objectBodies - the objects' contents.
 * @returns the folder.
 */
export function projectFolder(
  objectBodies: (string | Buffer)[] = ["first object", "second object", "third"],
): TestFolder {
  const folder = tempDir();
  const dir = join(folder, ".comfy-studio");
  mkdirSync(join(dir, "assets", "objects"), { recursive: true });
  mkdirSync(join(dir, "assets", "thumbs"), { recursive: true });
  const objects = objectBodies
    .map((body) => {
      const bytes = typeof body === "string" ? Buffer.from(body) : body;
      const name = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(join(dir, "assets", "objects", name), bytes);
      return name;
    })
    .toSorted();
  writeFileSync(
    join(dir, "records.jsonl"),
    '{"id":"r1","status":"done"}\n{"id":"r2","status":"done"}\n',
  );
  writeFileSync(join(dir, "line.json"), '{"tip":"r2","at":"r2"}\n');
  writeFileSync(
    join(dir, "assets", "index.jsonl"),
    objects.map((id) => `${JSON.stringify({ id, name: `${id.slice(0, 6)}.bin` })}\n`).join(""),
  );
  writeFileSync(join(dir, "assets", "thumbs", `${objects[0] ?? "x"}.webp`), "thumbnail");
  writeFileSync(
    join(dir, "assets", "objects", ".0b1d6e4c-8f2a-4c1e-9d3b-5a7f0e2c4b6d.partial"),
    "half an upload",
  );
  writeFileSync(join(dir, "line.json.tmp"), "being written");
  return { folder, dir, objects };
}

/**
 * @param dir - a directory.
 * @returns every file under it with its size and modification time, to compare before and after.
 */
export function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .toSorted()
    .map((path) => {
      const info = statSync(join(dir, path));
      return `${path} ${String(info.size)} ${String(info.mtimeMs)} ${info.isDirectory() ? "d" : "f"}`;
    });
}
