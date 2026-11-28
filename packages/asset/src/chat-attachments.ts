/**
 * Chat attachments become project assets. The images a person attaches to a message in a project's chat, and the files
 * whose extension says image, video or audio, are copied from DSH's attachment store into the project's asset store and
 * brought into the library by one `asset.import` that the user runs (`surface: "chat"`). Other files stay where they
 * are: DSH still tells the agent their path, and the library is the place of media only (`docs/PLAN_2-5.md` "첨부").
 *
 * The import runs from the `agent/pre-step` listener, not from the `user/message` session event: the agent loop logs
 * the claimed user message only after the pre-step waterfall returned (upstream `packages/agent/agent-loop/src/agent.ts`
 * at dsh-v0.2.2-rc.5, `preStep` then `step`), so an import started by that event could not finish before the step's
 * project update message is computed. The listener starts the import of the step's own user messages, waits for it
 * before it calls `next()`, and so the project layer's listener, which computes its message after its own `next()`,
 * already sees the finished `asset.import` record and tells the agent the asset IDs. The step's tool calls wait for the
 * import too (`csProject.holdToolCalls`). A failed import is logged and never fails or blocks the step. The wait ends
 * when the step is stopped or after {@link CHAT_IMPORT_WAIT_MS}; the import goes on, the session's tool calls still wait
 * for it, and its asset IDs reach the agent in a later project update.
 *
 * The import starts before the rest of the pre-step chain, so when a later listener rejects the step or the step is
 * stopped, the attachments are imported although the agent never received that message. This is accepted because the
 * user did attach them in this project's chat.
 *
 * An image attachment is DSH's normalized copy of the image (`imageHostPath`), not the user's original file: it may be
 * resized or re-encoded to another type, and metadata such as an embedded ComfyUI workflow chunk is not kept. Its name
 * gets the extension of the stored type. A `file` attachment is the original bytes.
 *
 * Modelled on DreamVerse Harness `packages/dv/chat-references` (commit ec0ac62760, MIT).
 *
 * @module @cs/asset/chat-attachments
 */
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { Context } from "@deepseek-ai/cordis";
import type { PreStepDecision } from "@deepseek-ai/dsh-agent";
import type { AttachmentStore } from "@deepseek-ai/dsh-attachment";
import { brandString } from "@deepseek-ai/dsh-brand";
import type { FileBlock, ImageBlock, UserMessage } from "@deepseek-ai/dsh-llm";
import type { AssetId, ProjectId, RunRequest, RunResult, SessionId } from "@cs/project";
import type { AssetFiles, ImportMeta } from "./store.ts";
import { ASSET_OPERATIONS } from "./types.ts";

/** The two lookups of DSH's attachment service that this module uses. */
export type AttachmentPaths = Pick<AttachmentStore, "imageHostPath" | "fileHostPath">;

/** What the chat attachment import needs from the host. */
export interface ChatAttachmentDeps {
  /** The project of a chat session, or null. */
  sessionProject(session: SessionId): ProjectId | null;
  /** Make the session's next tool calls wait for `work`. */
  holdToolCalls(session: SessionId, work: Promise<unknown>): void;
  /** Run an operation through the project layer. */
  run(request: RunRequest): Promise<RunResult>;
  /** DSH's attachment service, or undefined while it is not mounted. */
  attachments(): AttachmentPaths | undefined;
  /** The store calls the upload route uses to put bytes in a project's folder. */
  files: Pick<AssetFiles, "beginUpload" | "commitUpload" | "discardUpload">;
  /** Add the media facts ffprobe reads to a stored asset; best effort, never rejects. */
  probe(asset: AssetId): Promise<void>;
  /** The most bytes one file may have, the upload limit. */
  maxBytes: number;
  /** Told about an attachment that is skipped and an import that fails. */
  warn(message: string): void;
}

/** The media type of a `file` attachment by the lower-cased extension of its name; other files are not imported. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  m4v: "video/x-m4v",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/opus",
  m4a: "audio/mp4",
  aac: "audio/aac",
};

/** The file name extension of each image type DSH stores, for an image attachment without a name. */
const IMAGE_EXTENSIONS: Readonly<Record<ImageBlock["attachment"]["mediaType"], string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** The longest display name the upload route accepts, in UTF-16 code units. */
const NAME_LIMIT = 200;
/** The longest extension a cut name keeps. */
const EXTENSION_LIMIT = 10;
/** Bytes read per step of the copy. */
const CHUNK_BYTES = 1024 * 1024;
/** How long the pre-step waits for an import before the step goes on without it. */
export const CHAT_IMPORT_WAIT_MS = 30_000;

/**
 * @param name - a file name.
 * @returns the media type its extension names in {@link MEDIA_TYPES}, or null.
 */
export function chatMediaType(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return MEDIA_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * @param text - a text.
 * @param limit - the most UTF-16 code units.
 * @returns the text cut to the limit without splitting a surrogate pair.
 */
function cutUnits(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const code = text.charCodeAt(limit - 1);
  // A high surrogate as the last unit would be half of a pair.
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit);
}

