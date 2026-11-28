/**
 * Chat attachments as project assets, through the real `csProject` and `csAsset` on a Cordis context: a stand-in DSH
 * attachment service over temporary files, a stand-in session projection registry so the project layer's own
 * `agent/pre-step` listener runs too, and the `agent/pre-step` waterfall dispatched as the agent loop does.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Context, type Events, type Fiber } from "@deepseek-ai/cordis";
import type { Agent, ModelSelection, PreStepDecision } from "@deepseek-ai/dsh-agent";
import {
  AttachmentId,
  type FileAttachmentRef,
  type ImageAttachmentRef,
} from "@deepseek-ai/dsh-attachment";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  createUserMessage,
  type FileBlock,
  type ImageBlock,
  type UserMessage,
} from "@deepseek-ai/dsh-llm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import CsProject, { type ProjectId, type SessionId } from "@cs/project";
import { defined, standIn, tempRoot, userOrigin } from "@cs/project/testing/support";
import {
  chatProject,
  provideChatServices,
  type TestChatServices,
} from "@cs/project/testing/workspaces";
import {
  CHAT_IMPORT_WAIT_MS,
  ChatAttachments,
  chatMediaType,
  imageName,
  registerChatAttachments,
  type ChatAttachmentDeps,
} from "./chat-attachments.ts";
import CsAsset from "./index.ts";
import { idOf, tempDir, writeFile } from "./testing/files.ts";

const SESSION = "s1";

/** The project layer's view of what a session saw, as its projection state; mutable so a test can move it. */
interface Seen {
  value: unknown;
}

/** A stand-in DSH attachment service: attachment ID → host path; an unknown ID has no host path. */
class TestAttachments {
  readonly paths = new Map<string, string>();

  imageHostPath(ref: ImageAttachmentRef): string | undefined {
    return this.paths.get(ref.attachmentId);
  }

  fileHostPath(ref: FileAttachmentRef): string | undefined {
    return this.paths.get(ref.attachmentId);
  }
}

interface Fixture {
  context: Context;
  services: TestChatServices;
  csProject: CsProject;
  project: ProjectId;
  attachments: TestAttachments;
  seen: Seen;
  assetFiber: Fiber;
  dir: string;
  /** How many times the innermost `next` of the waterfall ran. */
  inner: { calls: number };
  /** Run the `agent/pre-step` waterfall for one step of `session`. */
  step(own: UserMessage[], session?: string, signal?: AbortSignal): Promise<PreStepDecision>;
}

