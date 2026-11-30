/**
 * Chat attachments of text kinds become project documents. A Markdown or plain-text file (`.md`, `.markdown`, `.txt`)
 * that a person attaches to a message in a project's chat is read from DSH's attachment store and made a document by
 * `doc.import`, which the user runs (`surface: "chat"`): the person attached it, so it is theirs. Images, videos and
 * sounds are the asset component's (`@cs/asset`); any other file stays where it is.
 *
 * It is wired like the asset component's intake: the work starts from the `agent/pre-step` listener, which waits for
 * it before it calls `next()`, so the project layer's own listener already sees the finished `doc.import` record, and
 * the session's tool calls wait for it too (`csProject.holdToolCalls`). After `next()` the listener adds one short
 * note to the step, `cs-attachments`, that tells the agent which document each attachment became and which attachments
 * were skipped and why. Nothing here fails or blocks a step: a skipped file, a refused import and a thrown error are
 * logged and told to the agent, and the step goes on.
 *
 * The same content is not made a document twice: an attachment whose name and text equal those of a document the
 * project already has is reported as that document. The text is compared as `doc.import` would store it (strict
 * UTF-8, no leading byte order mark), the name as `doc.import` would give it. A person who edited the document since
 * gets a second one for the same file; the text has changed, so it is not the same content.
 *
 * The file's name and text are data: they go to a record's params, a blob and a message, never into anything that is
 * executed.
 *
 * @module @cs/document/chat-attachments
 */
import { open } from "node:fs/promises";
import { ProjectError } from "@cs/project";
import type { AssetId, ProjectId, ProjectState, RunRequest, RunResult } from "@cs/project";
import type { SessionId } from "@cs/project/types";
import type { Context } from "@deepseek-ai/cordis";
import type { PreStepDecision } from "@deepseek-ai/dsh-agent";
import type { AttachmentStore } from "@deepseek-ai/dsh-attachment";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  createUserMessage,
  type ContextFormed,
  type FileBlock,
  type UserMessage,
} from "@deepseek-ai/dsh-llm";
import { sliceOf } from "./read.ts";
import { decodeFile, kindFromName, mimeOf, nameFromFile } from "./text.ts";
import { DOC_LIMITS, DOC_OPERATIONS, type DocItem } from "./types.ts";

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    /** The note that tells the agent what became of the text files the user attached to a message. */
    "cs-attachments": { kind: "cs-attachments" } & Extract<ContextFormed, { form: "snapshot" }>;
  }
}

/** The message source kind of the note. */
export const ATTACHMENTS_KIND = "cs-attachments";

/** The line before the list of the note. */
export const NOTE_HEAD =
  "Text files the user attached to this message, taken into the project as documents:";

/** The lookup of DSH's attachment service that this module uses. */
export type AttachmentPaths = Pick<AttachmentStore, "fileHostPath">;

/** What the document intake needs from the host. */
export interface ChatDocumentDeps {
  /** The project of a chat session, or null. */
  sessionProject(session: SessionId): ProjectId | null;
  /** Make the session's next tool calls wait for `work`. */
  holdToolCalls(session: SessionId, work: Promise<unknown>): void;
  /** Run an operation through the project layer. */
  run(request: RunRequest): Promise<RunResult>;
  /** The current state of a project. */
  state(project: ProjectId): ProjectState;
  /** The whole current text of a document; null for a link and for a text that cannot be read. */
  readText(item: DocItem): string | null;
  /** DSH's attachment service, or undefined while it is not mounted. */
  attachments(): AttachmentPaths | undefined;
  /**
   * Store the bytes of a file in the project's folder, outside the asset library, so that `doc.import` can take them
   * as its input.
   * @returns the asset ID; undefined when no asset component can store it.
   */
  stage(
    project: ProjectId,
    bytes: Uint8Array,
    meta: { mime: string; name: string },
  ): AssetId | undefined;
  /** Told about an attachment that is skipped and an import that fails. */
  warn(message: string): void;
}

/** What became of one attachment. */
export type AttachmentOutcome =
  | { kind: "imported"; name: string; document: string }
  | { kind: "existing"; name: string; document: string }
  | { kind: "skipped"; name: string; reason: string };

/** How long the pre-step waits for an import before the step goes on without it. */
export const CHAT_IMPORT_WAIT_MS = 30_000;

/** The extensions of the files that become documents, lower case. */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(["md", "markdown", "txt"]);

/** The most attachments one step takes in; the rest are skipped with a reason. */
const STEP_LIMIT = 10;

/** Control characters (C0 and C1) and the Unicode bidirectional controls. */
const HIDDEN_CONTROL = /[\p{Cc}\p{Bidi_Control}]/gu;

/**
 * @param name - a file name.
 * @returns whether its extension (any case) is one of {@link TEXT_EXTENSIONS}.
 */
