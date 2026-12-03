/**
 * Component tests for `@cs/review` mounted on the real project layer with the document component (one mention kind):
 * registration, an agent's review outside the history, the target checks, resolution by the user and by an accepted
 * proposal, and the list.
 */
import { join } from "node:path";
import CsDocument from "@cs/document";
import CsProject, { ProjectError } from "@cs/project";
import type { ProjectId, RecordId, RunRequest } from "@cs/project/types";
import {
  MemoryAssets,
  agentOrigin,
  asError,
  defined,
  standIn,
  tempRoot,
  userOrigin,
} from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it, onTestFinished } from "vitest";
import * as CsReview from "./index.ts";
import {
  REVIEW_OPERATIONS,
  targetKey,
  type ReviewListReport,
  type ReviewSubmitReport,
} from "./types.ts";

async function mount() {
  const root = tempRoot();
  const ctx = new Context();
  onTestFinished(async () => {
    await ctx.fiber.dispose();
  });
  const services = provideChatServices(ctx);
  await ctx
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  ctx.csProject.registerAssetStore(new MemoryAssets());
  await ctx.plugin(CsDocument, {}).await();
  await ctx.plugin(CsReview, {}).await();
  const project: ProjectId = await chatProject(ctx.csProject, services, "Review", userOrigin());
  const csProject = ctx.csProject;
  const request = (
    operation: string,
    params: Record<string, unknown>,
    origin = agentOrigin(),
  ): RunRequest => ({ ...origin, project, operation, params, inputs: [] });
  return {
    csProject,
    project,
    request,
    async run(operation: string, params: Record<string, unknown>, origin = agentOrigin()) {
      return await csProject.run(request(operation, params, origin));
    },
    async refusal(operation: string, params: Record<string, unknown>, origin = agentOrigin()) {
      return asError(
        await csProject.run(request(operation, params, origin)).catch((error: unknown) => error),
        ProjectError,
      );
    },
    slice() {
      return defined(csProject.getState(project).components.review, "review slice");
    },
  };
}

const directionIssue = {
  severity: "major",
  category: "framing",
  detail: "The shot list asks for a close-up; this is a wide shot.",
  fix: "Regenerate as a close-up.",
  root_stage: "direction",
};

/** A review that passes one target. */
function pass(target: string) {
  return { items: [{ target, verdict: "pass" }] };
}

