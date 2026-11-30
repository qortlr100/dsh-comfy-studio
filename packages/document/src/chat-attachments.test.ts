/**
 * Chat attachments as project documents, through the real `csProject` and `csDocument` on a Cordis context: a stand-in
 * DSH attachment service over temporary files, a stand-in asset service that stores staged bytes, and the
 * `agent/pre-step` waterfall dispatched as the agent loop does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, type Events } from "@deepseek-ai/cordis";
import type { Agent, ModelSelection, PreStepDecision } from "@deepseek-ai/dsh-agent";
import {
  AttachmentId,
  type FileAttachmentRef,
  type ImageAttachmentRef,
} from "@deepseek-ai/dsh-attachment";
import {
  createUserMessage,
  type FileBlock,
  type ImageBlock,
  type UserMessage,
} from "@deepseek-ai/dsh-llm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import CsProject from "@cs/project";
import type { ProjectId, SessionId } from "@cs/project/types";
import { brandString } from "@deepseek-ai/dsh-brand";
import { MemoryAssets, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import { chatProject, provideChatServices } from "@cs/project/testing/workspaces";
import {
  ATTACHMENTS_KIND,
  ChatDocuments,
  isTextAttachment,
  NOTE_HEAD,
  noteText,
} from "./chat-attachments.ts";
import CsDocument from "./index.ts";
import { DOC_LIMITS, DOC_OPERATIONS } from "./types.ts";

const SESSION = "s1";

/** A stand-in DSH attachment service: attachment ID → host path. */
class TestAttachments {
  readonly paths = new Map<string, string>();

  imageHostPath(ref: ImageAttachmentRef): string | undefined {
    return this.paths.get(ref.attachmentId);
  }

  fileHostPath(ref: FileAttachmentRef): string | undefined {
    return this.paths.get(ref.attachmentId);
  }
}

/** Mount the project layer and the document service, and make a project with chat `s1`. */
async function mount(withAsset = true) {
  const root = tempRoot();
  const dir = mkdtempSync(join(tmpdir(), "cs-doc-attach-"));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(dir, { recursive: true });
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  context.provide(
    "sessionProjections",
    standIn({ register: () => Promise.resolve({ stateOf: () => ({ from: null }) }) }),
  );
  const services = provideChatServices(context);
  const attachments = new TestAttachments();
  context.provide("attachments", standIn(attachments));
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  const assets = new MemoryAssets();
  context.csProject.registerAssetStore(assets);
  const staged: string[] = [];
  if (withAsset) {
    context.provide(
      "csAsset",
      standIn({
        stage: (project: ProjectId, bytes: Uint8Array, meta: { mime: string; name: string }) => {
          staged.push(meta.name);
          return assets.importAsset(project, bytes, meta);
        },
      }),
    );
  }
  await context.plugin(CsDocument, {}).await();
  const csProject = context.csProject;
  const project = await chatProject(csProject, services, "Chat", userOrigin(), SESSION);
  let counter = 0;
  const f = {
    context,
    csProject,
    project,
    staged,
    assets,
    attachments,
    /** Register bytes as an attachment; returns its block. */
    file(name: string, content: string | Uint8Array, declared?: number): FileBlock {
      counter += 1;
      const key = `a${String(counter)}`;
      const path = join(dir, `${key}.bin`);
      writeFileSync(path, content);
      attachments.paths.set(key, path);
      const bytes = declared ?? Buffer.byteLength(content);
      return { type: "file", attachment: { attachmentId: AttachmentId(key), name, bytes } };
    },
    /** Run the `agent/pre-step` waterfall for one step; returns the messages the decision carries. */
    async step(own: UserMessage[]): Promise<UserMessage[]> {
      const agent = standIn<Agent>({ id: SESSION, session: { id: SESSION } });
      const decision = await context.waterfall(
        standIn<ThisParameterType<Events["agent/pre-step"]>>(agent),
        "agent/pre-step",
        {
          agent,
          messages: own,
          turn: 1,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: standIn<ModelSelection>({}),
        },
        (): Promise<PreStepDecision> => Promise.resolve({ kind: "enter", messages: own }),
      );
      if (decision.kind === "reject") throw new Error("rejected");
      return decision.messages;
    },
    importRecords() {
      return csProject
        .listRecords(project)
        .filter((record) => record.operation === DOC_OPERATIONS.import);
    },
    documents() {
      return Object.values(csProject.getState(project).components.doc?.items ?? {});
    },
  };
  return f;
}

