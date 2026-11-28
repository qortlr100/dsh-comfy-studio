import { describe, expect, it } from "vitest";
import { MentionKinds } from "./mention-kinds.ts";
import { standIn } from "./testing/support.ts";
import type { MentionKindSpec, ProjectState } from "./types.ts";

const STATE = standIn<ProjectState>({ components: {} });

/**
 * @param kind - a kind.
 * @param describeIt - its describe; by default it knows the ID `known`.
 * @returns a spec of the component `doc`.
 */
function spec(
  kind: string,
  describeIt: MentionKindSpec["describe"] = (_state, id) =>
    id === "known" ? `${kind} known` : null,
): MentionKindSpec {
  return { kind, component: "doc", describe: describeIt };
}

/** @returns the registry with the component `doc`, and the warnings it gave. */
function setup(): { kinds: MentionKinds; warnings: string[] } {
  const warnings: string[] = [];
  const kinds = new MentionKinds(
    (key) => key === "doc",
    (message) => warnings.push(message),
  );
  return { kinds, warnings };
}

describe("MentionKinds", () => {
  it("registers a kind once, lists the kinds in order, and removes one", () => {
    const { kinds } = setup();
    const remove = kinds.register(spec("document"));
    kinds.register(spec("character"));
    expect(kinds.list()).toEqual(["document", "character"]);
    expect(() => kinds.register(spec("document"))).toThrow(
      expect.objectContaining({ code: "kind_exists" }),
    );
    remove();
    expect(kinds.list()).toEqual(["character"]);
    // Removing again, after another owner took the kind, leaves the new one.
    kinds.register(spec("document"));
    remove();
    expect(kinds.list()).toEqual(["character", "document"]);
  });

  it("refuses a reserved kind, a malformed one and an unregistered component", () => {
    const { kinds } = setup();
    for (const kind of ["record", "input", "Document", "doc-ument", "", "9lives"]) {
      expect(() => kinds.register(spec(kind))).toThrow(
        expect.objectContaining({ code: "invalid_params" }),
      );
    }
    expect(() => kinds.register({ ...spec("thing"), component: "nobody" })).toThrow(
      expect.objectContaining({ code: "invalid_params" }),
    );
    expect(kinds.list()).toEqual([]);
  });

  it("describes through the owner, also one that answers later", async () => {
    const { kinds, warnings } = setup();
    kinds.register(spec("document"));
    kinds.register(spec("character", (_state, id) => Promise.resolve(`later ${id}`)));
    expect(await kinds.describe(STATE, "document", "known")).toBe("document known");
    expect(await kinds.describe(STATE, "document", "other")).toBeNull();
    expect(await kinds.describe(STATE, "character", "c1")).toBe("later c1");
    expect(await kinds.describe(STATE, "nothing", "known")).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("answers null and warns when the owner throws", async () => {
    const { kinds, warnings } = setup();
    kinds.register(
      spec("document", () => {
        throw new Error("no blob");
      }),
    );
    expect(await kinds.describe(STATE, "document", "d1")).toBeNull();
    expect(warnings).toEqual(['Mention kind document could not describe "d1": no blob']);
  });
});