/**
 * @param name - an attachment's display name.
 * @returns the name as the upload route would accept it: control characters and path separators become `_`, and a
 *   name over {@link NAME_LIMIT} code units is cut before its extension, never inside a surrogate pair.
 */
function displayName(name: string): string {
  let clean = "";
  for (const char of name) {
    const code = char.charCodeAt(0);
    clean += code < 32 || code === 127 || char === "/" || char === "\\" ? "_" : char;
  }
  if (clean.length <= NAME_LIMIT) return clean;
  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= EXTENSION_LIMIT + 1 ? clean.slice(dot) : "";
  return (
    cutUnits(clean.slice(0, clean.length - extension.length), NAME_LIMIT - extension.length) +
    extension
  );
}

/**
 * The display name of an image attachment. DSH may store the image re-encoded, so the name follows the stored type: a
 * name whose extension names another type gets the stored type's extension instead (`fox.png` stored as JPEG becomes
 * `fox.jpg`), a name without a known extension gets it appended, and an empty name becomes `image.<ext>`.
 * @param name - the attachment's name, if any.
 * @param mediaType - the type DSH stored.
 * @returns the display name, sanitized as {@link displayName} does.
 */
export function imageName(
  name: string | undefined,
  mediaType: ImageBlock["attachment"]["mediaType"],
): string {
  const extension = IMAGE_EXTENSIONS[mediaType];
  if (name === undefined || name.trim() === "") return `image.${extension}`;
  const dot = name.lastIndexOf(".");
  const named = dot < 0 ? null : (MEDIA_TYPES[name.slice(dot + 1).toLowerCase()] ?? null);
  if (named === mediaType) return displayName(name);
  const stem = named === null ? name : name.slice(0, dot);
  return displayName(`${stem}.${extension}`);
}

/** One attachment to bring in. */
interface Taken {
  block: ImageBlock | FileBlock;
  mime: string;
  name: string;
}

/**
 * @param messages - the step's new user messages.
 * @returns the image blocks and the image, video and audio file blocks of the messages the person typed, in order.
 */
