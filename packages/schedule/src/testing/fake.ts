/**
 * A fake of the dsh schedule service for the tests of the schedule component: it keeps the schedules it is given in
 * memory, records every call with the arguments the operations passed, and can be told to throw a
 * `ScheduleInputError`-shaped error, to answer not found or conflict, to throw from a view, or to hold a call.
 */
import { brandString } from "@deepseek-ai/dsh-brand";
import type { ScheduleCatalogEntry, ScheduleService } from "@deepseek-ai/dsh-schedule";
import type { SchedulePort } from "../operations.ts";

type Create = Parameters<ScheduleService["create"]>;
type Edit = Parameters<ScheduleService["edit"]>;
type EditResult = Awaited<ReturnType<ScheduleService["edit"]>>;
type ViewResult = Awaited<ReturnType<ScheduleService["view"]>>;
type DshId = Parameters<ScheduleService["view"]>[0]["id"];
type DshSession = NonNullable<Create[1]>;

/** What the fake records of one `create` call. */
export interface CreateCall {
  request: Create[0];
  actor: Create[1];
  signal: Create[2];
}

/** What the fake records of one `edit` call. */
export interface EditCall {
  request: Edit[0];
  actor: Edit[1];
  signal: Edit[2];
}

/** The error a real `ScheduleInputError` is, as far as the operations can tell: an Error with a code. */
export function inputError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** The dsh schedule service in memory. */
export class FakeSchedule implements SchedulePort {
  readonly creates: CreateCall[] = [];
  readonly edits: EditCall[] = [];
  readonly views: string[] = [];
  /** The schedules by ID, as dsh holds them. */
  readonly entries = new Map<string, ScheduleCatalogEntry>();
  /** IDs whose `view` throws. */
  readonly throwingViews = new Set<string>();
  private counter = 0;
  private nextError: Error | null = null;
  private conflict = false;
  private gate: Promise<void> | null = null;

  /** Make the next `create` or `edit` throw this error. */
  failNext(error: Error): void {
    this.nextError = error;
  }

  /** Make the next `edit` answer a conflict. */
  conflictNext(): void {
    this.conflict = true;
  }

  /**
   * Hold the next `create` or `edit` before it answers.
   * @returns the function that lets it go.
   */
  hold(): () => void {
    const held = Promise.withResolvers<void>();
    this.gate = held.promise;
    return () => {
      held.resolve();
    };
  }

  /**
   * Put a schedule into the service as if the user made it in dsh's own screen.
   * @param title - its title.
   * @returns its ID.
   */
  seed(title: string): string {
    const id = this.nextId();
    this.entries.set(
      id,
      this.entryOf(id, title, "Do it.", "DTSTART:20300101T090000Z\nRRULE:FREQ=DAILY"),
    );
    return id;
  }

  /** Remove a schedule behind the project's back, as the user's deleting it in dsh's screen does. */
  forget(id: string): void {
    this.entries.delete(id);
  }

  /** End a schedule, as dsh does after the last time of its rule. */
  end(id: string): void {
    const entry = this.entries.get(id);
    if (entry !== undefined) this.entries.set(id, { ...entry, status: "ended" });
  }

  create(request: Create[0], actor?: Create[1], signal?: Create[2]): Promise<ScheduleCatalogEntry> {
    this.creates.push({ request, actor, signal });
    return this.settled(() => {
      if (request.timing.kind !== "rrule") throw inputError("invalid_selector", "Only rrule.");
      const id = this.nextId();
      const entry = this.entryOf(
        id,
        request.title,
        request.prompt,
        request.timing.rrule,
        request.target,
      );
      this.entries.set(id, entry);
      return entry;
    });
  }

  edit(request: Edit[0], actor?: Edit[1], signal?: Edit[2]): Promise<EditResult> {
    this.edits.push({ request, actor, signal });
    return this.settled((): EditResult => {
      const id = String(request.id);
      const entry = this.entries.get(id);
      if (entry === undefined) return { id: request.id, code: "schedule_not_found" };
      if (this.conflict) {
        this.conflict = false;
        return { id: request.id, code: "schedule_conflict" };
      }
      if (request.action === "delete") {
        this.entries.delete(id);
        return { id: request.id, deleted: true };
      }
      const patch = request.patch;
      const changed: ScheduleCatalogEntry = {
        ...entry,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.timing?.kind === "rrule" ? { rrule: patch.timing.rrule } : {}),
        ...(patch.active === undefined ? {} : { status: patch.active ? "active" : "paused" }),
      };
      this.entries.set(id, changed);
      return changed;
    });
  }

  view(request: { id: DshId }): Promise<ViewResult> {
    const id = String(request.id);
    this.views.push(id);
    if (this.throwingViews.has(id))
      return Promise.reject(new Error("storage failure: secret detail"));
    return Promise.resolve(this.entries.get(id) ?? { id: request.id, code: "schedule_not_found" });
  }

  private nextId(): string {
    this.counter += 1;
    return `sch-${String(this.counter)}`;
  }

  private entryOf(
    id: string,
    title: string,
    prompt: string,
    rrule: string,
    request?: Create[0]["target"],
  ): ScheduleCatalogEntry {
    const target: ScheduleCatalogEntry["target"] =
      request?.kind === "session"
        ? { kind: "session", sessionId: request.sessionId }
        : request?.kind === "new"
          ? { kind: "new", create: request.create ?? {} }
          : {
              kind: "new_once",
              sessionId: brandString<DshSession>(`reserved-${id}`),
              create: request?.create ?? {},
            };
    return {
      kind: "rrule",
      id: brandString<DshId>(id),
      title,
      prompt,
      rrule,
      scheduledAt: "2030-01-01T09:00:00.000Z",
      target,
      involvedSessionIds: [],
      status: "active",
    };
  }

  /** Run `work` after a held call is let go; a failure set by `failNext` replaces the work. */
  private async settled<T>(work: () => T): Promise<T> {
    const gate = this.gate;
    this.gate = null;
    if (gate !== null) await gate;
    const error = this.nextError;
    this.nextError = null;
    if (error !== null) throw error;
    return work();
  }
}
