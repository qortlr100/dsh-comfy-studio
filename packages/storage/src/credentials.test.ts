import { describe, expect, it, onTestFinished, vi } from "vitest";
import { asError } from "@cs/project/testing/support";
import { resolveKeys } from "./credentials.ts";
import { S3Error } from "./s3.ts";
import { TEST_KEYS } from "./testing/fake-s3.ts";
import {
  ACCESS_REF,
  SECRET_REF,
  credentialService,
  expectNoSecrets,
  rejection,
} from "./testing/support.ts";

const REFS = { accessKeyEnv: ACCESS_REF, secretKeyEnv: SECRET_REF };

/**
 * @param call - a resolution that fails.
 * @returns its message, which holds no test key.
 */
async function refusal(call: Promise<unknown>): Promise<string> {
  const error = asError(await rejection(call), S3Error);
  expect(error.kind).toBe("credentials");
  return error.message;
}

describe("resolveKeys", () => {
  it("asks the credential service for both references at every call and trims the values", async () => {
    const { service, asked } = credentialService({
      [ACCESS_REF]: ` ${TEST_KEYS.accessKeyId}\n`,
      [SECRET_REF]: TEST_KEYS.secretAccessKey,
    });
    expect(await resolveKeys(service, REFS)).toEqual(TEST_KEYS);
    await resolveKeys(service, REFS);
    expect(asked).toEqual([ACCESS_REF, SECRET_REF, ACCESS_REF, SECRET_REF]);
  });

  it("reads the launch environment, else the process environment, only without the service", async () => {
    const values: Record<string, string> = {
      [ACCESS_REF]: TEST_KEYS.accessKeyId,
      [SECRET_REF]: TEST_KEYS.secretAccessKey,
    };
    expect(
      await resolveKeys(undefined, REFS, {
        get: (name) => (name in values ? { value: values[name] ?? "" } : undefined),
      }),
    ).toEqual(TEST_KEYS);
    vi.stubEnv(ACCESS_REF, TEST_KEYS.accessKeyId);
    vi.stubEnv(SECRET_REF, TEST_KEYS.secretAccessKey);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(await resolveKeys(undefined, REFS)).toEqual(TEST_KEYS);
    // With the service, the service answers alone: it owns the environment fallbacks.
    const message = await refusal(resolveKeys(credentialService({}).service, REFS));
    expect(message).toContain("No access key ID is stored");
  });

  it("names the setting and where keys are stored, never the reference it holds", async () => {
    const { service } = credentialService({ [ACCESS_REF]: TEST_KEYS.accessKeyId });
    const message = await refusal(resolveKeys(service, REFS));
    expect(message).toContain("No secret access key is stored");
    expect(message).toContain("`secretKeyEnv`");
    expect(message).toContain("CS_S3_SECRET_KEY_REF");
    expect(message).toContain("DSH's credential settings");
    expect(message).not.toContain("accessKeyEnv");
    // The references are key-shaped here (a secret key is 40 characters): `refusal` has already checked that neither is
    // in the message.
    expect(SECRET_REF).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(message).not.toContain(SECRET_REF);
  });

  it("refuses a blank value, one a header cannot carry, and a setting that is not a reference name", async () => {
    const blank = credentialService({ [ACCESS_REF]: "  ", [SECRET_REF]: "x" }).service;
    expect(await refusal(resolveKeys(blank, REFS))).toContain("No access key ID is stored");
    const broken = credentialService({ [ACCESS_REF]: "abc déf", [SECRET_REF]: "x" }).service;
    const brokenMessage = await refusal(resolveKeys(broken, REFS));
    expect(brokenMessage).toContain("cannot carry");
    expect(brokenMessage).not.toContain("abc");
    const pasted = await refusal(
      resolveKeys(credentialService().service, {
        ...REFS,
        secretKeyEnv: TEST_KEYS.secretAccessKey,
      }),
    );
    expect(pasted).toContain("not a credential reference name");
    expectNoSecrets(pasted);
  });
});
