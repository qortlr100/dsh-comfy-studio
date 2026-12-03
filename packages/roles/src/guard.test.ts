/**
 * The roles' call guard: rule 1 (only the producer and the director make results), rule 2 (only the reviewer records
 * verdicts), rule 3 (production waits while a story or direction rejection is open), for every role, the general
 * preset and foreign presets, delegated or not.
 */
import type { AgentCallInfo, PipelineStage, ProjectState } from "@cs/project";
import { standIn } from "@cs/project/testing/support";
import type { RecordId, SessionId } from "@cs/project/types";
import {
  targetKey,
  type ReviewSlice,
  type ReviewStage,
  type ReviewTargetState,
} from "@cs/review/types";
import { describe, expect, it } from "vitest";
import { NAMED_TARGETS, refuseCall } from "./guard.ts";
import { GENERAL_PRESET, ROLE_IDS, ROLE_PRESETS, type RoleId } from "./types.ts";

/** A target's current verdict: a `fail` with one issue of each given stage, unless stated otherwise. */
function target(
  name: string,
  stages: ReviewStage[],
  extra: Partial<ReviewTargetState> = {},
): ReviewTargetState {
  return {
    target: name,
    review: standIn<RecordId>("r1"),
    verdict: "fail",
    issues: stages.map((stage) => ({
      severity: "major",
      category: "c",
      detail: "d",
      root_stage: stage,
    })),
    ...extra,
  };
}

/** A review slice holding the targets. */
function slice(...targets: ReviewTargetState[]): ReviewSlice {
  return {
    reviews: [],
    targets: Object.fromEntries(targets.map((state) => [targetKey(state.target), state])),
  };
}

/**
 * A call as the project layer gives it to a guard.
 * @param presetId - the session's preset.
 * @param pipelineStage - the operation's stage.
 * @param options - whether the session is delegated, and the review slice (none by default).
 * @returns the call.
 */
function call(
  presetId: string | null,
  pipelineStage: PipelineStage | undefined,
  options: { delegated?: boolean; review?: ReviewSlice } = {},
): AgentCallInfo {
  return {
    operation: pipelineStage === "review" ? "review.submit" : "gen.run",
    pipelineStage,
    session: {
      id: standIn<SessionId>("s1"),
      presetId,
      delegated: options.delegated ?? false,
    },
    state: standIn<ProjectState>({
      components: options.review === undefined ? {} : { review: options.review },
    }),
  };
}

const DELEGATION = [false, true];

describe("refuseCall", () => {
  it("never refuses the general preset, foreign presets or an unknown preset, whatever the stage and the review", () => {
    const held = slice(target("cs:document/d1", ["story"]), target("shot 2", ["direction"]));
    for (const preset of [GENERAL_PRESET, "standard", "minimal", null]) {
      for (const stage of ["production", "review", undefined] as const) {
        for (const delegated of DELEGATION)
          expect(refuseCall(call(preset, stage, { delegated, review: held }))).toBeNull();
      }
    }
  });

  it("never refuses an operation that declares no stage, for any role", () => {
    const held = slice(target("cs:document/d1", ["story"]));
    for (const role of ROLE_IDS) {
      for (const delegated of DELEGATION)
        expect(
          refuseCall(call(ROLE_PRESETS[role], undefined, { delegated, review: held })),
        ).toBeNull();
    }
  });

  it("rule 1: refuses production to the writer, the planner and the reviewer, and lets the producer and the director make results", () => {
    const allowed: RoleId[] = ["producer", "director"];
    for (const role of ROLE_IDS) {
      for (const delegated of DELEGATION) {
        const reason = refuseCall(call(ROLE_PRESETS[role], "production", { delegated }));
        if (allowed.includes(role)) {
          expect(reason).toBeNull();
          continue;
        }
        expect(reason).toContain(`As the ${role} (${ROLE_PRESETS[role]}) you do not make`);
        expect(reason).toContain("that is the producer's work");
        expect(reason).toContain(delegated ? "say in your report" : "tell the user");
      }
    }
  });

  it("rule 2: refuses review verdicts to every role but the reviewer, the director included", () => {
    for (const role of ROLE_IDS) {
      for (const delegated of DELEGATION) {
        const reason = refuseCall(call(ROLE_PRESETS[role], "review", { delegated }));
        if (role === "reviewer") {
          expect(reason).toBeNull();
          continue;
        }
        expect(reason).toContain(
          `As the ${role} (${ROLE_PRESETS[role]}) you do not record review verdicts`,
        );
        if (role === "director")
          expect(reason).toContain("Delegate the review to the reviewer (cs-reviewer)");
      }
    }
  });

  it("rule 3: holds production for the producer and the director while a story or direction rejection is open", () => {
    const held = slice(target("cs:document/script", ["story", "production"]));
    for (const role of ["producer", "director"] as const) {
      for (const delegated of DELEGATION) {
        const reason = refuseCall(
          call(ROLE_PRESETS[role], "production", { delegated, review: held }),
        );
        expect(reason).toContain("Production is on hold");
        expect(reason).toContain(
          "the story, which the writer (cs-writer) must fix (cs:document/script)",
        );
        expect(reason).not.toContain("planner");
        expect(reason).toContain(
          "when the reviewer reviews it again and passes it, or when the user marks it resolved",
        );
        if (role === "director") expect(reason).toContain("Have those roles fix their part first");
        else
          expect(reason).toContain(delegated ? "report the hold to the director" : "tell the user");
      }
    }
    // A review is never held: the reviewer must be able to pass the fixed target.
    expect(refuseCall(call(ROLE_PRESETS.reviewer, "review", { review: held }))).toBeNull();
  });

  it("rule 3: names both stages with their fixers, and cuts each list to a few targets", () => {
    const story = Array.from({ length: NAMED_TARGETS + 2 }, (_, index) =>
      target(`story ${String(index + 1)}`, ["story"]),
    );
    const reason = refuseCall(
      call(ROLE_PRESETS.producer, "production", {
        review: slice(...story, target("shot 9", ["direction"])),
      }),
    );
    expect(reason).toContain(
      "the story, which the writer (cs-writer) must fix (story 1, story 2, story 3 and 2 more) and to " +
        "the direction, which the planner (cs-planner) must fix (shot 9)",
    );
  });

  it("rule 3: lets production go on when the open rejections are production's own, resolved, passed or need a person", () => {
    const review = slice(
      target("shot 1", ["production"]),
      target("shot 2", ["story"], { resolved_by: standIn<RecordId>("r2") }),
      target("shot 3", [], { verdict: "pass" }),
      target("shot 4", ["direction"], { verdict: "needs_human" }),
    );
    for (const role of ["producer", "director"] as const)
      expect(refuseCall(call(ROLE_PRESETS[role], "production", { review }))).toBeNull();
    // Without the review component there is nothing to hold on.
    expect(refuseCall(call(ROLE_PRESETS.producer, "production"))).toBeNull();
  });
});