/** A message the person typed. */
function typed(...blocks: Array<FileBlock | ImageBlock>): UserMessage {
  return createUserMessage({
    content: [{ type: "text", text: "read this" }, ...blocks],
    source: { kind: "user" },
  });
}

/** @returns the text of the attachments note in a step's messages; undefined when there is none. */
function noteOf(messages: UserMessage[]): string | undefined {
  for (const message of messages) {
    const block = message.content[0];
    if (block?.type === "text" && block.text.startsWith(NOTE_HEAD)) return block.text;
  }
  return undefined;
}

describe("isTextAttachment", () => {
  it("accepts Markdown and plain text by extension and nothing else", () => {
    expect(isTextAttachment("notes.md")).toBe(true);
    expect(isTextAttachment("Notes.MD")).toBe(true);
    expect(isTextAttachment("a.markdown")).toBe(true);
    expect(isTextAttachment("plan.txt")).toBe(true);
    expect(isTextAttachment("paper.pdf")).toBe(false);
    expect(isTextAttachment("photo.png")).toBe(false);
    expect(isTextAttachment("README")).toBe(false);
  });
});

describe("chat attachments as documents", () => {
  it("makes a document of an attached Markdown file with one doc.import by the user, and notes it for the agent", async () => {
    const f = await mount();
    const messages = await f.step([typed(f.file("brief.md", "# Brief\n\nA fox.\n"))]);
    const records = f.importRecords();
    expect(records).toHaveLength(1);
    const record = records[0];
    expect(record?.status).toBe("done");
    expect(record?.actor).toBe("user");
    expect(record?.surface).toBe("chat");
    expect(record?.session).toBe(SESSION);
    expect(record?.tool_call).toBeNull();
    const [document] = f.documents();
    expect(document?.name).toBe("brief.md");
    expect(document?.kind).toBe("markdown");
    expect(document?.id).toBe(record?.id);
    expect(f.context.csDocument.readText(document!)).toBe("# Brief\n\nA fox.\n");
    const note = noteOf(messages);
    expect(note).toContain(`"brief.md": document ${String(document?.id)}`);
    expect(note).toContain(`cs:document/${String(document?.id)}`);
    // The note comes right after the user's message.
    expect(messages.map((message) => message.source.kind).slice(0, 2)).toEqual([
      "user",
      ATTACHMENTS_KIND,
    ]);
  });

  it("makes a plain-text document of a .txt file, takes a BOM off, and strips folders from the name", async () => {
    const f = await mount();
    await f.step([typed(f.file("dir/lines.TXT", "﻿one\ntwo"))]);
    const [document] = f.documents();
    expect(document?.name).toBe("dir_lines.TXT");
    expect(document?.kind).toBe("text");
    expect(f.context.csDocument.readText(document!)).toBe("one\ntwo");
  });

  it("makes no second document of the same name and text, on a retried step or a second message", async () => {
    const f = await mount();
    const first = await f.step([typed(f.file("brief.md", "same text"))]);
    const again = await f.step([typed(f.file("brief.md", "same text"))]);
    expect(f.documents()).toHaveLength(1);
    expect(f.importRecords()).toHaveLength(1);
    const [document] = f.documents();
    expect(noteOf(first)).toContain("document");
    expect(noteOf(again)).toContain(`already the project's document ${String(document?.id)}`);
    // The same attachment twice in one message.
    const block = f.file("two.md", "twice");
    await f.step([typed(block, block)]);
    expect(f.documents()).toHaveLength(2);
  });

  it("makes one document when two chats of the project attach the same file at the same moment", async () => {
    const f = await mount();
    // An intake of its own, so that two sessions can be the project's chats; the rest is the real project layer.
    const held: Array<Promise<unknown>> = [];
    const intake = new ChatDocuments({
      sessionProject: () => f.project,
      holdToolCalls: (_session, work) => {
        held.push(work);
      },
      run: (request) => f.csProject.run(request),
      state: (project) => f.csProject.getState(project),
      readText: (item) => f.context.csDocument.readText(item),
      attachments: () => f.attachments,
      stage: (project, bytes, meta) => f.assets.importAsset(project, bytes, meta),
      warn: () => undefined,
    });
    const first = intake.begin(brandString<SessionId>("chat-a"), [
      typed(f.file("shots.md", "the same shots")),
    ]);
    const second = intake.begin(brandString<SessionId>("chat-b"), [
      typed(f.file("shots.md", "the same shots")),
    ]);
    const outcomes = await Promise.all([first, second]);
    expect(f.documents()).toHaveLength(1);
    expect(f.importRecords()).toHaveLength(1);
    expect(outcomes.map((list) => list?.[0]?.kind)).toEqual(["imported", "existing"]);
    expect(held).toHaveLength(2);
  });

  it("makes another document of the same name with other text, or of the same text with another name", async () => {
    const f = await mount();
    await f.step([typed(f.file("brief.md", "one"))]);
    await f.step([typed(f.file("brief.md", "two"))]);
    await f.step([typed(f.file("other.md", "two"))]);
    expect(f.documents()).toHaveLength(3);
  });

  it("skips a file that is not UTF-8 text, with a reason, and still takes the next one", async () => {
    const f = await mount();
    const messages = await f.step([
      typed(
        f.file("broken.txt", new Uint8Array([0xff, 0xfe, 0x41])),
        f.file("nul.md", "a\u0000b"),
        f.file("fine.md", "fine"),
      ),
    ]);
    expect(f.documents().map((item) => item.name)).toEqual(["fine.md"]);
    const note = noteOf(messages);
    expect(note).toContain('"broken.txt": not imported: The file is not UTF-8 text.');
    expect(note).toContain('"nul.md": not imported: The file is not text');
    expect(note).toContain('"fine.md": document');
  });

  it("skips a file over the size limit without reading it, with a reason", async () => {
    const f = await mount();
    const huge = f.file("huge.md", "x", DOC_LIMITS.fileBytes + 1);
    const real = f.file("real.md", "y".repeat(DOC_LIMITS.fileBytes + 1));
    const messages = await f.step([typed(huge, real)]);
    expect(f.documents()).toHaveLength(0);
    expect(f.staged).toEqual([]);
    const note = noteOf(messages);
    expect(note).toContain('"huge.md": not imported: it is larger than 2 MiB.');
    expect(note).toContain('"real.md": not imported: it is larger than 2 MiB.');
  });

  it("ignores images and files of other kinds, and a message the user did not type", async () => {
    const f = await mount();
    const image: ImageBlock = {
      type: "image",
      attachment: {
        attachmentId: AttachmentId("img"),
        mediaType: "image/png",
        bytes: 3,
        width: 1,
        height: 1,
        name: "readme.md",
      },
    };
    const messages = await f.step([
      typed(image, f.file("paper.pdf", "%PDF"), f.file("clip.mp4", "xx")),
      createUserMessage({
        content: [{ type: "text", text: "x" }, f.file("system.md", "from a tool")],
        source: { kind: "cs-attachments", form: "snapshot", sections: [] },
      }),
    ]);
    expect(f.documents()).toHaveLength(0);
    expect(f.importRecords()).toHaveLength(0);
    expect(noteOf(messages)).toBeUndefined();
  });

  it("does nothing for a session that has no project", async () => {
    const f = await mount();
    vi.spyOn(f.csProject, "sessionProject").mockReturnValue(null);
    const messages = await f.step([typed(f.file("brief.md", "text"))]);
    expect(f.importRecords()).toHaveLength(0);
    expect(noteOf(messages)).toBeUndefined();
  });

  it("tells the agent, and does not fail the step, when the project cannot store a file", async () => {
    const f = await mount(false);
    const messages = await f.step([typed(f.file("brief.md", "text"))]);
    expect(noteOf(messages)).toContain('"brief.md": not imported: ');
    expect(f.documents()).toHaveLength(0);
  });
});

describe("noteText", () => {
  it("says nothing when no attachment was taken in", () => {
    expect(noteText([])).toBeNull();
  });
});
