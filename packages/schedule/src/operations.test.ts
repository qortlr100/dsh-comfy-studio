/**
 * Tests of the schedule operations over the real project layer and a fake dsh schedule service: the operation table and
 * the tool descriptions, creating with each target, the refusals before a record is written, dsh's refusal, ownership
 * (update and delete of an ID the project does not own), pause and resume, gone and conflict, delete as a proposal, the
 * list, the records outside the history, the registration while the dsh service is mounted, and IDs that are names of
 * prototype members.
 */
import { describe, expect, it, vi } from "vitest";
import { OTHER_SESSION, SESSION, agentOrigin, defined } from "@cs/project/testing/support";
import { OPERATION_LABELS } from "./strings.ts";
import { inputError } from "./testing/fake.ts";
import { mount, type CallOptions } from "./testing/mount.ts";
import {
  SCHED_AGENT_PRESET,
  SCHED_LIMITS,
  SCHED_OPERATIONS,
  type SchedCreatedReport,
  type SchedDeletedReport,
  type SchedListReport,
  type SchedUpdatedReport,
} from "./types.ts";

const ONCE = "DTSTART:20261201T090000Z\nRRULE:FREQ=DAILY;COUNT=1";
const WEEKDAYS = "DTSTART;TZID=Asia/Seoul:20261201T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";

/** @returns the refusal's code and message of a rejected promise. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof error.code === "string") {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the call to be refused.");
}

/** @returns the number of words in a text. */
function wordsOf(text: string): number {
  return text.split(/\s+/u).filter((word) => word !== "").length;
}

type Fixture = Awaited<ReturnType<typeof mount>>;

/** Create a schedule as the agent; returns its ID. */
async function make(f: Fixture, title = "Morning check", extra: Record<string, unknown> = {}) {
  const result = await f.run(
    SCHED_OPERATIONS.create,
    { title, prompt: "Check the queue.", rrule: ONCE, ...extra },
    { agent: true },
  );
  return f.report<SchedCreatedReport>(result).schedule.id;
}

describe("the operation table", () => {
  it("declares the four operations with their agent values, flags and labels", async () => {
    const f = await mount();
    const specs = f.csProject.listOperations().filter((spec) => spec.component === "sched");
    const table = Object.fromEntries(
      specs.map((spec) => [
        spec.name,
        {
          agent: spec.agent ?? "run",
          readOnly: spec.readOnly === true,
          outside: spec.outsideHistory === true,
        },
      ]),
    );
    expect(table).toEqual({
      "sched.create": { agent: "run", readOnly: false, outside: true },
      "sched.update": { agent: "run", readOnly: false, outside: true },
      "sched.delete": { agent: "propose", readOnly: false, outside: true },
      "sched.list": { agent: "run", readOnly: true, outside: false },
    });
    expect(Object.values(SCHED_OPERATIONS).toSorted()).toEqual(Object.keys(table).toSorted());
    const labels = Object.entries(SCHED_OPERATIONS).map(([key, name]) => [
      name,
      Reflect.get(OPERATION_LABELS, key),
    ]);
    for (const spec of specs) {
      expect([spec.version, spec.resource, spec.deterministic, spec.outputs]).toEqual([
        "1",
        "none",
        false,
        [],
      ]);
      expect(labels).toContainEqual([spec.name, spec.label]);
      expect(wordsOf(spec.description)).toBeLessThanOrEqual(110);
    }
    const create = specs.find((spec) => spec.name === SCHED_OPERATIONS.create);
    expect(create?.description).toContain("stands alone");
    const createParams = JSON.stringify(create?.params);
    expect(createParams).toContain("COUNT=1");
    expect(createParams).toContain("TZID=");
    // The form with placeholders, and no example date that will soon be in the past.
    expect(createParams).toContain("DTSTART:<YYYYMMDD>T<HHMMSS>Z");
    expect(createParams).toContain("must be in the future");
    expect(createParams).toContain("at most once an hour");
    // No calendar date at all: one in the past is refused, and one far ahead would be copied.
    expect(createParams).not.toMatch(/\d{8}T\d{6}/);
    expect(createParams).toContain("<today as YYYYMMDD>");
    const list = specs.find((spec) => spec.name === SCHED_OPERATIONS.list);
    expect(list?.description).toContain("unavailable");
    expect(list?.description).toContain("other_chat");
  });
});

describe("registration", () => {
  it("registers no operation without the dsh schedule service, and the operations appear when it mounts", async () => {
    const f = await mount({ schedule: false });
    expect(f.operationNames()).toEqual([]);
    await f.mountSchedule();
    expect(f.operationNames().toSorted()).toEqual(Object.values(SCHED_OPERATIONS).toSorted());
    await f.unmountSchedule();
    expect(f.operationNames()).toEqual([]);
  });
});

