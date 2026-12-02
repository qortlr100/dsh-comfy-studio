/**
 * Read-only agent tool of `@cs/library`: `cs_library_list`. Agents can inspect what the user has
 * placed in the cross-episode shared library, then propose `<component>.import_shared` on a
 * project; agents have no tool to overwrite or delete items in the shared library.
 *
 * @module @cs/library/tools
 */
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { LibraryStore } from "./store.ts";
import { LIBRARY_KINDS, LIBRARY_LIMITS, LIBRARY_TOOLS, type LibraryKind } from "./types.ts";

/** Result schema exposed to dsh tools runtime. */
export const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    total: { type: "integer", required: true },
    items: {
      type: "array",
      required: true,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string", required: true },
          kind: { type: "string", required: true },
          name: { type: "string", required: true },
          summary: { type: "string", required: true },
          rev: { type: "integer", required: true },
          blob_count: { type: "integer", required: true },
        },
      },
    },
    summary: { type: "string", required: true },
  },
} as const;

interface ToolItemEntry {
  id: string;
  kind: LibraryKind;
  name: string;
  summary: string;
  rev: number;
  blob_count: number;
}

/** Value returned by `cs_library_list`. */
export interface LibraryListToolValue {
  total: number;
  items: ToolItemEntry[];
  summary: string;
}

function render(_args: unknown, value: LibraryListToolValue): ContentBlock[] {
  return [{ type: "text", text: value.summary }];
}

/**
 * Build the read-only `cs_library_list` tool.
 * @param store - the shared library store.
 */
export function libraryTools(store: Pick<LibraryStore, "list">): ToolDefinition[] {
  return [
    defineTool({
      name: LIBRARY_TOOLS.list,
      description:
        "List items in the user's cross-episode shared library (workflows, characters, locations, styles), newest updated first. Optionally filter by `kind` or words in `query`. Read-only; use each component's `*_import_shared` tool to propose importing one into the current project.",
      parameters: {
        kind: {
          type: "string",
          enum: [...LIBRARY_KINDS],
          description: "Filter by item kind.",
        },
        query: {
          type: "string",
          description: "Words to look for in item names and summaries.",
        },
      },
      output: {
        schema: RESULT_SCHEMA,
        render,
      },
      execute: (args) => {
        const query =
          typeof args.query === "string" && args.query.length > LIBRARY_LIMITS.queryChars
            ? args.query.slice(0, LIBRARY_LIMITS.queryChars)
            : args.query;
        const all = store.list({
          ...(args.kind === undefined ? {} : { kind: args.kind }),
          ...(query === undefined ? {} : { query }),
        });
        const shown = all.slice(0, LIBRARY_LIMITS.toolListItems).map((item) => ({
          id: item.id,
          kind: item.kind,
          name: item.name,
          summary: item.summary,
          rev: item.rev,
          blob_count: item.blob_count,
        }));
        const lines = shown.map(
          (item) =>
            `${item.id} [${item.kind}] "${item.name}" rev=${String(item.rev)} blobs=${String(item.blob_count)}${item.summary === "" ? "" : ` — ${item.summary}`}`,
        );
        const header = `Shared library: ${String(all.length)} item${all.length === 1 ? "" : "s"}${all.length > shown.length ? ` (showing ${String(shown.length)})` : ""}.`;
        const summary = lines.length === 0 ? header : `${header}\n${lines.join("\n")}`;
        const value: LibraryListToolValue = { total: all.length, items: shown, summary };
        return Promise.resolve(value);
      },
    }),
  ];
}
