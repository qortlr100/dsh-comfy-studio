/**
 * What every media operation starts from: the one `source` input as an asset of this project with its facts and kind,
 * and a local file of it for ffmpeg. Stage plan: `docs/PLAN_2-6.md`.
 *
 * @module @cs/media/source
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OperationFailure } from "@cs/project";
import type { AssetFacts, AssetId, OperationContext, ProjectState } from "@cs/project/types";
import { MEDIA_SOURCE_ROLE, type MediaDeps } from "./types.ts";

/** What kind of picture, sound or file an asset is, by its media type. */
export type MediaKind = "image" | "video" | "audio" | "other";

/** The asset an operation looks at. */
export interface MediaSource {
  asset: AssetId;
  facts: AssetFacts;
  kind: MediaKind;
}

/**
 * @param mime - a media type.
 * @returns its kind.
 */
export function kindOf(mime: string): MediaKind {
  const family = mime.split("/")[0]?.toLowerCase();
  return family === "image" || family === "video" || family === "audio" ? family : "other";
}

/**
 * Whether an asset belongs to a project. The asset store is shared by all projects, so an asset ID that this project
 * does not hold must not be readable through it. An asset belongs when a record of the project made it, or when the
 * store keeps a copy of it in the project's own folder (the same bytes may also lie in another project's).
 * @param deps - the host's asset access.
 * @param state - the project's state.
 * @param asset - the asset.
 * @returns whether the project owns the asset.
 */
export function belongsToProject(deps: MediaDeps, state: ProjectState, asset: AssetId): boolean {
  if (Object.hasOwn(state.components.proj.created_by, asset)) return true;
  return deps.owns(asset, state.project.id);
}

/**
 * @param context - a running call.
 * @param deps - the host's asset access.
 * @returns the call's one `source` asset.
 * @throws OperationFailure `invalid_inputs` when there is not exactly one source, or it is not an asset of this project.
 */
export function sourceOf(context: OperationContext, deps: MediaDeps): MediaSource {
  const inputs = context.inputs.filter((input) => input.role === MEDIA_SOURCE_ROLE);
  const only = inputs[0];
  if (only === undefined || inputs.length !== 1 || only.resolved_asset === null) {
    throw new OperationFailure(
      "invalid_inputs",
      "Give exactly one input with role source: the asset to look at.",
    );
  }
  const asset = only.resolved_asset;
  if (!belongsToProject(deps, context.state, asset)) {
    throw new OperationFailure(
      "invalid_inputs",
      "That asset is not in this project. Find assets with cs_asset_list.",
    );
  }
  const facts = deps.facts(asset, context.state.project.id);
  return { asset, facts, kind: kindOf(facts.mime) };
}

/**
 * The local file of an asset for a program that reads files.
 * @param deps - the host's asset access.
 * @param asset - the asset.
 * @param context - the running call: its project, whose own copy is used first, and its scratch directory, which
 *   receives a copy of the bytes when the store keeps no local file.
 * @returns the path; the file must only be read.
 */
export function fileOf(
  deps: MediaDeps,
  asset: AssetId,
  context: Pick<OperationContext, "scratchDir" | "state">,
): string {
  // Any copy of the same bytes serves when the project has none on this machine.
  const path = deps.path(asset, context.state.project.id) ?? deps.path(asset);
  if (path !== null) return path;
  const copy = join(context.scratchDir, `source-${asset.slice(0, 16)}`);
  writeFileSync(copy, deps.read(asset));
  return copy;
}

/**
 * Run work over a local file of an asset ({@link fileOf}).
 * @param deps - the host's asset access.
 * @param asset - the asset.
 * @param context - the running call.
 * @param work - receives the file's path; it must only read the file.
 * @returns what `work` returns.
 */
export async function withFile<T>(
  deps: MediaDeps,
  asset: AssetId,
  context: Pick<OperationContext, "scratchDir" | "state">,
  work: (path: string) => Promise<T>,
): Promise<T> {
  return await work(fileOf(deps, asset, context));
}
