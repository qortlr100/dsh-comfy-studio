import { describe, expect, it } from "vitest";
import {
  answerForms,
  cleanCode,
  cleanId,
  cleanOptions,
  cleanUrl,
  cut,
  flowText,
  NO_FAILURE_TEXT,
  oneLine,
  REDACTED,
  scrubFailure,
} from "./text.ts";
import { SIGN_IN_LIMITS } from "./types.ts";

describe("a flow's text", () => {
  it("is made one line and cut by characters, not UTF-16 units", () => {
    expect(oneLine("  Open\n the\tpage​ now\u0007 ")).toBe("Open the page now");
    expect(oneLine(42)).toBe("");
    const emoji = "😀".repeat(SIGN_IN_LIMITS.textChars);
    expect(Array.from(oneLine(emoji)).length).toBe(SIGN_IN_LIMITS.textChars);
    expect(oneLine(`${emoji}x`).endsWith("…")).toBe(true);
    expect(cut("abcdef", 4)).toBe("abc…");
    expect(cut("abcd", 4)).toBe("abcd");
  });

  it("has the human's answers removed when they are given", () => {
    const answer = "pasted-code-1234";
    expect(flowText(`Got ${answer}, checking`, answerForms([answer]))).toBe(
      `Got ${REDACTED}, checking`,
    );
  });

  it("keeps an id only when it can go back unchanged", () => {
    expect(cleanId("oauth")).toBe("oauth");
    expect(cleanId("two words")).toBeUndefined();
    expect(cleanId("line\nbreak")).toBeUndefined();
    expect(cleanId("")).toBeUndefined();
    expect(cleanId(7)).toBeUndefined();
    expect(cleanId("x".repeat(SIGN_IN_LIMITS.textChars + 1))).toBeUndefined();
  });
});

describe("a notice's page and code", () => {
  it("keeps only an https address within the limit", () => {
    expect(cleanUrl("https://sign-in.example/start?x=1")).toBe("https://sign-in.example/start?x=1");
    expect(cleanUrl("http://sign-in.example/start")).toBeUndefined();
    expect(cleanUrl("javascript:alert(1)")).toBeUndefined();
    expect(cleanUrl("data:text/html,hi")).toBeUndefined();
    expect(cleanUrl("not a url")).toBeUndefined();
    expect(cleanUrl("https://user:pass@sign-in.example/")).toBeUndefined();
    expect(cleanUrl(undefined)).toBeUndefined();
    const long = `https://sign-in.example/${"a".repeat(SIGN_IN_LIMITS.urlChars)}`;
    expect(cleanUrl(long)).toBeUndefined();
  });

  it("keeps a code only as one short line", () => {
    expect(cleanCode(" ABCD-EFGH ")).toBe("ABCD-EFGH");
    expect(cleanCode("AB\nCD")).toBeUndefined();
    expect(cleanCode("AB CD")).toBeUndefined();
    expect(cleanCode("")).toBeUndefined();
    expect(cleanCode("x".repeat(SIGN_IN_LIMITS.codeChars + 1))).toBeUndefined();
    expect(cleanCode("x".repeat(SIGN_IN_LIMITS.codeChars))).toHaveLength(SIGN_IN_LIMITS.codeChars);
  });
});

describe("a select prompt's options", () => {
  it("are capped, and an option whose id cannot go back is left out", () => {
    const many = Array.from({ length: SIGN_IN_LIMITS.options + 5 }, (_, index) => ({
      id: `option-${index}`,
      label: `Option\n${index}`,
    }));
    const kept = cleanOptions([{ id: "bad id", label: "Bad" }, ...many]);
    expect(kept).toHaveLength(SIGN_IN_LIMITS.options);
    expect(kept[0]).toEqual({ id: "option-0", label: "Option 0" });
    expect(cleanOptions([{ id: "a", label: "", description: " More " }])).toEqual([
      { id: "a", label: "a", description: "More" },
    ]);
  });
});

describe("a failure's sentence", () => {
  it("has every answer removed, also URL-encoded and inside a returned address", () => {
    const code = "the-code-from-the-page";
    const returned = `http://localhost:1455/callback?code=${code}&state=st4te-v4lue`;
    const raw = [
      `exchange failed for ${returned}`,
      `encoded ${encodeURIComponent(returned)}`,
      `form ${new URLSearchParams({ c: code }).toString()}`,
      `bare ${code} and st4te-v4lue`,
    ].join("\n");
    const sentence = scrubFailure(raw, [returned]);
    expect(sentence).not.toContain(code);
    expect(sentence).not.toContain("st4te-v4lue");
    expect(sentence).not.toContain("localhost:1455/callback");
    expect(sentence).not.toContain("\n");
  });

  it("has the pieces of a pasted answer removed when only one of them is echoed", () => {
    // `code#state`: short, with characters a token run does not hold, echoed without the state.
    const pasted = "AbC.dEf~123#st4te.v4l";
    expect(scrubFailure("Token exchange failed for code AbC.dEf~123", [pasted])).toBe(
      `Token exchange failed for code ${REDACTED}`,
    );
    // A returned page whose fragment carries the values.
    const returned = "https://sign-in.test.invalid/done#code=Xy.9~code-v4l&state=Zz.8~st4te";
    const sentence = scrubFailure("bad code Xy.9~code-v4l (state Zz.8~st4te)", [returned]);
    expect(sentence).toBe(`bad code ${REDACTED} (state ${REDACTED})`);
    // The names of a pasted query stay: they are words a sentence uses.
    expect(scrubFailure("the state did not match", ["code=abcdefgh1&state=ijklmnop2"])).toBe(
      "the state did not match",
    );
  });

  it("has token-shaped runs removed", () => {
    const token = "eyJhbGciOiJIUzI1NiJ9-abcdefghijklmnop_QRSTUV+==";
    const sentence = scrubFailure(`server said: invalid_grant (refresh ${token})`);
    expect(sentence).toBe(`server said: invalid_grant (refresh ${REDACTED})`);
    // A run split by a format character is found whole.
    expect(scrubFailure(`x abcdefghijkl​mnopqrstuvwxyz y`)).toBe(`x ${REDACTED} y`);
  });

  it("is one line within the limit, or a fixed sentence when nothing is left", () => {
    const long = scrubFailure("word ".repeat(200));
    expect(Array.from(long).length).toBe(SIGN_IN_LIMITS.errorChars);
    expect(scrubFailure("  \n ")).toBe(NO_FAILURE_TEXT);
  });

  it("does not remove a short answer, which cannot be told from words", () => {
    expect(scrubFailure("try again", ["a"])).toBe("try again");
  });
});
