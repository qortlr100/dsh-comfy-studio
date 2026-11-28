/**
 * The document feature component as the `csDocument` Cordis service. It registers the `doc` component with its reducer
 * and operations, and gives the components that read documents (the chat references, the views) `resolve` and
 * `readText`. The design is `docs/archive/PLAN_2-3g.md`.
 *
 * @module @cs/document
 */
import type { ProjectState } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { documentExporter } from "./export.ts";
import { describeDocument, DOCUMENT_MENTION_KIND } from "./mention.ts";
import { documentOperations } from "./operations.ts";
import { findDocument, sliceOf } from "./read.ts";
import { docReducer } from "./reducer.ts";
import { readBlobText } from "./text.ts";
import { DOC_COMPONENT, type DocItem, type DocSlice } from "./types.ts";

export * from "./types.ts";

declare module "@cs/project/types" {
  interface ComponentStates {
    /** The project's documents; absent while the document component is not loaded. */
    doc?: DocSlice;
  }
}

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
    const specs = documentOperations({ assets: () => ctx.csProject.assets() });
    for (const spec of specs) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csDocument ${spec.name}`);
    }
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
