/**
 * Exporters: how the owner of a kind of thing puts it into an export of the project as files a person can read
 * (`workflows/<name>.json`, `documents/<name>.md`). A component registers one exporter with the folder it fills;
 * `@cs/export` asks for the contributions of a project and writes them into an archive.
 *
 * Called by the `csProject` service only (`registerExporter`, `listExporters`, `exportProject`).
 *
 * @module @cs/project/exporters
 */
import { ProjectError } from "./shared.ts";
import type { ExporterSpec, ExportPart, ExportSelection, ProjectState } from "./types.ts";

/** A top folder of an export: lower-case letters, digits, `_` and `-`. */
const FOLDER_NAME = /^[a-z][a-z0-9_-]*$/;

/** The registered exporters. */
export class Exporters {
  /** Folder → its exporter, in registration order. */
  private readonly folders = new Map<string, ExporterSpec>();

  private readonly hasComponent: (key: string) => boolean;
  private readonly warn: (message: string) => void;

  /**
   * @param hasComponent - whether a component key is registered.
   * @param warn - takes the message of an exporter that threw.
   */
  constructor(hasComponent: (key: string) => boolean, warn: (message: string) => void) {
    this.hasComponent = hasComponent;
    this.warn = warn;
  }

  /**
   * @param spec - the folder and how its owner fills it.
   * @returns a function that removes the exporter.
   * @throws ProjectError `exporter_exists` for a folder that has an exporter; `invalid_params` for a malformed folder
   *   name and for an unregistered component key.
   */
  register(spec: ExporterSpec): () => void {
    if (!FOLDER_NAME.test(spec.folder)) {
      throw new ProjectError(
        "invalid_params",
        `Export folder ${JSON.stringify(spec.folder)} is not lower-case letters, digits, '_' and '-'.`,
      );
    }
    if (!this.hasComponent(spec.component)) {
      throw new ProjectError(
        "invalid_params",
        `The exporter of ${spec.folder} names the component '${spec.component}', which no plugin registered.`,
      );
    }
    if (this.folders.has(spec.folder)) {
      throw new ProjectError(
        "exporter_exists",
        `Export folder ${spec.folder} has an exporter already.`,
      );
    }
    this.folders.set(spec.folder, spec);
    return () => {
      if (this.folders.get(spec.folder) === spec) this.folders.delete(spec.folder);
    };
  }

  /** @returns the folders that have an exporter, in registration order. */
  list(): string[] {
    return [...this.folders.keys()];
  }

  /**
   * Ask every exporter for its part of a project. An exporter that throws gives an empty part with its message, so
   * one component's fault does not cost the user the rest of the export.
   * @param state - the project's current state.
   * @param selection - when given, only what it names is exported.
   * @returns one part per exporter, in registration order.
   */
  async collect(state: ProjectState, selection?: ExportSelection): Promise<ExportPart[]> {
    const parts: ExportPart[] = [];
    for (const spec of this.folders.values()) {
      try {
        const given = await spec.entries(state, selection);
        parts.push({
          component: spec.component,
          folder: spec.folder,
          entries: given.entries,
          manifest: given.manifest ?? {},
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.warn(`The exporter of ${spec.folder} failed: ${message}`);
        parts.push({
          component: spec.component,
          folder: spec.folder,
          entries: [],
          manifest: {},
          error: message,
        });
      }
    }
    return parts;
  }
}