describe("CsReview", () => {
  it("registers submit (run), resolve (propose) outside the history, and a read", async () => {
    const f = await mount();
    const specs = f.csProject.listOperations().filter((spec) => spec.component === "review");
    expect(specs.map((spec) => spec.name).toSorted()).toEqual([
      REVIEW_OPERATIONS.list,
      REVIEW_OPERATIONS.resolve,
      REVIEW_OPERATIONS.submit,
    ]);
    const byName = new Map(specs.map((spec) => [spec.name, spec]));
    expect(byName.get(REVIEW_OPERATIONS.submit)).toMatchObject({
      agent: "run",
      outsideHistory: true,
      pipelineStage: "review",
    });
    expect(byName.get(REVIEW_OPERATIONS.resolve)).toMatchObject({
      agent: "propose",
      outsideHistory: true,
    });
    expect(byName.get(REVIEW_OPERATIONS.resolve)?.pipelineStage).toBeUndefined();
    expect(byName.get(REVIEW_OPERATIONS.list)).toMatchObject({ readOnly: true });
  });

  it("records an agent's review outside the history and computes its verdict", async () => {
    const f = await mount();
    const doc = await f.run("doc.create", { name: "Shot list", content: "1. close-up" });
    const docId = defined(doc.record).id;
    const lineBefore = f.csProject.line(f.project);
    const result = await f.run(REVIEW_OPERATIONS.submit, {
      summary: "Shot 1 misses the shot list.",
      items: [
        { target: `@[Shot list](cs:document/${docId})`, verdict: "pass" },
        { target: "Shot 1", verdict: "fail", issues: [directionIssue] },
        { target: "Shot 2", verdict: "needs_human", note: "Is the colour on brand?" },
      ],
    });
    const record = defined(result.record);
    expect(record.status).toBe("done");
    const report = standIn<ReviewSubmitReport>(result.report);
    expect(report.verdict).toBe("fail");
    expect(report.counts).toEqual({ pass: 1, fail: 1, needs_human: 1 });
    expect(report.items[0]?.target).toBe(`cs:document/${docId}`);
    // Outside the history: the position did not move, and undo leaves the verdicts alone.
    expect(f.csProject.line(f.project).at).toBe(lineBefore.at);
    await f.csProject.undo(f.project);
    const slice = f.slice();
    expect(slice.reviews.map((review) => review.id)).toEqual([record.id]);
    expect(slice.targets[targetKey("shot 1")]).toMatchObject({
      verdict: "fail",
      review: record.id,
    });
    expect(slice.targets[targetKey("shot 2")]).toMatchObject({ verdict: "needs_human" });
  });

  it("refuses reference targets the project does not know", async () => {
    const f = await mount();
    const doc = defined((await f.run("doc.create", { name: "Plan", content: "x" })).record).id;
    expect((await f.refusal(REVIEW_OPERATIONS.submit, pass("cs:document/p404"))).message).toContain(
      "names no document",
    );
    expect((await f.refusal(REVIEW_OPERATIONS.submit, pass("cs:spaceship/s1"))).message).toContain(
      "which nothing in this project resolves",
    );
    expect((await f.refusal(REVIEW_OPERATIONS.submit, pass("cs:record/r404"))).message).toContain(
      "names no record",
    );
    expect((await f.refusal(REVIEW_OPERATIONS.submit, pass("cs:asset"))).message).toContain(
      "is not a cs:<kind>/<id> reference",
    );
    expect(
      (await f.refusal(REVIEW_OPERATIONS.submit, pass("@[a](cs:document/x) and b"))).message,
    ).toContain("not one whole mention");
    expect(f.csProject.getState(f.project).components.review?.reviews).toEqual([]);
    // Known references and free text pass.
    const ok = await f.run(REVIEW_OPERATIONS.submit, {
      items: [
        { target: `cs:document/${doc}`, verdict: "pass" },
        { target: `cs:record/${doc}`, verdict: "pass" },
        { target: "the opening scene", verdict: "pass" },
      ],
    });
    expect(defined(ok.record).status).toBe("done");
  });

  it("lets the user resolve at once, makes an agent propose, and clears on a later pass", async () => {
    const f = await mount();
    const first = defined(
      (
        await f.run(REVIEW_OPERATIONS.submit, {
          items: [
            { target: "Shot 1", verdict: "fail", issues: [directionIssue] },
            {
              target: "Shot 2",
              verdict: "fail",
              issues: [{ ...directionIssue, root_stage: "story" }],
            },
            { target: "Shot 3", verdict: "pass" },
          ],
        })
      ).record,
    ).id;

    // The user's own call runs.
    const byUser = await f.run(REVIEW_OPERATIONS.resolve, { targets: ["shot 1"] }, userOrigin());
    const resolvedBy: RecordId = defined(byUser.record).id;
    expect(f.slice().targets[targetKey("shot 1")]?.resolved_by).toBe(resolvedBy);
    // Nothing open, or a pass: refused.
    expect(
      (await f.refusal(REVIEW_OPERATIONS.resolve, { targets: ["Shot 1"] }, userOrigin())).message,
    ).toContain("no unresolved");
    expect(
      (await f.refusal(REVIEW_OPERATIONS.resolve, { targets: ["Shot 3"] }, userOrigin())).message,
    ).toContain("no unresolved");

    // An agent's call is refused by run and becomes a proposal; nothing changes until it is accepted.
    expect((await f.refusal(REVIEW_OPERATIONS.resolve, { targets: ["Shot 2"] })).code).toBe(
      "agent_not_allowed",
    );
    const proposal = await f.csProject.propose(
      f.request(REVIEW_OPERATIONS.resolve, { targets: ["Shot 2"] }),
    );
    expect(f.slice().targets[targetKey("shot 2")]?.resolved_by).toBeUndefined();
    const decided = await f.csProject.decideProposal(
      f.project,
      proposal.id,
      "accept",
      userOrigin(),
    );
    expect(decided.proposal.status).toBe("accepted");
    expect(f.slice().targets[targetKey("shot 2")]?.resolved_by).toBeDefined();

    // A later review replaces the verdict and drops the resolution.
    await f.run(REVIEW_OPERATIONS.submit, {
      items: [{ target: "shot 1", verdict: "fail", issues: [directionIssue] }],
    });
    expect(f.slice().targets[targetKey("shot 1")]?.resolved_by).toBeUndefined();
    expect(f.slice().targets[targetKey("shot 1")]?.review).not.toBe(first);

    const list = standIn<ReviewListReport>((await f.run(REVIEW_OPERATIONS.list, {})).report);
    expect(list.open.direction.map((entry) => entry.target)).toEqual(["shot 1"]);
    expect(list.open.story).toEqual([]);
    expect(list.recent.map((review) => review.verdict)).toEqual(["fail", "fail"]);
    // The slice names the session that made each review; the agent's list leaves it out.
    expect(f.slice().reviews.at(-1)?.session).toBe(agentOrigin().session);
    expect(list.recent.some((review) => "session" in review)).toBe(false);

    await f.run(REVIEW_OPERATIONS.submit, { items: [{ target: "Shot 1", verdict: "pass" }] });
    expect(CsReview.reviewSummary(f.slice())).toEqual({});
  });

  it("keeps targets named like Object.prototype members, and refuses to resolve one that is not open", async () => {
    const f = await mount();
    const names = ["__proto__", "constructor", "toString"];
    // Nothing reviewed yet: no inherited member counts as an open verdict.
    expect(
      (await f.refusal(REVIEW_OPERATIONS.resolve, { targets: ["constructor"] }, userOrigin()))
        .message,
    ).toContain("no unresolved");

    await f.run(REVIEW_OPERATIONS.submit, {
      items: names.map((target) => ({ target, verdict: "fail", issues: [directionIssue] })),
    });
    const slice = f.slice();
    expect(Object.keys(slice.targets)).toHaveLength(3);
    expect(Object.getPrototypeOf(slice.targets)).toBe(Object.prototype);
    expect(names.map((name) => slice.targets[targetKey(name)]?.target)).toEqual(names);
    const roundTrip: unknown = JSON.parse(JSON.stringify(slice));
    expect(roundTrip).toEqual(slice);

    const list = standIn<ReviewListReport>((await f.run(REVIEW_OPERATIONS.list, {})).report);
    expect(list.open.direction.map((entry) => entry.target)).toEqual(names);
    expect(CsReview.reviewSummary(slice).open_review_issues?.direction).toEqual(names);

    // Resolving one leaves the other two open.
    await f.run(REVIEW_OPERATIONS.resolve, { targets: ["constructor"] }, userOrigin());
    expect(f.slice().targets[targetKey("constructor")]?.resolved_by).toBeDefined();
    expect(CsReview.reviewSummary(f.slice()).open_review_issues?.direction).toEqual([
      "__proto__",
      "toString",
    ]);
    expect(
      (await f.refusal(REVIEW_OPERATIONS.resolve, { targets: ["constructor"] }, userOrigin()))
        .message,
    ).toContain("no unresolved");
  });
});