/** Mount the project layer and the asset service, and make a project with chat `s1`. */
async function mount(maxUploadBytes = 10_000): Promise<Fixture> {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const seen: Seen = { value: { from: null } };
  let registrations = 0;
  context.provide(
    "sessionProjections",
    standIn({
      register: () => {
        registrations += 1;
        return Promise.resolve({ stateOf: () => seen.value });
      },
    }),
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
  const assetFiber = context.plugin(CsAsset, { publicBaseUrl: "", maxUploadBytes });
  await assetFiber.await();
  await vi.waitFor(() => {
    expect(registrations).toBe(1);
  });
  const csProject = context.csProject;
  const project = await chatProject(csProject, services, "Chat", userOrigin(), SESSION);
  const inner = { calls: 0 };
  return {
    context,
    services,
    csProject,
    project,
    attachments,
    seen,
    assetFiber,
    dir: tempDir(),
    inner,
    step: (own, session = SESSION, signal = new AbortController().signal) =>
      preStep(context, inner, own, session, signal),
  };
}

/** Run the `agent/pre-step` waterfall on a context for one step of `session`, counting the innermost `next`. */
function preStep(
  context: Context,
  inner: { calls: number },
  own: UserMessage[],
  session: string,
  signal: AbortSignal,
): Promise<PreStepDecision> {
  // The agent loop dispatches the event with the agent as `this`, which scoped listeners filter on.
  const agent = standIn<Agent>({ id: session, session: { id: session } });
  return context.waterfall(
    standIn<ThisParameterType<Events["agent/pre-step"]>>(agent),
    "agent/pre-step",
    {
      agent,
      messages: own,
      turn: 1,
      step: 1,
      signal,
      modelSelection: standIn<ModelSelection>({}),
    },
    (): Promise<PreStepDecision> => {
      inner.calls += 1;
      return Promise.resolve({ kind: "enter", messages: own });
    },
  );
}

/** @returns the names of the partial files left in the project's asset objects directory. */
function partials(fixture: Fixture): string[] {
  const objects = join(
    fixture.csProject.openProject(fixture.project).path,
    ".comfy-studio",
    "assets",
    "objects",
  );
  return existsSync(objects)
    ? readdirSync(objects).filter((name) => name.endsWith(".partial"))
    : [];
}

/** Write a file and register it as an attachment; returns its attachment ID. */
function attach(fixture: Fixture, key: string, name: string, content: string): string {
  fixture.attachments.paths.set(key, writeFile(fixture.dir, `${key}-${name}`, content));
  return key;
}

/** An image block of an attachment. */
function image(
  key: string,
  name?: string,
  bytes = 10,
  mediaType: ImageBlock["attachment"]["mediaType"] = "image/png",
): ImageBlock {
  return {
    type: "image",
    attachment: {
      attachmentId: AttachmentId(key),
      mediaType,
      bytes,
      width: 64,
      height: 32,
      ...(name === undefined ? {} : { name }),
    },
  };
}

/** A file block of an attachment. */
function file(key: string, name: string, bytes = 10): FileBlock {
  return { type: "file", attachment: { attachmentId: AttachmentId(key), name, bytes } };
}

/** A message the person typed. */
function typed(...blocks: Array<ImageBlock | FileBlock>): UserMessage {
  return createUserMessage({
    content: [{ type: "text", text: "look" }, ...blocks],
    source: { kind: "user" },
  });
}

/** The `asset.import` records of the project. */
function importRecords(fixture: Fixture) {
  return fixture.csProject
    .listRecords(fixture.project)
    .filter((record) => record.operation === "asset.import");
}

/** The project's library. */
function library(fixture: Fixture) {
  return fixture.csProject.getState(fixture.project).components.asset?.items ?? {};
}

describe("chatMediaType", () => {
  it("names images, videos and sounds by extension and nothing else", () => {
    expect(chatMediaType("clip.MP4")).toBe("video/mp4");
    expect(chatMediaType("take.mov")).toBe("video/quicktime");
    expect(chatMediaType("voice.m4a")).toBe("audio/mp4");
    expect(chatMediaType("photo.JPG")).toBe("image/jpeg");
    expect(chatMediaType("notes.txt")).toBeNull();
    expect(chatMediaType("bundle.zip")).toBeNull();
    expect(chatMediaType("README")).toBeNull();
  });
});

describe("imageName", () => {
  it("gives the name the extension of the type DSH stored", () => {
    expect(imageName("fox.png", "image/png")).toBe("fox.png");
    expect(imageName("fox.PNG", "image/png")).toBe("fox.PNG");
    expect(imageName("fox.png", "image/jpeg")).toBe("fox.jpg");
    expect(imageName("fox.jpeg", "image/jpeg")).toBe("fox.jpeg");
    expect(imageName("fox.jpg", "image/webp")).toBe("fox.webp");
    expect(imageName("fox", "image/png")).toBe("fox.png");
    expect(imageName("fox.heic", "image/jpeg")).toBe("fox.heic.jpg");
    expect(imageName("fox.mp4", "image/gif")).toBe("fox.gif");
  });

  it("names an empty or blank image after its type", () => {
    expect(imageName(undefined, "image/png")).toBe("image.png");
    expect(imageName("", "image/jpeg")).toBe("image.jpg");
    expect(imageName("   ", "image/webp")).toBe("image.webp");
  });

  it("cuts a long name before its extension without splitting a surrogate pair", () => {
    const name = imageName(`a${"😀".repeat(150)}.png`, "image/png");
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith(".png")).toBe(true);
    expect(name.isWellFormed()).toBe(true);
    expect(imageName("a/b\nc.png", "image/png")).toBe("a_b_c.png");
  });
});

