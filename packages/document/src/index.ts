/**
 * The document feature component as the `csDocument` Cordis service. It registers the `doc` component with its reducer
 * and operations, and gives the components that read documents (the chat references, the views) `resolve` and
 * `readText`. The design is `docs/archive/PLAN_2-3g.md`.
 *
 * @module @cs/document
 */
// Types only: the `csAsset` and `csCanvas` services on the context.
import type {} from "@cs/asset";
import type {} from "@cs/canvas";
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { registerChatDocuments } from "./chat-attachments.ts";
import { documentExporter } from "./export.ts";
import { describeDocument, DOCUMENT_MENTION_KIND } from "./mention.ts";
import { documentOperations } from "./operations.ts";
import { findDocument, sliceOf } from "./read.ts";
import { docReducer, documentReferenceKind, emptySlice, latestBodyRecord } from "./reducer.ts";
import { readBlobText } from "./text.ts";
import { DOC_COMPONENT, DOC_OPERATIONS, type DocItem } from "./types.ts";

export * from "./types.ts";
export { documentReferenceKind } from "./reducer.ts";
export {
  ChatDocuments,
  isTextAttachment,
  noteText,
  registerChatDocuments,
  type AttachmentOutcome,
  type ChatDocumentDeps,
} from "./chat-attachments.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The document feature component: the project's documents (Markdown and text documents, and links). */
    csDocument: CsDocument;
  }
}

/** `csDocument` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

/** The document feature component. */
export default class CsDocument extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csDocument");
    ctx.effect(() => ctx.csProject.registerComponent(DOC_COMPONENT), "csDocument component");
    ctx.effect(
      () => ctx.csProject.registerReducer(DOC_COMPONENT, docReducer),
      "csDocument reducer",
    );
    ctx.effect(
      () => ctx.csProject.registerReferenceKind(documentReferenceKind),
      "csDocument reference kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerMentionKind({
          kind: DOCUMENT_MENTION_KIND,
          component: DOC_COMPONENT,
          describe: (state, id) => describeDocument(state, id, (item) => this.readText(item)),
        }),
      "csDocument mention kind",
    );
    ctx.effect(
      () =>
        ctx.csProject.registerExporter(
          documentExporter({ readText: (item) => this.readText(item) }),
        ),
      "csDocument exporter",
    );
    const log = ctx.logger("csDocument");
    // The text files a person attaches in a project's chat become documents, as the user.
    registerChatDocuments(ctx, {
      sessionProject: (session) => ctx.csProject.sessionProject(session),
      holdToolCalls: (session, work) => {
        ctx.csProject.holdToolCalls(session, work);
      },
      run: (request) => ctx.csProject.run(request),
      state: (project) => ctx.csProject.getState(project),
      readText: (item) => this.readText(item),
      attachments: () => ctx.get("attachments"),
      // The asset component's `stage` is the way bytes get into a project's folder for another component's
      // operation to take as an input. It is optional here: without it an attachment is skipped with a reason.
      stage: (project, bytes, meta) => ctx.get("csAsset")?.stage(project, bytes, meta),
      warn: (message) => {
        log.warn(message);
      },
    });
    const specs = documentOperations({
      assets: () => ctx.csProject.assets(),
      latestVersion: (state, kind, id) => ctx.csProject.latestVersion(state, kind, id),
    });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csDocument ${spec.name}`);
    }
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [DOC_OPERATIONS.create, DOC_OPERATIONS.import, DOC_OPERATIONS.addLink],
            kind: "document",
            column: 0,
            makes: (record) => record.status === "done",
            itemId: (record) => record.id,
            updateOperations: [DOC_OPERATIONS.update, DOC_OPERATIONS.restore],
            updatedItemId: (record) => {
              const doc = record.report?.["document"];
              return typeof doc === "string" ? doc : null;
            },
            deleteOperations: [DOC_OPERATIONS.delete],
            deletedItemIds: (record) => {
              const doc = record.report?.["document"];
              return typeof doc === "string" ? [doc] : [];
            },
          }),
        "csDocument canvas maker",
      );
      canvas.effect(
        () =>
          canvas.csCanvas.registerPlaceable({
            kind: "document",
            column: 0,
            resolve: (state, idOrName) => {
              const item = this.resolve(state, idOrName);
              if (item === undefined) return null;
              const slice = state.components.doc ?? emptySlice();
              return {
                itemId: item.id,
                label: item.name,
                recordId: latestBodyRecord(slice, item.id),
              };
            },
          }),
        "csDocument canvas placeable",
      );
    });
  }

  /**
   * @param state - a project's state.
   * @param idOrName - a document's ID, or its name (the whole name, trimmed, any case).
   * @returns the document, or undefined when the project has none by that ID, or none or several by that name.
   */
  resolve(state: ProjectState, idOrName: string): DocItem | undefined {
    return findDocument(sliceOf(state), idOrName);
  }

  /**
   * @param item - a document of a project.
   * @returns its whole current text, or null for a link and for a document whose blob the asset store cannot read (the
   *   object file is gone though the index lists it); a caller cannot tell the two apart by the item's `kind`.
   */
  readText(item: DocItem): string | null {
    const { content } = item;
    if (content === null) return null;
    return readBlobText(() => this.ctx.csProject.assets().read(content));
  }
}