export function isTextAttachment(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * @param name - an attachment's name.
 * @returns the document name `doc.import` gives it: control and text-direction characters and path separators become
 *   `_`, then {@link nameFromFile}.
 */
function documentName(name: string): string {
  return nameFromFile(name.replaceAll(HIDDEN_CONTROL, "_").replaceAll(/[/\\]/gu, "_"));
}

/** One attachment to take in. */
interface Taken {
  /** The document name. */
  name: string;
  block: FileBlock;
}

/**
 * @param messages - the step's new user messages.
 * @returns the text file blocks of the messages the person typed, in order.
 */
function takenFiles(messages: readonly UserMessage[]): Taken[] {
  const taken: Taken[] = [];
  for (const message of messages) {
    if (message.source.kind !== "user") continue;
    for (const block of message.content) {
      if (block.type === "file" && isTextAttachment(block.attachment.name)) {
        taken.push({ name: documentName(block.attachment.name), block });
      }
    }
  }
  return taken;
}

/**
 * @param error - a thrown value.
 * @returns its message.
 */
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @returns the refusal for a file over the limit. */
function tooLarge(): ProjectError {
  return new ProjectError(
    "invalid_inputs",
    `it is larger than ${String(DOC_LIMITS.fileBytes / (1024 * 1024))} MiB`,
  );
}

/**
 * @param path - a file.
 * @param limit - the most bytes.
 * @returns the file's bytes.
 * @throws ProjectError `invalid_inputs` when the file has more than the limit; Error when it cannot be read.
 */
async function readLimited(path: string, limit: number): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size > limit) throw tooLarge();
    const bytes = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      const { bytesRead } = await handle.read(bytes, filled, size - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return bytes.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

/**
 * The text of the note.
 * @param outcomes - what became of the step's attachments.
 * @returns the note, in English; null when there is nothing to say.
 */
export function noteText(outcomes: readonly AttachmentOutcome[]): string | null {
  if (outcomes.length === 0) return null;
  const lines = outcomes.map((outcome) => {
    const name = JSON.stringify(outcome.name);
    if (outcome.kind === "imported") {
      return `- ${name}: document ${outcome.document} (cs:document/${outcome.document}). Read it with cs_doc_read.`;
    }
    if (outcome.kind === "existing") {
      return `- ${name}: already the project's document ${outcome.document} (same name and text); nothing new was made.`;
    }
    return `- ${name}: not imported: ${outcome.reason}.`;
  });
  return [NOTE_HEAD, ...lines].join("\n");
}

/**
 * Wait until `work` settles, `signal` aborts, or `limitMs` passes; the timer and the abort listener are removed on
 * every path.
 * @param work - a promise that never rejects.
 * @param signal - the step's signal.
 * @param limitMs - the longest wait.
 * @returns whether `work` settled within the wait.
 */
async function boundedWait(
  work: Promise<unknown>,
  signal: AbortSignal,
  limitMs: number,
): Promise<boolean> {
  if (signal.aborted) return false;
  const stopped = Promise.withResolvers<boolean>();
  const onAbort = (): void => {
    stopped.resolve(false);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    stopped.resolve(false);
  }, limitMs);
  try {
    return await Promise.race([work.then(() => true), stopped.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

/** The imports of chat attachments, one chain per project. */
export class ChatDocuments {
  /**
   * The project → its import that has not settled yet; a later import of the project, from any of its chats, chains
   * after it. The chain is per project, not per session, because "does the project already have this document" and
   * the import that follows must not interleave with another chat's: two chats that attach the same file at the same
   * moment would both find no such document and make two. Never rejects.
   */
  private readonly pending = new Map<ProjectId, Promise<unknown>>();

  private readonly deps: ChatDocumentDeps;

  constructor(deps: ChatDocumentDeps) {
    this.deps = deps;
  }

  /**
   * Start taking in the text files of a step's user messages, after any import of the project that has not settled,
   * and make the session's tool calls wait for it. Nothing happens for a session without a project or messages
   * without text files.
   * @param session - the chat session.
   * @param messages - the step's new user messages.
   * @returns what became of the attachments, a promise that never rejects; null when there is nothing to take in.
   */
  begin(session: SessionId, messages: readonly UserMessage[]): Promise<AttachmentOutcome[]> | null {
    try {
      const taken = takenFiles(messages);
      if (taken.length === 0) return null;
      const project = this.deps.sessionProject(session);
      if (project === null) return null;
      const previous = this.pending.get(project) ?? Promise.resolve();
      const work = previous
        .then(() => this.importAll(session, project, taken))
        .catch((error: unknown): AttachmentOutcome[] => {
          this.deps.warn(
            `could not import the chat documents of session ${session}: ${reason(error)}`,
          );
          return [];
        });
      this.pending.set(project, work);
      // `work` never rejects, so the promise `finally` returns never rejects either.
      void work.finally(() => {
        if (this.pending.get(project) === work) this.pending.delete(project);
      });
      this.deps.holdToolCalls(session, work);
      return work;
    } catch (error) {
      this.deps.warn(
        `could not start importing the chat documents of session ${session}: ${reason(error)}`,
      );
      return null;
    }
  }

  /**
   * @param session - the chat session.
   * @param project - its project.
   * @param taken - the attachments, in message order.
   * @returns what became of each, in order.
   */
  private async importAll(
    session: SessionId,
    project: ProjectId,
    taken: Taken[],
  ): Promise<AttachmentOutcome[]> {
    const outcomes: AttachmentOutcome[] = [];
    for (const [index, item] of taken.entries()) {
      outcomes.push(
        index >= STEP_LIMIT
          ? this.skip(item.name, `at most ${String(STEP_LIMIT)} files are taken in at once`)
          : await this.importOne(session, project, item),
      );
    }
    return outcomes;
  }

  /**
   * @param name - the attachment's document name.
   * @param why - the reason.
   * @returns the skipped outcome; the reason is logged too.
   */
  private skip(name: string, why: string): AttachmentOutcome {
    this.deps.warn(`chat attachment ${name} is not imported as a document: ${why}`);
    return { kind: "skipped", name, reason: why };
  }

  /**
   * @param session - the chat session.
   * @param project - the project.
   * @param item - one attachment.
   * @returns what became of it.
   */
  private async importOne(
    session: SessionId,
    project: ProjectId,
    item: Taken,
  ): Promise<AttachmentOutcome> {
    const { name, block } = item;
    try {
      const attachments = this.deps.attachments();
      if (attachments === undefined) return this.skip(name, "no attachment service is mounted");
      if (block.attachment.bytes > DOC_LIMITS.fileBytes) throw tooLarge();
      const path = attachments.fileHostPath(block.attachment);
      if (path === undefined) return this.skip(name, "the attachment is not kept on this machine");
      const bytes = await readLimited(path, DOC_LIMITS.fileBytes);
      const text = decodeFile(bytes);
      const existing = this.existing(project, name, text);
      if (existing !== null) return { kind: "existing", name, document: existing };
      const file = this.deps.stage(project, bytes, {
        mime: mimeOf(kindFromName(name)),
        name,
      });
      if (file === undefined) return this.skip(name, "the project cannot store files");
      const result = await this.deps.run({
        project,
        operation: DOC_OPERATIONS.import,
        params: { name },
        inputs: [{ role: "file", ref: { asset: file } }],
        actor: "user",
        surface: "chat",
        session,
        turn: null,
        tool_call: null,
        intent: `import chat attachment ${name}`,
      });
      const record = result.record;
      if (record === null || record.status !== "done") {
        return this.skip(name, record?.error?.message ?? "the import did not finish");
      }
      return { kind: "imported", name, document: record.id };
    } catch (error) {
      return this.skip(name, reason(error));
    }
  }

  /**
   * @param project - the project.
   * @param name - a document name.
   * @param text - a text.
   * @returns the ID of a document of the project with that name and that current text; null when there is none.
   */
  private existing(project: ProjectId, name: string, text: string): string | null {
    for (const item of Object.values(sliceOf(this.deps.state(project)).items)) {
      if (item.name === name && item.kind !== "link" && this.deps.readText(item) === text) {
        return item.id;
      }
    }
    return null;
  }
}

/**
 * Register the `agent/pre-step` listener that takes in the text files of each step's user messages, waits for it
 * before the rest of the step's pre-step runs, and adds the note to the step. It is prepended, like the asset
 * component's, so it starts before the listeners registered earlier.
 * @param ctx - the plugin's context; disposing it removes the listener.
 * @param deps - what the intake needs.
 * @param waitMs - the longest wait of one step for an import; {@link CHAT_IMPORT_WAIT_MS} by default.
 * @returns the intake, for tests.
 */
export function registerChatDocuments(
  ctx: Context,
  deps: ChatDocumentDeps,
  waitMs: number = CHAT_IMPORT_WAIT_MS,
): ChatDocuments {
  const intake = new ChatDocuments(deps);
  ctx.on(
    "agent/pre-step",
    async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
      const batch = intake.begin(brandString<SessionId>(agent.id), messages);
      if (batch === null) return next();
      const settled = await boundedWait(batch, signal, waitMs);
      if (!settled && !signal.aborted) {
        deps.warn(
          `the chat documents of session ${agent.id} are still being imported after ${String(waitMs)} ms; ` +
            "the step goes on without them",
        );
      }
      const decision = await next();
      if (!settled || decision.kind === "reject" || signal.aborted) return decision;
      try {
        const text = noteText(await batch);
        if (text === null) return decision;
        const message = createUserMessage({
          content: [{ type: "text", text }],
          source: {
            kind: ATTACHMENTS_KIND,
            form: "snapshot",
            sections: [{ name: ATTACHMENTS_KIND, text }],
          },
        });
        let last = decision.messages.findLastIndex((entry) => messages.includes(entry));
        if (last < 0) {
          last = decision.messages.findLastIndex((entry) => entry.source.kind === "user");
        }
        return { ...decision, messages: decision.messages.toSpliced(last + 1, 0, message) };
      } catch (error) {
        deps.warn(`could not add the note of the chat documents: ${reason(error)}`);
        return decision;
      }
    },
    { prepend: true },
  );
  return intake;
}