describe("chat attachments", () => {
  it("imports the images of a project chat's message as adopted assets with one asset.import by the user", async () => {
    const fixture = await mount();
    const a = attach(fixture, "a1", "red.png", "red pixels");
    const b = attach(fixture, "b1", "blue.png", "blue pixels");
    const own = typed(image(a, "red.png"), image(b));
    const decision = await fixture.step([own]);
    expect(fixture.inner.calls).toBe(1);
    expect(decision.kind).toBe("enter");
    const [record, ...more] = importRecords(fixture);
    expect(more).toEqual([]);
    expect(record).toMatchObject({
      actor: "user",
      surface: "chat",
      session: SESSION,
      turn: null,
      tool_call: null,
      status: "done",
      intent: "import 2 chat attachments",
    });
    const red = idOf("red pixels");
    const blue = idOf("blue pixels");
    expect(record?.outputs).toEqual([red, blue]);
    expect(library(fixture)[red]).toMatchObject({ origin: "import", review: "adopted" });
    expect(library(fixture)[blue]).toMatchObject({ origin: "import", review: "adopted" });
    const assets = fixture.csProject.assets();
    expect(assets.get(red)).toMatchObject({
      name: "red.png",
      mime: "image/png",
      width: 64,
      height: 32,
    });
    // An image without a name gets one from its type.
    expect(assets.get(blue).name).toBe("image.png");
  });

  it("tells the agent the imported asset IDs in the same step's project update message", async () => {
    const fixture = await mount();
    // The agent has seen the project as it is now.
    fixture.seen.value = {
      from: 0,
      project: fixture.project,
      base: fixture.csProject.listRecords(fixture.project).length,
      at: fixture.csProject.line(fixture.project).at,
      records: {},
    };
    const key = attach(fixture, "a1", "red.png", "red pixels");
    const own = typed(image(key, "red.png"));
    const decision = await fixture.step([own]);
    if (decision.kind !== "enter") throw new Error("the step was rejected");
    expect(decision.messages[0]).toBe(own);
    const update = JSON.stringify(decision.messages[1]?.content);
    expect(update).toContain("Project updates since your last step:");
    expect(update).toContain("imported 1 asset");
    expect(update).toContain(idOf("red pixels"));
  });

  it("imports a video file block with a video media type and leaves other files alone", async () => {
    const fixture = await mount();
    const clip = attach(fixture, "v1", "clip.mp4", "video bytes");
    const archive = attach(fixture, "z1", "bundle.zip", "zip bytes");
    const notes = attach(fixture, "t1", "notes.txt", "text bytes");
    await fixture.step([
      typed(file(clip, "clip.mp4"), file(archive, "bundle.zip"), file(notes, "notes.txt")),
    ]);
    const [record] = importRecords(fixture);
    expect(record?.outputs).toEqual([idOf("video bytes")]);
    expect(fixture.csProject.assets().get(idOf("video bytes"))).toMatchObject({
      name: "clip.mp4",
      mime: "video/mp4",
    });
    expect(fixture.csProject.assets().has(idOf("zip bytes"))).toBe(false);
    expect(fixture.csProject.assets().has(idOf("text bytes"))).toBe(false);
  });

  it("imports nothing for a message that carries only other files", async () => {
    const fixture = await mount();
    const run = vi.spyOn(fixture.csProject, "run");
    const archive = attach(fixture, "z1", "bundle.zip", "zip bytes");
    await fixture.step([typed(file(archive, "bundle.zip"))]);
    expect(run).not.toHaveBeenCalled();
    expect(fixture.inner.calls).toBe(1);
  });

  it("skips a block without a host path and one over the upload limit, and imports the rest", async () => {
    const fixture = await mount(100);
    const kept = attach(fixture, "a1", "kept.png", "kept pixels");
    const large = attach(fixture, "l1", "large.png", "large pixels");
    await fixture.step([
      typed(image("missing", "gone.png"), image(large, "large.png", 1000), image(kept, "kept.png")),
    ]);
    const [record, ...more] = importRecords(fixture);
    expect(more).toEqual([]);
    expect(record?.outputs).toEqual([idOf("kept pixels")]);
    expect(fixture.csProject.assets().has(idOf("large pixels"))).toBe(false);
  });

  it("does nothing for a session without a project, a message that is not the person's, or one without attachments", async () => {
    const fixture = await mount();
    const run = vi.spyOn(fixture.csProject, "run");
    const hold = vi.spyOn(fixture.csProject, "holdToolCalls");
    const key = attach(fixture, "a1", "red.png", "red pixels");
    await fixture.step([typed(image(key))], "elsewhere");
    const relayed = createUserMessage({
      content: [image(key)],
      source: standIn<UserMessage["source"]>({ kind: "test-relay" }),
    });
    await fixture.step([relayed]);
    await fixture.step([
      createUserMessage({ content: [{ type: "text", text: "hi" }], source: { kind: "user" } }),
    ]);
    expect(run).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    expect(fixture.inner.calls).toBe(3);
    expect(fixture.csProject.assets().has(idOf("red pixels"))).toBe(false);
  });

  it("waits for the import before the rest of the pre-step runs", async () => {
    const fixture = await mount();
    const gate = Promise.withResolvers<void>();
    const original = fixture.csProject.run.bind(fixture.csProject);
    const run = vi.spyOn(fixture.csProject, "run").mockImplementation(async (request) => {
      await gate.promise;
      return original(request);
    });
    const key = attach(fixture, "a1", "red.png", "red pixels");
    const stepping = fixture.step([typed(image(key))]);
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
    });
    expect(fixture.inner.calls).toBe(0);
    gate.resolve();
    await stepping;
    expect(fixture.inner.calls).toBe(1);
    expect(importRecords(fixture)).toHaveLength(1);
  });

  it("calls next() once and leaves the step alone when the import fails", async () => {
    const fixture = await mount();
    vi.spyOn(fixture.csProject, "run").mockRejectedValueOnce(new Error("the operation refused"));
    const key = attach(fixture, "a1", "red.png", "red pixels");
    const own = typed(image(key));
    const decision = await fixture.step([own]);
    expect(fixture.inner.calls).toBe(1);
    expect(decision).toMatchObject({ kind: "enter" });
    expect(importRecords(fixture)).toEqual([]);
    expect(library(fixture)[idOf("red pixels")]).toBeUndefined();
  });

  it("stops waiting when the step is stopped while the import goes on", async () => {
    const fixture = await mount();
    const gate = Promise.withResolvers<void>();
    const original = fixture.csProject.run.bind(fixture.csProject);
    vi.spyOn(fixture.csProject, "run").mockImplementation(async (request) => {
      await gate.promise;
      return original(request);
    });
    const key = attach(fixture, "a1", "red.png", "red pixels");
    const stop = new AbortController();
    const stepping = fixture.step([typed(image(key))], SESSION, stop.signal);
    stop.abort();
    await stepping;
    expect(fixture.inner.calls).toBe(1);
    gate.resolve();
    await vi.waitFor(() => {
      expect(importRecords(fixture)).toHaveLength(1);
    });
  });

  it("takes the same image twice in one message and again later without failing", async () => {
    const fixture = await mount();
    const first = attach(fixture, "a1", "red.png", "red pixels");
    const again = attach(fixture, "a2", "red-copy.png", "red pixels");
    await fixture.step([typed(image(first, "red.png"), image(again, "red-copy.png"))]);
    const red = idOf("red pixels");
    const [record] = importRecords(fixture);
    // The same bytes are one asset: the import names it once.
    expect(record?.inputs).toHaveLength(1);
    expect(record?.outputs).toEqual([red]);
    // Attached again in a later message: the import runs again, so the agent hears of it, and the library keeps one
    // adopted item that the first import brought in.
    await fixture.step([typed(image(again, "red-copy.png"))]);
    const records = importRecords(fixture);
    expect(records).toHaveLength(2);
    expect(records[1]).toMatchObject({ status: "done", outputs: [red] });
    expect(Object.keys(library(fixture))).toEqual([red]);
    expect(library(fixture)[red]).toMatchObject({
      origin: "import",
      review: "adopted",
      record: records[0]?.id,
    });
    expect(fixture.csProject.assets().get(red).name).toBe("red.png");
  });

  it("names an image after the type DSH stored it as", async () => {
    const fixture = await mount();
    const key = attach(fixture, "a1", "fox.png", "fox pixels");
    await fixture.step([typed(image(key, "fox.png", 10, "image/jpeg"))]);
    expect(fixture.csProject.assets().get(idOf("fox pixels"))).toMatchObject({
      name: "fox.jpg",
      mime: "image/jpeg",
    });
  });

  it("drops a file that is larger than its declared size and over the limit, leaving no partial file", async () => {
    const fixture = await mount(100);
    const kept = attach(fixture, "a1", "kept.png", "kept pixels");
    const liar = attach(fixture, "v1", "big.mp4", "x".repeat(150));
    await fixture.step([typed(file(liar, "big.mp4", 10), image(kept, "kept.png"))]);
    const [record, ...more] = importRecords(fixture);
    expect(more).toEqual([]);
    expect(record?.outputs).toEqual([idOf("kept pixels")]);
    expect(fixture.csProject.assets().has(idOf("x".repeat(150)))).toBe(false);
    expect(partials(fixture)).toEqual([]);
  });

  it("drops a file whose read fails or whose path is gone, leaving no partial file", async () => {
    const fixture = await mount();
    const kept = attach(fixture, "a1", "kept.png", "kept pixels");
    // A directory opens for reading and fails at the first read (EISDIR).
    const folder = join(fixture.dir, "a-folder.mp4");
    mkdirSync(folder);
    fixture.attachments.paths.set("d1", folder);
    fixture.attachments.paths.set("g1", join(fixture.dir, "gone.mp4"));
    await fixture.step([
      typed(file("d1", "a-folder.mp4"), file("g1", "gone.mp4"), image(kept, "kept.png")),
    ]);
    const [record, ...more] = importRecords(fixture);
    expect(more).toEqual([]);
    expect(record?.outputs).toEqual([idOf("kept pixels")]);
    expect(partials(fixture)).toEqual([]);
  });

  it("stops waiting when the step is stopped during the wait, and the import still finishes", async () => {
    const fixture = await mount();
    const gate = Promise.withResolvers<void>();
    const original = fixture.csProject.run.bind(fixture.csProject);
    const run = vi.spyOn(fixture.csProject, "run").mockImplementation(async (request) => {
      await gate.promise;
      return original(request);
    });
    const key = attach(fixture, "a1", "red.png", "red pixels");
    const stop = new AbortController();
    const stepping = fixture.step([typed(image(key))], SESSION, stop.signal);
    // The listener is waiting: the import has reached the run and the rest of the chain has not run.
    await vi.waitFor(() => {
      expect(run).toHaveBeenCalledTimes(1);
    });
    expect(fixture.inner.calls).toBe(0);
    stop.abort();
    await stepping;
    expect(fixture.inner.calls).toBe(1);
    expect(importRecords(fixture)).toEqual([]);
    gate.resolve();
    await vi.waitFor(() => {
      expect(importRecords(fixture)).toHaveLength(1);
    });
    expect(fixture.inner.calls).toBe(1);
  });

  it("holds the session's tool calls while it imports", async () => {
    const fixture = await mount();
    const hold = vi.spyOn(fixture.csProject, "holdToolCalls");
    const key = attach(fixture, "a1", "red.png", "red pixels");
    await fixture.step([typed(image(key))]);
    expect(hold).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledWith(SESSION, expect.any(Promise));
  });

  it("listens no more after the plugin is disposed", async () => {
    const fixture = await mount();
    await fixture.assetFiber.dispose();
    const run = vi.spyOn(fixture.csProject, "run");
    const key = attach(fixture, "a1", "red.png", "red pixels");
    await fixture.step([typed(image(key))]);
    expect(run).not.toHaveBeenCalled();
    expect(fixture.inner.calls).toBe(1);
  });
});

