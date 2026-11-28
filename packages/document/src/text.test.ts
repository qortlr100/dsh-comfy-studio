/** Tests of the pure text helpers: names, kinds, addresses, files and lengths. */
import { describe, expect, it } from "vitest";
import {
  checkCallLength,
  checkUrl,
  cleanName,
  decodeBlob,
  decodeFile,
  defaultLinkTitle,
  encodeText,
  kindFromName,
  mimeOf,
  nameFromFile,
  wellFormed,
} from "./text.ts";
import { DOC_LIMITS } from "./types.ts";

describe("names", () => {
  it("trims, and refuses an empty, multi-line or too long name", () => {
    expect(cleanName("  Plan  ")).toBe("Plan");
    expect(cleanName("x".repeat(200))).toHaveLength(200);
    for (const bad of ["", " \t ", "a\nb", "a\rb", "a b", "a b", "x".repeat(201)]) {
      expect(() => cleanName(bad)).toThrow(/name|line/u);
    }
  });

  it("makes a name from a file name", () => {
    expect(nameFromFile("a\nb.md")).toBe("a b.md");
    expect(nameFromFile("  \n ")).toBe("Document");
    expect(nameFromFile("n".repeat(300))).toHaveLength(200);
  });

  it("takes `.txt` in any case as text and everything else as Markdown", () => {
    expect(kindFromName("a.txt")).toBe("text");
    expect(kindFromName("A.TXT ")).toBe("text");
    expect(kindFromName("a.md")).toBe("markdown");
    expect(kindFromName("txt")).toBe("markdown");
    expect(mimeOf("text")).toBe("text/plain");
    expect(mimeOf("markdown")).toBe("text/markdown");
  });
});

describe("addresses", () => {
  it("keeps http and https addresses trimmed and normalised", () => {
    expect(checkUrl(" https://example.com/a?b=c#d ")).toBe("https://example.com/a?b=c#d");
    expect(checkUrl("http://localhost:3000")).toBe("http://localhost:3000/");
    expect(checkUrl("http:example.com")).toBe("http://example.com/");
  });

  it("refuses control and bidirectional control characters in an address and in a name", () => {
    // Built from code points so that the file itself holds no invisible characters.
    const hidden = [0x07, 0x85, 0x202e, 0x2066, 0x2069, 0x200e, 0x200f].map((code) =>
      String.fromCodePoint(code),
    );
    for (const char of hidden) {
      expect(() => checkUrl(`https://example.com/a${char}b`)).toThrow("control");
      expect(() => cleanName(`a${char}b`)).toThrow("control");
    }
    expect(() => cleanName("a\tb")).toThrow("control");
    expect(cleanName("日本語 ✓")).toBe("日本語 ✓");
  });

  it("refuses other schemes, credentials, whitespace, nonsense and long addresses", () => {
    for (const bad of [
      "ftp://example.com",
      "mailto:a@example.com",
      "https://a:b@example.com",
      "https://a@example.com",
      "https://exa mple.com",
      "example.com",
      "",
      `https://example.com/${"p".repeat(DOC_LIMITS.urlChars)}`,
    ]) {
      expect(() => checkUrl(bad)).toThrow();
    }
  });

  it("titles a link by its host and path, cut to the name limit", () => {
    expect(defaultLinkTitle("https://example.com/")).toBe("example.com");
    expect(defaultLinkTitle("https://example.com:81/a/b?x=1")).toBe("example.com:81/a/b");
    expect(defaultLinkTitle(`https://example.com/${"p".repeat(400)}`)).toHaveLength(200);
  });
});

describe("files and texts", () => {
  it("decodes strict UTF-8 and strips one leading byte order mark", () => {
    expect(decodeFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe("hi");
    expect(decodeFile(encodeText("가나"))).toBe("가나");
    expect(decodeFile(new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x68]))).toBe("﻿h");
  });

  it("refuses invalid UTF-8, NUL, and too long a text", () => {
    expect(() => decodeFile(new Uint8Array([0xff]))).toThrow("UTF-8");
    expect(() => decodeFile(new Uint8Array([0xc3]))).toThrow("UTF-8");
    expect(() => decodeFile(encodeText("a\u0000"))).toThrow("NUL");
    expect(() => decodeFile(encodeText("a".repeat(DOC_LIMITS.contentChars + 1)))).toThrow(
      "2000000",
    );
  });

  it("round-trips a text through its bytes, replacing lone surrogates first", () => {
    expect(decodeBlob(encodeText("😀 text"))).toBe("😀 text");
    expect(decodeBlob(encodeText(wellFormed("a\uDC00")))).toBe("a�");
    expect(decodeBlob(encodeText("﻿kept"))).toBe("﻿kept");
  });

  it("limits what one call carries", () => {
    expect(() => {
      checkCallLength(DOC_LIMITS.callChars);
    }).not.toThrow();
    expect(() => {
      checkCallLength(DOC_LIMITS.callChars + 1);
    }).toThrow("100000");
  });
});
