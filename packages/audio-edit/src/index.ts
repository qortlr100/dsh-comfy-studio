/**
 * Audio editing feature component as the `csAudioEdit` Cordis service.
 * Registers the `audioedit` component (no slice reducer — its WAV outputs enter `@cs/asset`
 * as pending assets) and its operations: `audioedit.split` and `audioedit.speed`.
 * Stage plan: `docs/PLAN_6-0.md`.
 *
 * Follows DreamVerse `@dv/audio-edit` (MIT, commit ec0ac62760); see `THIRD_PARTY_NOTICES.md`.
 *
 * @module @cs/audio-edit
 */
import type {} from "@cs/ffmpeg";
import type {} from "@cs/project";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { audioEditOperations } from "./operations.ts";
import {
  AUDIOEDIT_COMPONENT,
  AUDIOEDIT_DEFAULTS,
  type AudioEditDeps,
  type Config as AudioEditConfig,
} from "./types.ts";

export {
  atempoChain,
  cutsAtPauses,
  parseSilenceMetadata,
  speedAudio,
  splitAudio,
} from "./operations.ts";
export * from "./types.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The audio editing feature component: split and retime audio assets. */
    csAudioEdit: CsAudioEdit;
  }
}

/** `csAudioEdit` plugin configuration. */
export type Config = AudioEditConfig;

/** Loader validation. */
export const Config: z<Config> = z.object({
  pauseDb: z.number().default(AUDIOEDIT_DEFAULTS.pauseDb),
  minPauseSec: z.number().default(AUDIOEDIT_DEFAULTS.minPauseSec),
});

/** The audio editing feature component. */
export default class CsAudioEdit extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csAudioEdit");
    const assets = ctx.csProject.assets();
    const deps: AudioEditDeps = {
      ffmpeg: () => ctx.get("csFfmpeg"),
      hasAsset: (asset) => assets.has(asset),
      facts: (asset, project) => assets.get(asset, project),
      path: (asset, project) => assets.path(asset, project),
      read: (asset) => assets.read(asset),
      config: () => ({
        pauseDb: config.pauseDb ?? AUDIOEDIT_DEFAULTS.pauseDb,
        minPauseSec: config.minPauseSec ?? AUDIOEDIT_DEFAULTS.minPauseSec,
      }),
    };
    ctx.effect(() => ctx.csProject.registerComponent(AUDIOEDIT_COMPONENT), "csAudioEdit component");
    for (const spec of audioEditOperations(deps)) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csAudioEdit ${spec.name}`);
    }
  }
}