/** Deps of a bare {@link ChatAttachments} over two attached files, whose run is controlled by the test. */
function deps(run: ChatAttachmentDeps["run"]): {
  deps: ChatAttachmentDeps;
  warnings: string[];
} {
  const dir = tempDir();
  const warnings: string[] = [];
  const project = brandString<ProjectId>("p1");
  const attachments = new TestAttachments();
  attachments.paths.set("a1", writeFile(dir, "a1.png", "pixels"));
  attachments.paths.set("a2", writeFile(dir, "a2.png", "other pixels"));
  return {
    warnings,
    deps: {
      sessionProject: (session) => (session === SESSION ? project : null),
      holdToolCalls: () => undefined,
      run,
      attachments: () => attachments,
      files: {
        beginUpload: () => join(dir, ".partial"),
        commitUpload: (_project, _partial, content) => content.id,
        discardUpload: () => undefined,
      },
      probe: () => Promise.resolve(),
      maxBytes: 1000,
      warn: (message) => {
        warnings.push(message);
      },
    },
  };
}

describe("ChatAttachments", () => {
  it("chains a later message's import after the earlier one and forgets the session when both settled", async () => {
    const gate = Promise.withResolvers<void>();
    const order: string[] = [];
    const setup = deps(async (request) => {
      order.push(`start ${request.intent}`);
      if (order.length === 1) await gate.promise;
      order.push(`end ${request.intent}`);
      return standIn({ record: "r", outputs: [] });
    });
    const imports = new ChatAttachments(setup.deps);
    const session = brandString<SessionId>(SESSION);
    imports.begin(session, [typed(image("a1"))]);
    imports.begin(session, [typed(image("a1"), image("a2"))]);
    const pending = defined(imports.pendingOf(session));
    await vi.waitFor(() => {
      expect(order).toEqual(["start import 1 chat attachment"]);
    });
    gate.resolve();
    await pending;
    expect(order).toEqual([
      "start import 1 chat attachment",
      "end import 1 chat attachment",
      "start import 2 chat attachments",
      "end import 2 chat attachments",
    ]);
    await vi.waitFor(() => {
      expect(imports.pendingOf(session)).toBeUndefined();
    });
  });

  it("logs a failed import and forgets it", async () => {
    const setup = deps(() => Promise.reject(new Error("refused")));
    const imports = new ChatAttachments(setup.deps);
    const session = brandString<SessionId>(SESSION);
    imports.begin(session, [typed(image("a1"))]);
    await imports.pendingOf(session);
    expect(setup.warnings).toEqual([
      `could not import the chat attachments of session ${SESSION}: refused`,
    ]);
    await vi.waitFor(() => {
      expect(imports.pendingOf(session)).toBeUndefined();
    });
  });

  it("imports nothing while no attachment service is mounted", async () => {
    const run = vi.fn<ChatAttachmentDeps["run"]>();
    const setup = deps(run);
    const imports = new ChatAttachments({ ...setup.deps, attachments: () => undefined });
    const session = brandString<SessionId>(SESSION);
    imports.begin(session, [typed(image("a1"))]);
    await imports.pendingOf(session);
    expect(run).not.toHaveBeenCalled();
    expect(setup.warnings).toHaveLength(1);
  });
});

