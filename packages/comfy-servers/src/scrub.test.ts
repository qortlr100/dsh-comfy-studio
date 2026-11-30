import { describe, expect, it } from "vitest";
import { REDACTED, scrubMessage, secretForms } from "./scrub.ts";

const KEY = "cs-test-key/with+chars=";

describe("scrubMessage", () => {
  it("removes the secret in every form a client or server may echo it in", () => {
    const echoes = [
      KEY,
      encodeURIComponent(KEY),
      encodeURIComponent(KEY).toLowerCase(),
      JSON.stringify(KEY).slice(1, -1).replaceAll("/", "\\/"),
      Buffer.from(KEY).toString("base64"),
      Buffer.from(KEY).toString("base64url"),
    ];
    for (const echo of echoes) {
      const clean = scrubMessage(`failed for ${echo} at the gateway`, [KEY]);
      expect(clean).toBe(`failed for ${REDACTED} at the gateway`);
    }
  });

  it("removes the form-encoded and the \\u00XX-escaped forms", () => {
    const spaced = "cs-test key/+=&?";
    const echoes = [
      new URLSearchParams({ token: spaced }).toString().slice("token=".length),
      new URLSearchParams({ token: KEY })
        .toString()
        .slice("token=".length)
        .replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
      // Punctuation escaped, as an HTML-safe JSON encoder writes it.
      spaced.replace(
        /[^A-Za-z0-9]/g,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
      ),
      // Every character escaped, upper-case digits.
      Array.from(
        spaced,
        (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`,
      ).join(""),
    ];
    for (const echo of echoes) {
      const clean = scrubMessage(`ws: ?token=${echo} closed`, [spaced, KEY]);
      expect(clean).toBe(`ws: ?token=${REDACTED} closed`);
    }
  });

  it("removes both halves of a Modal token and any bearer credential", () => {
    const clean = scrubMessage(
      "Modal-Key: wk-cs-test-id, Modal-Secret: ws-cs-test-secret; Authorization: Bearer other-cs-test",
      ["wk-cs-test-id:ws-cs-test-secret"],
    );
    expect(clean).not.toContain("cs-test");
  });

  it("collapses whitespace and cuts to the limit", () => {
    expect(scrubMessage("  one\n\n two\tthree  ", [])).toBe("one two three");
    const long = scrubMessage("x".repeat(600), []);
    expect(Array.from(long)).toHaveLength(500);
    expect(long.endsWith("…")).toBe(true);
    expect(scrubMessage("가".repeat(20), [], 10)).toBe(`${"가".repeat(9)}…`);
  });

  it("says something when nothing is left", () => {
    expect(scrubMessage(KEY, [KEY])).toBe(REDACTED);
    expect(scrubMessage("   ", [])).toBe("The server failed without saying why.");
  });

  it("removes the longer form first", () => {
    const forms = secretForms(["ab", "abc"]);
    expect(forms.indexOf("abc")).toBeLessThan(forms.indexOf("ab"));
    expect(scrubMessage("xabcx", ["ab", "abc"])).toBe(`x${REDACTED}x`);
  });
});