function takenBlocks(messages: readonly UserMessage[]): Taken[] {
  const taken: Taken[] = [];
  for (const message of messages) {
    if (message.source.kind !== "user") continue;
    for (const block of message.content) {
      if (block.type === "image") {
        const { mediaType, name } = block.attachment;
        taken.push({ block, mime: mediaType, name: imageName(name, mediaType) });
      } else if (block.type === "file") {
        const mime = chatMediaType(block.attachment.name);
        if (mime !== null) taken.push({ block, mime, name: displayName(block.attachment.name) });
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

/**
 * Copy a file into a project's asset store without blocking the process: the bytes stream to a partial file of the
 * project's `objects` directory while they are hashed, then the store gives the file its content address (the same
 * calls the upload route makes). The partial file is removed in every failure case.
 * @param deps - the store and the limit.
 * @param project - the project.
 * @param path - the file to copy.
 * @param meta - the media type, the name and the known media facts.
 * @returns the asset ID.
 * @throws Error when the file cannot be read or is larger than the limit; ProjectError `unknown_project`.
 */
async function copyIn(
  deps: ChatAttachmentDeps,
  project: ProjectId,
  path: string,
  meta: ImportMeta,
): Promise<AssetId> {
  const partial = deps.files.beginUpload(project);
  try {
    const hash = createHash("sha256");
    let size = 0;
    const input = await open(path, "r");
    try {
      const output = await open(partial, "w");
      try {
        const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
        for (;;) {
          const { bytesRead } = await input.read(buffer, 0, CHUNK_BYTES, null);
          if (bytesRead === 0) break;
          size += bytesRead;
          if (size > deps.maxBytes) {
            throw new Error(`it is larger than ${String(deps.maxBytes)} bytes`);
          }
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          let offset = 0;
          while (offset < bytesRead) {
            const { bytesWritten } = await output.write(chunk, offset, bytesRead - offset);
            offset += bytesWritten;
          }
        }
      } finally {
        await output.close();
      }
    } finally {
      await input.close();
    }
    return deps.files.commitUpload(
      project,
      partial,
      { id: brandString<AssetId>(hash.digest("hex")), size },
      meta,
      null,
    );
  } catch (error) {
    deps.files.discardUpload(partial);
    throw error;
  }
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
  work: Promise<void>,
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

/** The imports of chat attachments, one chain per session. */
export class ChatAttachments {
  /** The session → its import that has not settled yet; a later message's import chains after it. Never rejects. */
  private readonly pending = new Map<SessionId, Promise<void>>();

  private readonly deps: ChatAttachmentDeps;

  constructor(deps: ChatAttachmentDeps) {
    this.deps = deps;
  }

  /**
   * Start importing the attachments of a step's user messages into the session's project, after any import of the
   * session that has not settled, and make the session's tool calls wait for it. Nothing happens for a session
   * without a project, messages without media attachments, or while DSH's attachment service is not mounted.
   * @param session - the chat session.
   * @param messages - the step's new user messages.
   */
  begin(session: SessionId, messages: readonly UserMessage[]): void {
    try {
      const taken = takenBlocks(messages);
      if (taken.length === 0) return;
      const project = this.deps.sessionProject(session);
      if (project === null) return;
      const previous = this.pending.get(session) ?? Promise.resolve();
      const work = previous
        .then(() => this.importAll(session, project, taken))
        .catch((error: unknown) => {
          this.deps.warn(
            `could not import the chat attachments of session ${session}: ${reason(error)}`,
          );
        });
      this.pending.set(session, work);
      // `work` never rejects, so the promise `finally` returns never rejects either.
      void work.finally(() => {
        if (this.pending.get(session) === work) this.pending.delete(session);
      });
      this.deps.holdToolCalls(session, work);
    } catch (error) {
      this.deps.warn(
        `could not start importing the chat attachments of session ${session}: ${reason(error)}`,
      );
    }
  }

  /**
   * @param session - a chat session.
   * @returns the session's import that has not settled yet, which never rejects; undefined when there is none.
   */
  pendingOf(session: SessionId): Promise<void> | undefined {
    return this.pending.get(session);
  }

  /**
   * Store each attachment in the project's folder, then bring them all into the library with one `asset.import` as the
   * user. An attachment that cannot be stored is skipped with a warning.
   * @param session - the chat session.
   * @param project - its project.
   * @param taken - the attachments, in message order.
   */
  private async importAll(session: SessionId, project: ProjectId, taken: Taken[]): Promise<void> {
    const attachments = this.deps.attachments();
    if (attachments === undefined) {
      this.deps.warn("chat attachments are not imported: no attachment service is mounted");
      return;
    }
    const assets = new Set<AssetId>();
    for (const item of taken) {
      const asset = await this.store(attachments, project, item);
      if (asset !== null) assets.add(asset);
    }
    if (assets.size === 0) return;
    const count = assets.size;
    await this.deps.run({
      project,
      operation: ASSET_OPERATIONS.import,
      params: {},
      inputs: [...assets].map((asset) => ({ role: "file", ref: { asset } })),
      actor: "user",
      surface: "chat",
      session,
      turn: null,
      tool_call: null,
      intent: `import ${String(count)} chat attachment${count === 1 ? "" : "s"}`,
    });
  }

  /**
   * @param attachments - DSH's attachment service.
   * @param project - the project.
   * @param item - one attachment.
   * @returns the stored asset, or null when it was skipped.
   */
  private async store(
    attachments: AttachmentPaths,
    project: ProjectId,
    item: Taken,
  ): Promise<AssetId | null> {
    const { block, mime, name } = item;
    try {
      if (block.attachment.bytes > this.deps.maxBytes) {
        this.deps.warn(
          `chat attachment ${name} is not imported: it is larger than ${String(this.deps.maxBytes)} bytes`,
        );
        return null;
      }
      const path =
        block.type === "image"
          ? attachments.imageHostPath(block.attachment)
          : attachments.fileHostPath(block.attachment);
      if (path === undefined) {
        this.deps.warn(
          `chat attachment ${name} is not imported: the attachment service keeps it off this machine`,
        );
        return null;
      }
      const meta: ImportMeta =
        block.type === "image"
          ? { mime, name, width: block.attachment.width, height: block.attachment.height }
          : { mime, name };
      const asset = await copyIn(this.deps, project, path, meta);
      if (block.type === "file") await this.deps.probe(asset);
      return asset;
    } catch (error) {
      this.deps.warn(`chat attachment ${name} is not imported: ${reason(error)}`);
      return null;
    }
  }
}

/**
 * Register the `agent/pre-step` listener that imports the attachments of each step's user messages and waits for the
 * import before the rest of the step's pre-step runs. It is prepended, so it runs before the listeners registered
 * earlier, the project layer's among them; that order is not what makes the project update message see the record
 * (that listener computes its message after its own `next()`, which runs after this one's wait either way), but it
 * keeps every other pre-step listener from reading the project before the import.
 * @param ctx - the plugin's context; disposing it removes the listener.
 * @param deps - what the import needs.
 * @param waitMs - the longest wait of one step for an import; {@link CHAT_IMPORT_WAIT_MS} by default.
 * @returns the imports, for tests.
 */
export function registerChatAttachments(
  ctx: Context,
  deps: ChatAttachmentDeps,
  waitMs: number = CHAT_IMPORT_WAIT_MS,
): ChatAttachments {
  const imports = new ChatAttachments(deps);
  ctx.on(
    "agent/pre-step",
    async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
      const session = brandString<SessionId>(agent.id);
      imports.begin(session, messages);
      const work = imports.pendingOf(session);
      if (work !== undefined) {
        const settled = await boundedWait(work, signal, waitMs);
        if (!settled && !signal.aborted) {
          deps.warn(
            `the chat attachments of session ${session} are still being imported after ${String(waitMs)} ms; ` +
              "the step goes on without them",
          );
        }
      }
      return next();
    },
    { prepend: true },
  );
  return imports;
}
