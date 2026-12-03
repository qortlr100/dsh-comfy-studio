/**
 * The dialogue speech synthesis feature component as `ctx.csSpeech` (`@cs/speech`). Registers the `speech` component,
 * its reducer, and `speech.settings` unconditionally so existing project histories always replay and stay valid, and
 * registers `speech.voices` + `speech.synthesize` only while `ctx.csCatalog` serves at least one `speech` entry.
 *
 * @module @cs/speech
 */
import { servesPrimitive } from "@cs/catalog";
import type {} from "@cs/canvas";
import type {} from "@cs/character";
import { CHARACTER_REFERENCE_KIND } from "@cs/character/types";
import type {} from "@cs/document";
import { DOCUMENT_REFERENCE_KIND } from "@cs/document/types";
import { ProjectError } from "@cs/project";
import type { ProjectState, RecordId } from "@cs/project/types";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import {
  speechCatalogOperations,
  speechSettingsOperations,
  type SpeechDeps,
} from "./operations.ts";
import { speechReducer } from "./reducer.ts";
import { SPEECH_COMPONENT, SPEECH_OPERATIONS, type SpeechTargetEntry } from "./types.ts";

export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Dialogue speech synthesis feature component (`@cs/speech`). */
    csSpeech: CsSpeech;
  }
}

/** `csSpeech` plugin configuration: none. */
export type Config = object;

/** Loader validation. */
export const Config: z<Config> = z.object({});

function latestEntityVersion(
  state: ProjectState,
  idOrName: string,
  entity: "character" | "document",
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

/** Dialogue speech synthesis feature component. */
export default class CsSpeech extends Service {
  static inject = ["csProject", "csCatalog"];
  static Config = Config;

  constructor(ctx: Context, _config: Config) {
    super(ctx, "csSpeech");
    ctx.effect(() => ctx.csProject.registerComponent(SPEECH_COMPONENT), "csSpeech component");
    ctx.effect(
      () => ctx.csProject.registerReducer(SPEECH_COMPONENT, speechReducer),
      "csSpeech reducer",
    );

    for (const spec of speechSettingsOperations()) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csSpeech ${spec.name}`);
    }

    const deps: SpeechDeps = {
      entry(target) {
        if (target !== undefined) {
          const entry = ctx.csCatalog.get({
            primitive: "speech",
            provider: target.provider,
            target: target.target,
          });
          if (entry === undefined) {
            throw new ProjectError(
              "invalid_params",
              `There is no speech synthesis target called ${target.provider}/${target.target}. Call cs_speech_voices to see the targets.`,
            );
          }
          return entry;
        }
        const entries = ctx.csCatalog
          .list({ primitive: "speech" })
          .filter((entry) => servesPrimitive(entry, ["speech"]));
        const [only, ...rest] = entries;
        if (only === undefined || rest.length > 0 || !servesPrimitive(only, ["speech"])) {
          throw new ProjectError(
            "invalid_params",
            entries.length === 0
              ? "There is no speech synthesis target configured."
              : "There is more than one speech target; call cs_speech_voices and pass `target`.",
          );
        }
        return only;
      },
      async targets(): Promise<SpeechTargetEntry[]> {
        const summary = await ctx.csCatalog.summary();
        return summary
          .filter((item) => item.primitive === "speech")
          .map((item): SpeechTargetEntry => {
            const facts = item.facts !== null && "voices" in item.facts ? item.facts : null;
            return {
              provider: item.provider,
              target: item.target,
              label: facts?.label ?? null,
              model: facts?.model ?? null,
              voices: facts?.voices ?? [],
              formats: facts?.formats ?? [],
              default_format: facts?.defaultFormat ?? null,
              speed_range: facts?.speedRange ?? null,
              supports_reference_audio: facts?.supportsReferenceAudio ?? false,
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

    const specs = speechCatalogOperations(deps);
    ctx.effect(
      () =>
        ctx.csCatalog.whileServing(["speech"], () => {
          const disposers = specs.map((spec) => ctx.csProject.registerOperation(spec));
          return () => {
            for (const dispose of disposers) dispose();
          };
        }),
      "csSpeech catalog operations",
    );
    ctx.inject(["csCanvas"], (canvas) => {
      canvas.effect(
        () =>
          canvas.csCanvas.registerMaker({
            operations: [SPEECH_OPERATIONS.synthesize],
            kind: "speech",
            column: 2,
          }),
        "csSpeech canvas nodes",
      );
    });
  }
}
