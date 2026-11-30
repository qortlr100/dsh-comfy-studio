import { describe, expect, it } from "vitest";
import { ServerError } from "./errors.ts";
import { asError } from "./testing/support.ts";
import type { ServerDraft } from "./types.ts";
import {
  cleanAddress,
  cleanDraft,
  cleanName,
  cleanSecret,
  credentialName,
  nameKey,
} from "./validate.ts";

const VOLUME = { endpoint: "https://s3api-eu-ro-1.runpod.io/", region: "EU-RO-1", bucket: "vol1" };

function refusal(run: () => unknown): ServerError {
  try {
    run();
  } catch (error) {
    return asError(error, ServerError);
  }
  throw new Error("Expected a refusal");
}

describe("cleanAddress", () => {
  it("keeps origin and path, without trailing slashes", () => {
    expect(cleanAddress(" http://127.0.0.1:8188/ ", "base_url")).toBe("http://127.0.0.1:8188");
    expect(cleanAddress("https://GPU.example//", "base_url")).toBe("https://gpu.example");
    expect(cleanAddress("https://api.runpod.ai/v2/abc///", "base_url")).toBe(
      "https://api.runpod.ai/v2/abc",
    );
    expect(cleanAddress("https://cloud.comfy.org/api", "base_url")).toBe(
      "https://cloud.comfy.org/api",
    );
  });

  it("refuses other schemes, user info, queries and fragments, without echoing the address", () => {
    for (const raw of [
      "",
      "gpu:8188",
      "ftp://gpu/",
      "file:///etc/passwd",
      "http://user:cs-test-pass@gpu/",
      "http://cs-test-user@gpu/",
      "http://gpu/?token=cs-test-q",
      "http://gpu/?",
      "http://gpu/#cs-test-f",
      `http://gpu/${"a".repeat(2001)}`,
    ]) {
      const error = refusal(() => cleanAddress(raw, "base_url"));
      expect(error.code).toBe("invalid_request");
      expect(error.message).not.toContain("cs-test");
    }
  });
});

describe("cleanName and nameKey", () => {
  it("trims and limits a name", () => {
    expect(cleanName("  My GPU ")).toBe("My GPU");
    expect(refusal(() => cleanName("   ")).code).toBe("invalid_request");
    expect(refusal(() => cleanName("a".repeat(81))).code).toBe("invalid_request");
    expect(cleanName("a".repeat(80))).toHaveLength(80);
    expect(refusal(() => cleanName("a\u0007b")).code).toBe("invalid_request");
  });

  it("compares names without case and in compatibility form", () => {
    expect(nameKey("My GPU")).toBe(nameKey("my gpu"));
    expect(nameKey("ＧＰＵ")).toBe(nameKey("gpu"));
  });
});

describe("cleanSecret", () => {
  it("trims, and refuses empty, long and non-header values without echoing them", () => {
    expect(cleanSecret("cloud", "key", "  cs-test-k1 ")).toBe("cs-test-k1");
    for (const raw of ["   ", "cs-test a b", "cs-test\nline", "cs-test-é", "x".repeat(4001)]) {
      const error = refusal(() => cleanSecret("cloud", "key", raw));
      expect(error.code).toBe("invalid_request");
      expect(error.message).not.toContain("cs-test");
    }
  });

  it("stores a Modal token as <id>:<secret>, also when pasted with whitespace", () => {
    expect(cleanSecret("modal", "key", "wk-cs-test\n ws-cs-test")).toBe("wk-cs-test:ws-cs-test");
    const error = refusal(() => cleanSecret("modal", "key", "cs-test-only-one-half"));
    expect(error.message).not.toContain("cs-test");
  });
});

describe("cleanDraft", () => {
  const base: ServerDraft = { name: "GPU", kind: "local", base_url: "http://gpu:8188/" };

  it("cleans every field and keeps only the slots it was given", () => {
    expect(cleanDraft({ ...base, secrets: { key: " cs-test-k " } })).toEqual({
      name: "GPU",
      kind: "local",
      base_url: "http://gpu:8188",
      secrets: { key: "cs-test-k" },
    });
    expect(cleanDraft({ ...base, secrets: { key: null } }).secrets).toEqual({ key: null });
    expect(cleanDraft(base).secrets).toEqual({});
  });

  it("wants a volume for runpod and refuses one for the other kinds", () => {
    const runpod: ServerDraft = { ...base, kind: "runpod", base_url: "https://api.runpod.ai/v2/e" };
    expect(refusal(() => cleanDraft(runpod)).code).toBe("invalid_request");
    expect(cleanDraft({ ...runpod, volume: VOLUME }).volume).toEqual({
      endpoint: "https://s3api-eu-ro-1.runpod.io",
      region: "EU-RO-1",
      bucket: "vol1",
    });
    expect(refusal(() => cleanDraft({ ...base, volume: VOLUME })).code).toBe("invalid_request");
    expect(
      refusal(() => cleanDraft({ ...runpod, volume: { ...VOLUME, region: "EU RO" } })).code,
    ).toBe("invalid_request");
    expect(
      refusal(() => cleanDraft({ ...runpod, volume: { ...VOLUME, endpoint: "s3api" } })).code,
    ).toBe("invalid_request");
  });

  it("refuses a value for a slot the kind does not have, and ignores removing one", () => {
    const error = refusal(() =>
      cleanDraft({ ...base, secrets: { volume_access_key: "cs-test-v" } }),
    );
    expect(error.code).toBe("invalid_request");
    expect(error.message).not.toContain("cs-test");
    expect(cleanDraft({ ...base, secrets: { volume_access_key: null } }).secrets).toEqual({});
    expect(
      cleanDraft({
        ...base,
        kind: "runpod",
        volume: VOLUME,
        secrets: { key: "k", volume_access_key: "a", volume_secret_key: "s" },
      }).secrets,
    ).toEqual({ key: "k", volume_access_key: "a", volume_secret_key: "s" });
  });
});

describe("credentialName", () => {
  it("names one reference per server and slot", () => {
    expect(credentialName("ab12cd34ef", "key")).toBe("CS_COMFY_AB12CD34EF_KEY");
    expect(credentialName("0b12cd34ef", "volume_secret_key")).toBe(
      "CS_COMFY_0B12CD34EF_VOLUME_SECRET_KEY",
    );
  });
});