describe("sched.create", () => {
  it("makes a new_once schedule in dsh with the project's folder and preset, and owns it", async () => {
    const f = await mount();
    const result = await f.run(
      SCHED_OPERATIONS.create,
      {
        title: "  Morning check ",
        prompt: " Check the queue. ",
        rrule: `${ONCE.replace("\n", "\r\n")}\r\n`,
      },
      { agent: true },
    );
    const record = f.report<SchedCreatedReport>(result);
    expect(result.record?.status).toBe("done");
    expect(f.fake.creates).toHaveLength(1);
    const call = f.fake.creates[0];
    expect(call?.request).toEqual({
      title: "Morning check",
      prompt: "Check the queue.",
      timing: { kind: "rrule", rrule: ONCE },
      target: {
        kind: "new_once",
        create: {
          cwd: f.csProject.getState(f.project).project.path,
          agentPreset: SCHED_AGENT_PRESET,
        },
      },
    });
    expect(call?.actor).toBe(SESSION);
    expect(call?.signal).toBeInstanceOf(AbortSignal);
    expect(record.next_at).toBe("2030-01-01T09:00:00.000Z");
    expect(record.schedule).toMatchObject({
      id: "sch-1",
      title: "Morning check",
      target: "new_once",
      session: SESSION,
      record: result.record?.id,
    });
    expect(f.slice().items["sch-1"]).toEqual(record.schedule);
  });

  it("targets a new session for `new` and the calling session for `this_session`", async () => {
    const f = await mount();
    await make(f, "A", { target: "new" });
    await make(f, "B", { target: "this_session" });
    const [fresh, here] = f.fake.creates;
    expect(fresh?.request.target).toEqual({
      kind: "new",
      create: {
        cwd: f.csProject.getState(f.project).project.path,
        agentPreset: SCHED_AGENT_PRESET,
      },
    });
    expect(here?.request.target).toEqual({ kind: "session", sessionId: SESSION });
    expect(Object.values(f.slice().items).map((item) => item.target)).toEqual([
      "new",
      "this_session",
    ]);
  });

  it("refuses a call without a session for this_session, and a bad title, prompt or rule", async () => {
    const f = await mount();
    const ok = { title: "T", prompt: "P", rrule: ONCE };
    const noSession = await refusal(
      f.run(SCHED_OPERATIONS.create, { ...ok, target: "this_session" }, { noSession: true }),
    );
    expect(noSession).toEqual({
      code: "invalid_params",
      message: "this_session needs a chat session; use new_once or new.",
    });
    // A view's call without a session may still use the other targets.
    await f.run(SCHED_OPERATIONS.create, ok, { noSession: true });
    expect(f.fake.creates[0]?.actor).toBeUndefined();
    expect(Object.values(f.slice().items)[0]?.session).toBeNull();

    const bad: Array<Record<string, unknown>> = [
      { ...ok, title: "  " },
      { ...ok, title: "a\nb" },
      { ...ok, title: "x".repeat(SCHED_LIMITS.titleChars + 1) },
      { ...ok, prompt: " \n " },
      { ...ok, prompt: "x".repeat(SCHED_LIMITS.promptChars + 1) },
      { ...ok, rrule: "RRULE:FREQ=DAILY" },
      { ...ok, rrule: "RRULE:FREQ=DAILY\nDTSTART:20261201T090000Z" },
      { ...ok, rrule: "DTSTART:20261201T090000Z\n\nRRULE:FREQ=DAILY" },
      { ...ok, rrule: `${ONCE}\nRRULE:FREQ=DAILY` },
      { ...ok, rrule: `DTSTART:20261201T090000Z\nRRULE:${"x".repeat(SCHED_LIMITS.rruleChars)}` },
      { ...ok, target: "elsewhere" },
      { title: "T" },
    ];
    for (const params of bad) {
      expect((await refusal(f.run(SCHED_OPERATIONS.create, params))).code).toBe("invalid_params");
    }
    expect(f.fake.creates).toHaveLength(1);
    expect(
      f.csProject.listRecords(f.project).filter((r) => r.operation === "sched.create"),
    ).toHaveLength(1);
  });

  it("fails the create past 50 live schedules, counted in dsh: an ended one frees a place, a paused one does not, an unreadable one counts", async () => {
    const f = await mount();
    const ids: string[] = [];
    for (let index = 0; index < SCHED_LIMITS.live; index += 1)
      ids.push(await make(f, `S${String(index)}`));
    const [first, second] = ids;
    await f.run(SCHED_OPERATIONS.update, { schedule: defined(first, "first"), active: false });
    const more = { title: "One more", prompt: "P", rrule: ONCE };
    const over = await f.run(SCHED_OPERATIONS.create, more, { agent: true });
    expect(over.record?.status).toBe("failed");
    expect(over.record?.error).toMatchObject({
      code: "schedule_limit",
      message:
        "This project has 50 schedules that are active or paused; at most 50 may be. Pausing one does not free " +
        "a place; deleting one does (cs_sched_delete, a proposal the user decides).",
    });
    expect(f.fake.creates).toHaveLength(SCHED_LIMITS.live);

    f.fake.end(defined(second, "second"));
    const freed = await f.run(SCHED_OPERATIONS.create, more, { agent: true });
    expect(freed.record?.status).toBe("done");
    expect(f.fake.creates).toHaveLength(SCHED_LIMITS.live + 1);

    // A view that fails for another reason than not found counts as live.
    f.fake.throwingViews.add(defined(second, "second"));
    const unreadable = await f.run(SCHED_OPERATIONS.create, more, { agent: true });
    expect(unreadable.record?.error?.message).toContain("has 51 schedules");
    expect(f.fake.creates).toHaveLength(SCHED_LIMITS.live + 1);
  });

  it("reports the owned schedules dsh no longer has as forgotten, and the slice drops them", async () => {
    const f = await mount();
    const deleted = await make(f, "Deleted in dsh");
    const kept = await make(f, "Kept");
    f.fake.forget(deleted);
    const result = await f.run(
      SCHED_OPERATIONS.create,
      { title: "New", prompt: "P", rrule: ONCE },
      { agent: true },
    );
    const report = f.report<SchedCreatedReport>(result);
    expect(report.forgotten).toEqual([deleted]);
    expect(Object.keys(f.slice().items).toSorted()).toEqual([kept, report.schedule.id].toSorted());
    const again = await f.run(SCHED_OPERATIONS.create, { title: "N2", prompt: "P", rrule: ONCE });
    expect(f.report<SchedCreatedReport>(again).forgotten).toEqual([]);
  });

  it(
    "refuses a create once the slice holds 200 schedules, ended ones included, and counts exactly in execute",
    { timeout: 60_000 },
    async () => {
      const f = await mount();
      for (let index = 0; index < SCHED_LIMITS.owned - 1; index += 1)
        f.fake.end(await make(f, `S${String(index)}`));
      // Two creates that both pass the check before the record: the second counts the first in execute.
      const release = f.fake.hold();
      const params = { title: "Last", prompt: "P", rrule: ONCE };
      const firstRun = f.run(SCHED_OPERATIONS.create, params, { agent: true });
      await vi.waitFor(() => {
        expect(f.fake.creates).toHaveLength(SCHED_LIMITS.owned);
      });
      const secondRun = f.run(SCHED_OPERATIONS.create, params, { agent: true });
      release();
      const [made, late] = await Promise.all([firstRun, secondRun]);
      expect(made.record?.status).toBe("done");
      const ownedSentence =
        "This project holds 200 schedules, the most it can (200). Ended schedules still take a place until " +
        "they are deleted (cs_sched_delete, a proposal the user decides).";
      expect(late.record?.error).toMatchObject({ code: "schedule_limit", message: ownedSentence });
      const again = await f.run(SCHED_OPERATIONS.create, params, { agent: true });
      expect(again.record?.error).toMatchObject({ code: "schedule_limit", message: ownedSentence });
      expect(f.fake.creates).toHaveLength(SCHED_LIMITS.owned);

      // The user deletes some in dsh's own screen: the next create finds room and forgets them.
      const gone = Object.keys(f.slice().items).slice(0, 2);
      for (const id of gone) f.fake.forget(id);
      const afterwards = await f.run(SCHED_OPERATIONS.create, params, { agent: true });
      expect(afterwards.record?.status).toBe("done");
      expect(new Set(f.report<SchedCreatedReport>(afterwards).forgotten)).toEqual(new Set(gone));
      expect(Object.keys(f.slice().items)).toHaveLength(SCHED_LIMITS.owned - 1);
    },
  );

  it("ends the record failed with dsh's sentence when dsh refuses, and owns nothing", async () => {
    const f = await mount();
    f.fake.failNext(inputError("not_future", "The schedule has no time in the future."));
    const result = await f.run(
      SCHED_OPERATIONS.create,
      { title: "T", prompt: "P", rrule: ONCE },
      { agent: true },
    );
    expect(result.record?.status).toBe("failed");
    expect(result.record?.error).toMatchObject({
      code: "invalid_params",
      message: "The schedule has no time in the future.",
    });
    expect(f.csProject.getState(f.project).components.sched?.items ?? {}).toEqual({});
  });

  it("waits for dsh and passes the call's stop signal on", async () => {
    const f = await mount();
    const release = f.fake.hold();
    const controller = new AbortController();
    const pending = f.csProject.run({
      ...agentOrigin(),
      project: f.project,
      operation: SCHED_OPERATIONS.create,
      params: { title: "T", prompt: "P", rrule: ONCE },
      inputs: [],
      signal: controller.signal,
    });
    await vi.waitFor(() => {
      expect(f.fake.creates).toHaveLength(1);
    });
    expect(Object.keys(f.csProject.getState(f.project).components.sched?.items ?? {})).toEqual([]);
    release();
    const result = await pending;
    expect(result.record?.status).toBe("done");
    expect(f.fake.creates[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(f.slice().items)).toEqual(["sch-1"]);
  });

  it("hides the cause of any other failure", async () => {
    const f = await mount();
    f.fake.failNext(new Error("ECONNRESET at /srv/secret/path"));
    const result = await f.run(SCHED_OPERATIONS.create, { title: "T", prompt: "P", rrule: ONCE });
    expect(result.record?.status).toBe("failed");
    expect(result.record?.error).toMatchObject({
      code: "schedule_failed",
      message: "The schedule service refused the call.",
    });
    expect(JSON.stringify(result.record)).not.toContain("secret");
  });
});

describe("sched.update", () => {
  it("changes the title, prompt and rule of an owned schedule, and the slice follows the title", async () => {
    const f = await mount();
    const id = await make(f);
    const result = await f.run(
      SCHED_OPERATIONS.update,
      { schedule: id, title: " Evening check ", prompt: "Look again.", rrule: WEEKDAYS },
      { agent: true },
    );
    expect(result.record?.status).toBe("done");
    expect(f.fake.edits[0]?.request).toEqual({
      id,
      action: "update",
      patch: {
        title: "Evening check",
        prompt: "Look again.",
        timing: { kind: "rrule", rrule: WEEKDAYS },
      },
    });
    expect(f.report<SchedUpdatedReport>(result)).toEqual({
      schedule: id,
      title: "Evening check",
      status: "active",
      next_at: "2030-01-01T09:00:00.000Z",
    });
    expect(f.slice().items[id]?.title).toBe("Evening check");
    expect(f.fake.entries.get(id)).toMatchObject({ prompt: "Look again.", rrule: WEEKDAYS });
  });

  it("pauses and resumes with `active`", async () => {
    const f = await mount();
    const id = await make(f);
    const paused = await f.run(SCHED_OPERATIONS.update, { schedule: id, active: false });
    expect(f.fake.edits[0]?.request).toEqual({ id, action: "update", patch: { active: false } });
    expect(f.report<SchedUpdatedReport>(paused)).toMatchObject({ status: "paused", next_at: null });
    const resumed = await f.run(SCHED_OPERATIONS.update, { schedule: id, active: true });
    expect(f.report<SchedUpdatedReport>(resumed)).toMatchObject({ status: "active" });
    expect(f.slice().items[id]?.title).toBe("Morning check");
  });

  it("refuses an ID the project does not own with one sentence, and never asks dsh", async () => {
    const f = await mount();
    await make(f);
    const theirs = f.fake.seed("Made in dsh by the user");
    const sentence = "That is not a schedule of this project. List them with cs_sched_list.";
    for (const schedule of [theirs, "sch-999", "nothing"]) {
      expect(await refusal(f.run(SCHED_OPERATIONS.update, { schedule, active: false }))).toEqual({
        code: "invalid_params",
        message: sentence,
      });
    }
    expect(f.fake.edits).toHaveLength(0);
    expect(f.fake.entries.get(theirs)?.status).toBe("active");
  });

  it("refuses a call that changes nothing or a bad value", async () => {
    const f = await mount();
    const id = await make(f);
    for (const params of [
      { schedule: id },
      { schedule: id, title: "" },
      { schedule: id, rrule: "RRULE:FREQ=DAILY" },
      { schedule: id, active: "no" },
      { title: "T" },
    ]) {
      expect((await refusal(f.run(SCHED_OPERATIONS.update, params))).code).toBe("invalid_params");
    }
    expect(f.fake.edits).toHaveLength(0);
  });

  it("fails with schedule_gone when dsh no longer has it, and schedule_conflict on a conflict", async () => {
    const f = await mount();
    const id = await make(f);
    f.fake.conflictNext();
    const conflict = await f.run(SCHED_OPERATIONS.update, { schedule: id, title: "New" });
    expect(conflict.record?.status).toBe("failed");
    expect(conflict.record?.error?.code).toBe("schedule_conflict");
    f.fake.forget(id);
    const gone = await f.run(SCHED_OPERATIONS.update, { schedule: id, title: "New" });
    expect(gone.record?.status).toBe("failed");
    expect(gone.record?.error).toMatchObject({
      code: "schedule_gone",
      message: "The schedule no longer exists; the user may have deleted it.",
    });
    expect(f.slice().items[id]?.title).toBe("Morning check");
  });

  it("passes dsh's refusal of a rule on as the failed record's sentence", async () => {
    const f = await mount();
    const id = await make(f);
    f.fake.failNext(inputError("invalid_rule", "The rule is not valid."));
    const result = await f.run(SCHED_OPERATIONS.update, { schedule: id, rrule: WEEKDAYS });
    expect(result.record?.error).toMatchObject({
      code: "invalid_params",
      message: "The rule is not valid.",
    });
  });
});

describe("sched.delete", () => {
  it("is not run by an agent directly: it writes a proposal, and accepting deletes in dsh and forgets", async () => {
    const f = await mount();
    const id = await make(f);
    expect(
      (await refusal(f.run(SCHED_OPERATIONS.delete, { schedule: id }, { agent: true }))).code,
    ).toBe("agent_not_allowed");
    expect(f.fake.edits).toHaveLength(0);

    const proposal = await f.propose(SCHED_OPERATIONS.delete, { schedule: id });
    expect(proposal.operation).toBe("proj.propose");
    expect(f.fake.edits).toHaveLength(0);
    expect(f.slice().items[id]).toBeDefined();

    const outcome = await f.decide(proposal.id, "accept");
    expect(f.fake.edits).toHaveLength(1);
    expect(f.fake.edits[0]?.request).toEqual({ id, action: "delete" });
    expect(f.fake.entries.has(id)).toBe(false);
    expect(f.slice().items).toEqual({});
    expect(outcome.result?.record?.status).toBe("done");
    expect(f.report<SchedDeletedReport>(defined(outcome.result, "the accepted run"))).toEqual({
      schedule: id,
      title: "Morning check",
      existed: true,
    });
  });

  it("keeps the schedule when the user rejects the proposal", async () => {
    const f = await mount();
    const id = await make(f);
    const proposal = await f.propose(SCHED_OPERATIONS.delete, { schedule: id });
    await f.decide(proposal.id, "reject");
    expect(f.fake.entries.has(id)).toBe(true);
    expect(f.slice().items[id]).toBeDefined();
  });

  it("forgets a schedule dsh no longer has, with existed false", async () => {
    const f = await mount();
    const id = await make(f);
    f.fake.forget(id);
    const result = await f.run(SCHED_OPERATIONS.delete, { schedule: id });
    expect(result.record?.status).toBe("done");
    expect(f.report<SchedDeletedReport>(result)).toEqual({
      schedule: id,
      title: "Morning check",
      existed: false,
    });
    expect(f.slice().items).toEqual({});
  });

  it("refuses to propose the deletion of a schedule the project does not own", async () => {
    const f = await mount();
    const theirs = f.fake.seed("Made in dsh by the user");
    expect((await refusal(f.propose(SCHED_OPERATIONS.delete, { schedule: theirs }))).code).toBe(
      "invalid_params",
    );
    expect((await refusal(f.run(SCHED_OPERATIONS.delete, { schedule: theirs }))).code).toBe(
      "invalid_params",
    );
    expect(f.fake.edits).toHaveLength(0);
    expect(f.fake.entries.has(theirs)).toBe(true);
  });
});

describe("sched.list", () => {
  it("lists only the owned schedules, newest first, with dsh's facts", async () => {
    const f = await mount();
    const first = await make(f, "First");
    const second = await make(f, "Second", { rrule: WEEKDAYS, prompt: "Second prompt." });
    f.fake.seed("Not ours");
    await f.run(SCHED_OPERATIONS.update, { schedule: first, active: false });
    // A create views the owned schedules to count them; only the list's views count here.
    f.fake.views.splice(0);
    const result = await f.run(SCHED_OPERATIONS.list);
    expect(result.record).toBeNull();
    const report = f.report<SchedListReport>(result);
    expect(report.schedules.map((entry) => entry.id)).toEqual([second, first]);
    expect(report.schedules[0]).toMatchObject({
      title: "Second",
      target: "new_once",
      status: "active",
      rrule: WEEKDAYS,
      prompt: "Second prompt.",
      next_at: "2030-01-01T09:00:00.000Z",
      last_delivered_at: null,
    });
    expect(report.schedules[1]).toMatchObject({ status: "paused", next_at: null });
    expect(f.fake.views.toSorted()).toEqual([first, second].toSorted());
  });

  it("shows a schedule dsh no longer has as gone, one whose read throws as unavailable, and still lists the rest", async () => {
    const f = await mount();
    const kept = await make(f, "Kept");
    const deleted = await make(f, "Deleted in dsh");
    const broken = await make(f, "Broken read");
    f.fake.forget(deleted);
    f.fake.throwingViews.add(broken);
    const report = f.report<SchedListReport>(await f.run(SCHED_OPERATIONS.list));
    const byId = Object.fromEntries(report.schedules.map((entry) => [entry.id, entry]));
    expect(byId[kept]?.status).toBe("active");
    const unread = { rrule: null, prompt: null, next_at: null, last_delivered_at: null };
    expect(byId[deleted]).toMatchObject({ ...unread, status: "gone", title: "Deleted in dsh" });
    expect(byId[broken]).toMatchObject({ ...unread, status: "unavailable", title: "Broken read" });
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  it("rejects when the call is stopped instead of marking schedules unavailable", async () => {
    const f = await mount();
    await make(f);
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      f.csProject.run({
        ...agentOrigin(),
        project: f.project,
        operation: SCHED_OPERATIONS.list,
        params: {},
        inputs: [],
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
  });

  it("answers an empty list for a project without schedules", async () => {
    const f = await mount();
    expect(f.report<SchedListReport>(await f.run(SCHED_OPERATIONS.list))).toEqual({
      schedules: [],
    });
  });
});

describe("the delete proposal", () => {
  it("stores the schedule's ID and its title as the project has it", async () => {
    const f = await mount();
    const id = await make(f, "Morning check");
    const proposal = await f.propose(SCHED_OPERATIONS.delete, { schedule: id, title: "Made up" });
    expect(proposal.params).toMatchObject({
      operation: SCHED_OPERATIONS.delete,
      params: { schedule: id, title: "Morning check" },
    });
  });

  it("refuses a second accept of the same schedule with a sentence for the user", async () => {
    const f = await mount();
    const id = await make(f);
    const first = await f.propose(SCHED_OPERATIONS.delete, { schedule: id });
    const second = await f.propose(
      SCHED_OPERATIONS.delete,
      { schedule: id },
      { session: OTHER_SESSION },
    );
    expect(second.id).not.toBe(first.id);
    await f.decide(first.id, "accept");
    expect(await refusal(f.decide(second.id, "accept"))).toEqual({
      code: "invalid_params",
      message: "This schedule is already deleted.",
    });
    expect(f.fake.edits).toHaveLength(1);
    // An agent still reads the usual sentence.
    expect((await refusal(f.propose(SCHED_OPERATIONS.delete, { schedule: id }))).message).toBe(
      "That is not a schedule of this project. List them with cs_sched_list.",
    );
  });
});

describe("a schedule that delivers into a fixed chat", () => {
  const sentence =
    "This schedule delivers into another chat: only the agent of that chat or the user can change or delete it.";

  it("is changed or deleted by an agent only from that chat; the user is not held to it", async () => {
    const f = await mount();
    const id = await make(f, "Here", { target: "this_session" });
    expect(
      await refusal(
        f.run(
          SCHED_OPERATIONS.update,
          { schedule: id, prompt: "Do something else." },
          { agent: true, session: OTHER_SESSION },
        ),
      ),
    ).toEqual({ code: "invalid_params", message: sentence });
    expect(
      await refusal(
        f.propose(SCHED_OPERATIONS.delete, { schedule: id }, { session: OTHER_SESSION }),
      ),
    ).toEqual({ code: "invalid_params", message: sentence });
    expect(
      await refusal(
        f.run(
          SCHED_OPERATIONS.update,
          { schedule: id, active: false },
          { agent: true, noSession: true },
        ),
      ),
    ).toEqual({ code: "invalid_params", message: sentence });
    expect(f.fake.edits).toHaveLength(0);

    // The agent of the chat it delivers into, and the user from any session or none.
    for (const call of [
      { agent: true },
      { session: OTHER_SESSION },
      { noSession: true },
    ] satisfies CallOptions[]) {
      const result = await f.run(SCHED_OPERATIONS.update, { schedule: id, title: "Here" }, call);
      expect(result.record?.status).toBe("done");
    }
    const proposal = await f.propose(SCHED_OPERATIONS.delete, { schedule: id });
    expect(proposal.operation).toBe("proj.propose");

    // A schedule into a new chat is changed from any chat of the project.
    const shared = await make(f, "Shared");
    const changed = await f.run(
      SCHED_OPERATIONS.update,
      { schedule: shared, title: "Shared 2" },
      { agent: true, session: OTHER_SESSION },
    );
    expect(changed.record?.status).toBe("done");
  });

  it("is listed with other_chat to the agent of another chat", async () => {
    const f = await mount();
    const here = await make(f, "Here", { target: "this_session" });
    const shared = await make(f, "Shared");
    const listFrom = async (session?: string) => {
      const request = await f.toolCall(
        SCHED_OPERATIONS.list,
        {},
        session === undefined ? {} : { session },
      );
      const report = f.report<SchedListReport>(await f.csProject.run(request));
      return Object.fromEntries(report.schedules.map((entry) => [entry.id, entry.other_chat]));
    };
    expect(await listFrom(OTHER_SESSION)).toEqual({ [here]: true, [shared]: false });
    expect(await listFrom()).toEqual({ [here]: false, [shared]: false });
    // A call without an agent (a view's) marks none.
    const plain = f.report<SchedListReport>(
      await f.run(SCHED_OPERATIONS.list, {}, { session: OTHER_SESSION }),
    );
    expect(plain.schedules.map((entry) => entry.other_chat)).toEqual([false, false]);
    expect(plain.schedules.find((entry) => entry.id === here)).toMatchObject({
      status: "active",
      rrule: ONCE,
    });
  });

  it("delivers into the session of the request, which a user's view may name", async () => {
    const f = await mount();
    const result = await f.run(
      SCHED_OPERATIONS.create,
      { title: "There", prompt: "P", rrule: ONCE, target: "this_session" },
      { session: OTHER_SESSION },
    );
    const made = f.report<SchedCreatedReport>(result).schedule;
    expect(made.session).toBe(OTHER_SESSION);
    expect(f.fake.creates[0]?.request.target).toEqual({
      kind: "session",
      sessionId: OTHER_SESSION,
    });
  });
});

describe("a delegated agent", () => {
  const sentence =
    "A delegated agent cannot create, change or delete schedules. Report back to the agent that delegated this " +
    "task instead, and let it decide.";

  it("cannot create, change or delete schedules; a top-level agent and a call without an agent can", async () => {
    const f = await mount();
    const id = await make(f);
    const calls: Array<[string, Record<string, unknown>]> = [
      [SCHED_OPERATIONS.create, { title: "T", prompt: "P", rrule: ONCE }],
      [SCHED_OPERATIONS.update, { schedule: id, active: false }],
      [SCHED_OPERATIONS.delete, { schedule: id }],
    ];
    for (const [operation, params] of calls) {
      for (const depth of [
        { headerDepth: 1 },
        { optionsDepth: 2 },
        { headerDepth: 0, optionsDepth: 1 },
      ]) {
        await expect(f.toolCall(operation, params, depth)).rejects.toMatchObject({
          code: "invalid_params",
          message: sentence,
        });
      }
      for (const fine of [{}, { headerDepth: 0, optionsDepth: 0 }, { noAgent: true }]) {
        await expect(f.toolCall(operation, params, fine)).resolves.toMatchObject({ operation });
      }
    }
    // The list stays open to it.
    await expect(f.toolCall(SCHED_OPERATIONS.list, {}, { headerDepth: 1 })).resolves.toMatchObject({
      operation: SCHED_OPERATIONS.list,
    });
    expect(f.fake.creates).toHaveLength(1);
    expect(f.fake.edits).toHaveLength(0);
  });
});

/** @returns a rule with a start far ahead and these RRULE parts. */
function ruleOf(parts: string): string {
  return `DTSTART:20990101T090000Z\nRRULE:${parts}`;
}

describe("the agent's hourly floor", () => {
  const floor =
    "An agent's schedule repeats at most once an hour: no FREQ=SECONDLY or FREQ=MINUTELY, no BYSECOND, and at " +
    "most one BYMINUTE value. The user can make a denser one in the automation screen.";
  const dense = [
    "FREQ=MINUTELY",
    "freq=secondly",
    "FREQ=Minutely;INTERVAL=90",
    "FREQ=HOURLY;BYSECOND=0",
    "FREQ=HOURLY;BYMINUTE=0,30",
    "FREQ=DAILY;byminute=5, 10",
  ];

  it("refuses an agent's rule denser than hourly in create and update, before dsh", async () => {
    const f = await mount();
    const id = await make(f);
    for (const parts of dense) {
      const rrule = ruleOf(parts);
      expect(
        await refusal(
          f.run(SCHED_OPERATIONS.create, { title: "T", prompt: "P", rrule }, { agent: true }),
        ),
      ).toEqual({ code: "invalid_params", message: floor });
      expect(
        await refusal(f.run(SCHED_OPERATIONS.update, { schedule: id, rrule }, { agent: true })),
      ).toEqual({ code: "invalid_params", message: floor });
    }
    expect(f.fake.creates).toHaveLength(1);
    expect(f.fake.edits).toHaveLength(0);
    for (const parts of [
      "FREQ=HOURLY",
      "FREQ=HOURLY;BYMINUTE=15",
      "FREQ=DAILY;BYHOUR=9,10,11;BYMINUTE=0",
    ]) {
      const result = await f.run(
        SCHED_OPERATIONS.create,
        { title: "T", prompt: "P", rrule: ruleOf(parts) },
        { agent: true },
      );
      expect(result.record?.status).toBe("done");
    }
    // An agent's update that leaves the rule alone is not checked against it.
    const paused = await f.run(
      SCHED_OPERATIONS.update,
      { schedule: id, active: false },
      { agent: true },
    );
    expect(paused.record?.status).toBe("done");
  });

  it("leaves the user's rule to dsh", async () => {
    const f = await mount();
    const made = await f.run(SCHED_OPERATIONS.create, {
      title: "T",
      prompt: "P",
      rrule: ruleOf("FREQ=MINUTELY"),
    });
    expect(made.record?.status).toBe("done");
    const id = f.report<SchedCreatedReport>(made).schedule.id;
    const changed = await f.run(SCHED_OPERATIONS.update, {
      schedule: id,
      rrule: ruleOf("FREQ=HOURLY;BYMINUTE=0,30"),
    });
    expect(changed.record?.status).toBe("done");
  });
});

describe("removing the project", () => {
  it("pauses every owned schedule through dsh, and a schedule dsh lacks or an edit that fails stops nothing", async () => {
    const f = await mount();
    const failing = await make(f, "Failing");
    const deleted = await make(f, "Deleted in dsh");
    const paused = await make(f, "Paused");
    const theirs = f.fake.seed("Not ours");
    f.fake.forget(deleted);
    f.fake.failNext(new Error("edit failed"));
    await f.csProject.removeProject(f.project);
    expect(f.fake.edits.map((call) => call.request)).toEqual(
      [failing, deleted, paused].map((id) => ({
        id,
        action: "update",
        patch: { active: false },
      })),
    );
    expect(f.fake.entries.get(paused)?.status).toBe("paused");
    expect(f.fake.entries.get(failing)?.status).toBe("active");
    expect(f.fake.entries.get(theirs)?.status).toBe("active");
    expect(f.csProject.listProjects()).toEqual([]);
  });

  it("pauses a schedule whose create is still under way when the removal starts, and takes no call after", async () => {
    const f = await mount();
    const release = f.fake.hold();
    const params = { title: "In flight", prompt: "P", rrule: ONCE };
    const creating = f.run(SCHED_OPERATIONS.create, params, { agent: true });
    await vi.waitFor(() => {
      expect(f.fake.creates).toHaveLength(1);
    });
    // The removal waits for the create: its schedule is owned when the listener looks.
    const removing = f.csProject.removeProject(f.project);
    expect((await refusal(f.run(SCHED_OPERATIONS.create, params, { agent: true }))).code).toBe(
      "unknown_project",
    );
    expect(f.fake.edits).toHaveLength(0);
    release();
    expect((await creating).record?.status).toBe("done");
    await removing;
    const [made] = [...f.fake.entries.values()];
    expect(made).toMatchObject({ title: "In flight", status: "paused" });
    expect(f.fake.edits).toHaveLength(1);
  });

  it("does nothing, and throws nothing, while the dsh schedule service is not mounted", async () => {
    const f = await mount();
    await make(f);
    await f.unmountSchedule();
    await f.csProject.removeProject(f.project);
    expect(f.fake.edits).toHaveLength(0);
    expect(f.csProject.listProjects()).toEqual([]);
  });
});

describe("outside the history", () => {
  it("is not undone: undo neither brings a deleted schedule back nor disowns a created one", async () => {
    const f = await mount();
    const kept = await make(f, "Kept");
    const removed = await make(f, "Removed");
    const proposal = await f.propose(SCHED_OPERATIONS.delete, { schedule: removed });
    await f.decide(proposal.id, "accept");
    expect(Object.keys(f.slice().items)).toEqual([kept]);
    await f.csProject.undo(f.project).catch(() => undefined);
    await f.csProject.undo(f.project).catch(() => undefined);
    expect(Object.keys(f.slice().items)).toEqual([kept]);
    expect(f.fake.entries.has(removed)).toBe(false);
  });

  it("writes records that the reducer replays from the project's file", async () => {
    const f = await mount();
    const id = await make(f);
    const records = f.csProject.listRecords(f.project).filter((r) => r.component === "sched");
    expect(records.map((r) => [r.operation, r.status])).toEqual([["sched.create", "done"]]);
    expect(f.slice().items[id]?.record).toBe(records[0]?.id);
  });
});

describe("IDs that are names of prototype members", () => {
  it("refuses them as `schedule` of an update and a delete, and never reaches dsh", async () => {
    const f = await mount();
    await make(f);
    for (const schedule of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(
        (await refusal(f.run(SCHED_OPERATIONS.update, { schedule, active: false }))).message,
      ).toBe("That is not a schedule of this project. List them with cs_sched_list.");
      expect((await refusal(f.run(SCHED_OPERATIONS.delete, { schedule }))).code).toBe(
        "invalid_params",
      );
    }
    expect(f.fake.edits).toHaveLength(0);
  });
});
