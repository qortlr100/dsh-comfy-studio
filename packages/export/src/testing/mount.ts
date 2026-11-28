/**
 * A mounted stack for the tests of the export plugin: the real project layer on one Cordis context, an asset store
 * over real files in the project folder (the layout of `@cs/asset`: `.comfy-studio/assets/objects/<sha256>` and the
 * appended `index.jsonl`), and fake exporters that give a project's things to the archive the way the component
 * exporters do. The component exporters themselves are tested in their packages.
 *
 * @module @cs/export/testing/mount
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { brandString } from "@deepseek-ai/dsh-brand";
import { onTestFinished } from "vitest";
import CsProject from "@cs/project";
import { PROJECT_DIR } from "@cs/project/folder";
import { tempRoot, userOrigin } from "@cs/project/testing/support";
import {
  chatProject,
  provideChatServices,
  type TestChatServices,
} from "@cs/project/testing/workspaces";
import type { AssetFacts, AssetId, AssetStore, ExporterSpec, ProjectId } from "@cs/project/types";

/** An asset store over the files of the project folders. */
export class DiskAssets implements AssetStore {
  /** Asset ID → what the store knows of it. */
  readonly known = new Map<AssetId, { mime: string; name: string; folder: string }>();

  has(asset: AssetId): boolean {
    return this.known.has(asset);
  }

  get(asset: AssetId): AssetFacts {
    const found = this.known.get(asset);
    if (found === undefined) throw new Error(`unknown asset ${asset}`);
    return { mime: found.mime, name: found.name };
  }

  read(asset: AssetId): Uint8Array {
    const found = this.known.get(asset);
    if (found === undefined) throw new Error(`unknown asset ${asset}`);
    return readFileSync(join(found.folder, PROJECT_DIR, "assets", "objects", asset));
  }

  path(asset: AssetId): string | null {
    const found = this.known.get(asset);
    return found === undefined ? null : join(found.folder, PROJECT_DIR, "assets", "objects", asset);
  }

  importAsset(
    project: ProjectId,
    source: Uint8Array | { path: string },
    meta: { mime: string; name: string },
  ): AssetId {
    throw new Error(`DiskAssets.add is the way to bring bytes in (${project}, ${meta.name}).`);
  }

  url(asset: AssetId): string {
    return `/api/cs/asset?id=${asset}`;
  }

  /**
   * Write bytes into a project folder as the asset store would.
   * @param folder - the project folder.
   * @param bytes - the content.
   * @param meta - the media type and name.
   * @returns the asset ID.
   */
  add(folder: string, bytes: string, meta: { mime: string; name: string }): AssetId {
    const id = brandString<AssetId>(createHash("sha256").update(bytes).digest("hex"));
    const objects = join(folder, PROJECT_DIR, "assets", "objects");
    mkdirSync(objects, { recursive: true });
    writeFileSync(join(objects, id), bytes);
    appendFileSync(
      join(folder, PROJECT_DIR, "assets", "index.jsonl"),
      `${JSON.stringify({ id, ...meta, size_bytes: bytes.length })}\n`,
    );
    this.known.set(id, { ...meta, folder });
    return id;
  }
}

/** What a test drives. */
export interface Mounted {
  context: Context;
  csProject: CsProject;
  assets: DiskAssets;
  /** The stand-ins for dsh's workspace registry and sessions. */
  services: TestChatServices;
  /** The folder of the one project. */
  folder: string;
  project: ProjectId;
  /** Register a component key and an exporter of it; removed with the context. */
  exporter(component: string, spec: Omit<ExporterSpec, "component">): void;
}

/**
 * Mount the stack with one project.
 * @param title - the project's title.
 * @returns the handle the tests drive.
 */
export async function mount(title = "Export test"): Promise<Mounted> {
  const root = tempRoot();
  const context = new Context();
  onTestFinished(async () => {
    await context.fiber.dispose();
  });
  const services = provideChatServices(context);
  await context
    .plugin(CsProject, {
      projectsFolder: join(root, "projects"),
      cpuConcurrency: 1,
      gpuConcurrency: 1,
      promptSectionOrder: 4900,
    })
    .await();
  const assets = new DiskAssets();
  context.csProject.registerAssetStore(assets);
  const project = await chatProject(context.csProject, services, title, userOrigin());
  const folder = context.csProject.openProject(project).path;
  return {
    context,
    csProject: context.csProject,
    assets,
    services,
    folder,
    project,
    exporter(component, spec) {
      context.csProject.registerComponent(component);
      context.csProject.registerExporter({ component, ...spec });
    },
  };
}