/** Register the pre-step listener on a bare context with fake deps; `run` waits for the returned gate. */
function listen(waitMs?: number) {
  const context = new Context();
  onTestFinished(async () => {
    vi.useRealTimers();
    await context.fiber.dispose();
  });
  const gate = Promise.withResolvers<void>();
  const run = vi.fn<ChatAttachmentDeps["run"]>(async () => {
    await gate.promise;
    return standIn({ record: "r", outputs: [] });
  });
  const setup = deps(run);
  registerChatAttachments(context, setup.deps, waitMs);
  return { context, gate, run, warnings: setup.warnings, inner: { calls: 0 } };
}

describe("the bounded wait of the pre-step listener", () => {
  it("waits 30 seconds by default", () => {
    expect(CHAT_IMPORT_WAIT_MS).toBe(30_000);
  });

  it("goes on after the limit while the import has not settled, and the import still finishes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { context, gate, run, warnings, inner } = listen(5_000);
    const stepping = preStep(
      context,
      inner,
      [typed(image("a1"))],
      SESSION,
      new AbortController().signal,
    );
    // `vi.waitFor` would advance the fake clock; `setImmediate` is real and lets the file copy finish.
    while (run.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(inner.calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await stepping;
    expect(inner.calls).toBe(1);
    expect(warnings).toEqual([
      `the chat attachments of session ${SESSION} are still being imported after 5000 ms; the step goes on without them`,
    ]);
    expect(vi.getTimerCount()).toBe(0);
    gate.resolve();
    await expect(run.mock.results[0]?.value).resolves.toBeDefined();
  });

  it("clears its timer when the import settles in time and when the step is stopped", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { context, gate, run, warnings, inner } = listen();
    gate.resolve();
    await preStep(context, inner, [typed(image("a1"))], SESSION, new AbortController().signal);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const stop = new AbortController();
    const stepping = preStep(context, inner, [typed(image("a2"))], SESSION, stop.signal);
    stop.abort();
    await stepping;
    expect(inner.calls).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(warnings).toEqual([]);
  });
});
