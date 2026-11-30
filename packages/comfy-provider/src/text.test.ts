/**
 * `scrubAnswer`: what a server repeats of its secrets in a successful answer is taken out, and nothing else changes.
 * The scrubber here behaves like the registry's (`OpenedServer.scrub`): it removes the secret as it stands and as
 * JSON writes it, and it collapses whitespace.
 */
import { describe, expect, it } from "vitest";
import { scrubAnswer } from "./text.ts";

/** A made-up secret with characters JSON escapes. */
const SECRET = 'cs-test "quoted" \\ key';

/** The secret as a JSON text holds it. */
const AS_JSON = JSON.stringify(SECRET).slice(1, -1);

/** @returns the text without the secret, whitespace collapsed and trimmed, as the registry's scrubber does. */
function scrub(text: string): string {
  return text
    .split(AS_JSON)
    .join("[redacted]")
    .split(SECRET)
    .join("[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

describe("scrubAnswer", () => {
  it("gives an answer without a secret back as it is, whitespace and all", () => {
    const answer = {
      name: "a  b.safetensors",
      text: " line one\nline two ",
      list: [1, null, true],
    };
    expect(scrubAnswer(answer, scrub)).toBe(answer);
  });

  it("takes the secret out of the strings and keys that hold it and leaves the others untouched", () => {
    const answer = {
      plain: " two  spaces\nand a line ",
      leaked: `the key is ${SECRET}`,
      [`key ${SECRET}`]: 1,
      nested: [{ deep: SECRET }, "x  y", 3, null],
    };
    const clean = scrubAnswer(answer, scrub);
    expect(JSON.stringify(clean)).not.toContain(AS_JSON);
    expect(clean).toEqual({
      plain: " two  spaces\nand a line ",
      leaked: "the key is [redacted]",
      "key [redacted]": 1,
      nested: [{ deep: "[redacted]" }, "x  y", 3, null],
    });
    expect(answer.leaked).toContain(SECRET);
  });

  it("keeps a key named __proto__ a key", () => {
    const answer: unknown = JSON.parse(`{"__proto__":"${AS_JSON}","other":"${AS_JSON}"}`);
    const clean = scrubAnswer(answer, scrub);
    expect(Object.getPrototypeOf(clean)).toBe(Object.prototype);
    expect(Object.entries(clean ?? {})).toEqual([
      ["__proto__", "[redacted]"],
      ["other", "[redacted]"],
    ]);
  });

  it("passes on what is not JSON-like", () => {
    expect(scrubAnswer(undefined, scrub)).toBeUndefined();
    expect(scrubAnswer(null, scrub)).toBeNull();
    expect(scrubAnswer(`plain ${SECRET}`, scrub)).toBe("plain [redacted]");
  });
});
