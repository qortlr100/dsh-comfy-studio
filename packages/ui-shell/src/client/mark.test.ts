import { describe, expect, it } from "vitest";
import {
  FAVICON_FILL,
  FAVICON_HREF,
  FAVICON_LETTER,
  FAVICON_SVG,
  MARK_LETTER,
  MARK_VIEW_BOX,
} from "./mark.ts";

describe("the favicon", () => {
  it("is the mark's geometry with literal colours, no CSS variables", () => {
    expect(FAVICON_SVG).toContain(`viewBox="${MARK_VIEW_BOX}"`);
    expect(FAVICON_SVG).toContain(`d="${MARK_LETTER}"`);
    expect(FAVICON_SVG).toContain(`fill="${FAVICON_FILL}"`);
    expect(FAVICON_SVG).toContain(`stroke="${FAVICON_LETTER}"`);
    expect(FAVICON_SVG).not.toContain("var(");
    expect(FAVICON_SVG.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  });

  it("is a data URL that decodes back to the SVG", () => {
    const prefix = "data:image/svg+xml,";
    expect(FAVICON_HREF.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(FAVICON_HREF.slice(prefix.length))).toBe(FAVICON_SVG);
    // Nothing that would end an attribute or start a fragment survives unescaped.
    expect(FAVICON_HREF.slice(prefix.length)).not.toMatch(/["'<>#\s]/);
  });
});
