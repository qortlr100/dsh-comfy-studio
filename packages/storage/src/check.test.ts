import { describe, expect, it } from "vitest";
import { CHECK_DIR, runCheck } from "./check.ts";
import { S3Error, createS3, type S3Client, type S3Deps } from "./s3.ts";
import { errorXml, TEST_KEYS, type FakeS3 } from "./testing/fake-s3.ts";
import { expectNoSecrets, fakeS3, settings } from "./testing/support.ts";
import type { StorageCheck } from "./types.ts";

/**
 * @param fake - the fake service.
 * @param credentials - the keys' source.
 * @returns the check's answer against it, under the prefix `studio`, checked for test keys.
 */
async function check(fake: FakeS3, credentials?: S3Deps["credentials"]): Promise<StorageCheck> {
  const client = (): S3Client =>
    createS3(settings(fake.endpoint, { prefix: "studio" }), {
      credentials: credentials ?? (() => Promise.resolve({ ...TEST_KEYS })),
      fetch: (input, init) => globalThis.fetch(input, init),
    });
  const answer = await runCheck(client);
  expectNoSecrets(answer);
  return answer;
}

describe("runCheck", () => {
  it("writes, reads back and deletes one object under the prefix", async () => {
    const fake = await fakeS3();
    expect(await check(fake)).toEqual({
      ok: true,
      failed: null,
      message: expect.stringContaining("Wrote, read back and deleted") as unknown,
    });
    expect(fake.requests.map((request) => request.method)).toEqual(["PUT", "GET", "DELETE"]);
    const keys = new Set(fake.requests.map((request) => request.key));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toMatch(
      new RegExp(`^studio/${CHECK_DIR.replace(".", "\\.")}/[0-9a-f]{32}$`),
    );
    expect(fake.objects.size).toBe(0);
  });

  it("says the put failed, and deletes nothing it did not write", async () => {
    const fake = await fakeS3();
    fake.hook = () => ({ status: 403, body: errorXml("AccessDenied", TEST_KEYS.secretAccessKey) });
    const answer = await check(fake);
    expect(answer).toMatchObject({ ok: false, failed: "put" });
    expect(answer.message).toContain("refused the request (403 AccessDenied)");
    expect(fake.of("DELETE")).toHaveLength(0);
  });

  it("says the get failed when the bytes differ, and still deletes the object", async () => {
    const fake = await fakeS3();
    fake.hook = (request) =>
      request.method === "GET" ? { status: 200, body: "something else" } : undefined;
    const answer = await check(fake);
    expect(answer).toMatchObject({ ok: false, failed: "get" });
    expect(answer.message).toContain("differs");
    expect(fake.of("DELETE")).toHaveLength(1);
    expect(fake.objects.size).toBe(0);
  });

  it("says the delete failed when only the delete is refused", async () => {
    const fake = await fakeS3();
    fake.hook = (request) =>
      request.method === "DELETE" ? { status: 403, body: errorXml("AccessDenied") } : undefined;
    const answer = await check(fake);
    expect(answer).toMatchObject({ ok: false, failed: "delete" });
    expect(answer.message).toContain("could not be deleted");
  });

  it("answers configure for unusable settings and for missing keys, without a request", async () => {
    const fake = await fakeS3();
    const unusable = await runCheck(() => {
      throw new S3Error(
        "config",
        "`endpoint` in the cs-storage settings is not an absolute address.",
      );
    });
    expect(unusable).toMatchObject({ ok: false, failed: "configure" });
    const keyless = await check(fake, () =>
      Promise.reject(new S3Error("credentials", "No key is stored for X.")),
    );
    expect(keyless).toEqual({ ok: false, failed: "configure", message: "No key is stored for X." });
    expect(fake.requests).toHaveLength(0);
  });
});
