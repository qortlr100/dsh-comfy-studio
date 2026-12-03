/**
 * The external image generation feature component as `ctx.csImage` (`@cs/image`). Registers the `image` component,
 * its reducer, and `image.settings` unconditionally so existing project histories always replay and stay valid, and
 * registers `image.targets` + `image.generate` only while `ctx.csCatalog` serves at least one `image` entry.
 *
 * @module @cs/image
 */
import { servesPrimitive } from "@cs/catalog";
import type {} from "@cs/canvas";
import type {} from "@cs/character";
import { CHARACTER_REFERENCE_KIND } from "@cs/character/types";
import type {} from "@cs/document";
import { DOCUMENT_REFERENCE_KIND } from "@cs/document/types";
import type {} from "@cs/location";
import { LOCATION_REFERENCE_KIND } from "@cs/location/types";
import { ProjectError } from "@cs/project";
import type { ProjectState, RecordId } from "@cs/project/types";
import type {} from "@cs/style";
import { STYLE_REFERENCE_KIND } from "@cs/style/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { imageCatalogOperations, imageSettingsOperations, type ImageDeps } from "./operations.ts";
import { imageReducer } from "./reducer.ts";
import { IMAGE_COMPONENT, IMAGE_OPERATIONS, type ImageTargetEntry } from "./types.ts";

export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** External image generation feature component (`@cs/image`). */
    csImage: CsImage;
  }
}

/** `csImage` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

function latestEntityVersion(
  state: ProjectState,
  idOrName: string,
  entity: "character" | "location" | "style" | "document",
  resolver: { resolve(state: ProjectState, ref: string): { id: RecordId } | undefined } | undefined,
  kind: string,
  latestVersion: (kind: string, id: RecordId) => number | null,
): { id: RecordId; version: number } {
  if (resolver === undefined) {
    throw new ProjectError("invalid_params", `The ${entity} component is not available.`);
  }
  const item = resolver.resolve(state, idOrName);
  if (item === undefined) {
    throw new ProjectError("invalid_params", `Unknown ${entity} ${JSON.stringify(idOrName)}.`);
  }
  const version = latestVersion(kind, item.id);
  if (version === null) {
    throw new ProjectError(
      "invalid_params",
      `No active version found for ${entity} ${JSON.stringify(idOrName)}.`,
    );
  }
  return { id: item.id, version };
}

/** External image generation feature component. */
export default class CsImage extends Service {
  static inject = ["csProject", "csCatalog"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csImage");
    ctx.effect(() => ctx.csProject.registerComponent(IMAGE_COMPONENT), "csImage component");
    ctx.effect(
      () => ctx.csProject.registerReducer(IMAGE_COMPONENT, imageReducer),
      "csImage reducer",
    );

    for (const spec of imageSettingsOperations()) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csImage ${spec.name}`);
    }

    const deps: ImageDeps = {
      entry(target) {
        if (target !== undefined) {
          const entry = ctx.csCatalog.get({
            primitive: "image",
            provider: target.provider,
            target: target.target,
          });
          if (entry === undefined) {
            throw new ProjectError(
              "invalid_params",
              `There is no image target called ${target.provider}/${target.target}. Call cs_image_targets to see the targets.`,
            );
          }
          return entry;
        }
        const entries = ctx.csCatalog
          .list({ primitive: "image" })
          .filter((entry) => servesPrimitive(entry, ["image"]));
        const [only, ...rest] = entries;
        if (only === undefined || rest.length > 0 || !servesPrimitive(only, ["image"])) {
          throw new ProjectError(
            "invalid_params",
            entries.length === 0
              ? "There is no external image generation target configured."
              : "There is more than one external image target; call cs_image_targets and pass `target`.",
          );
        }
        return only;
      },
      async targets(): Promise<ImageTargetEntry[]> {
        const summary = await ctx.csCatalog.summary();
        return summary
          .filter((item) => item.primitive === "image")
          .map((item): ImageTargetEntry => {
            const facts = item.facts !== null && "defaultModel" in item.facts ? item.facts : null;
            return {
              provider: item.provider,
              target: item.target,
              label: facts?.label ?? null,
              default_model: facts?.defaultModel ?? null,
              models: facts?.models ?? [],
              sizes: facts?.sizes ?? [],
              qualities: facts?.qualities ?? [],
              backgrounds: facts?.backgrounds ?? [],
              formats: facts?.formats ?? [],
              default_format: facts?.defaultFormat ?? null,
              max_count: facts?.maxCount ?? null,
              supports_edit: facts?.supportsEdit ?? false,
              max_input_images: facts?.maxInputImages ?? null,
              description: item.description,
              problem: item.problem,
            };
          });
      },
      assets: () => ctx.csProject.assets(),
      characterVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "character",
          ctx.get("csCharacter"),
          CHARACTER_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      locationVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "location",
          ctx.get("csLocation"),
          LOCATION_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      styleVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "style",
          ctx.get("csStyle"),
          STYLE_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
      documentVersion: (state, idOrName) =>
        latestEntityVersion(
          state,
          idOrName,
          "document",
          ctx.get("csDocument"),
          DOCUMENT_REFERENCE_KIND,
          (kind, id) => ctx.csProject.latestVersion(state, kind, id),
        ),
    };

    const specs = imageCatalogOperations(deps);
    ctx.effect(
      () =>
        ctx.csCatalog.whileServing(["image"], () => {
          const disposers = specs.map((spec) => ctx.csProject.registerOperation(spec));
          return () => {
            for (const dispose of disposers) dispose();
          };
        }),
      "csImage catalog operations",
    );
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [IMAGE_OPERATIONS.generate],
            kind: "image",
            column: 2,
          }),
        "csImage canvas nodes",
      );
    });
  }
}
