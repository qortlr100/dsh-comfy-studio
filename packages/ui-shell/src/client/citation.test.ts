import {
  citationUri as grammarUri,
  formatCitation as grammarFormat,
  parsePromptCitations,
} from "@cs/project/grammar";
import { describe, expect, it } from "vitest";
import { citationUri, formatCitation } from "./citation.ts";

describe("citation", () => {
  it("matches @cs/project/grammar across special characters and whitespace", () => {
    const cases: Array<[string, string, string]> = [
      ["red.png", "asset", "asset_123"],
      ["Hero [Draft]\n(v2)", "character", "char/a(b)%c"],
      ["", "document", "doc 1"],
      ["주인공 · 클로즈업", "workflow", "wf_01"],
      ["배치 #1", "record", "rec_42"],
    ];
    for (const [label, kind, id] of cases) {
      expect(citationUri(kind, id)).toBe(grammarUri(kind, id));
      const formatted = formatCitation(label, kind, id);
      expect(formatted).toBe(grammarFormat(label, kind, id));
      const [parsed] = parsePromptCitations(formatted);
      expect(parsed).toMatchObject({
        uri: citationUri(kind, id),
      });
    }
  });
});
