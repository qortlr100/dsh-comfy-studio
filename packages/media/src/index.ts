/**
 * The media inspection feature component as the `csMedia` Cordis service. It registers the `media` component with an
 * empty reducer and its read-only operations: `media.inspect` (facts and analysis as text) and `media.view` (pictures),
 * and `media.transcribe` when a transcription server is configured. Stage plan: `docs/PLAN_2-6.md`.
 *
 * @module @cs/media
 */
import type {} from "@cs/ffmpeg";
import type {} from "@deepseek-ai/dsh-credentials";
import { Service, type Context } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { mediaOperations } from "./operations.ts";
import { mediaReducer, type MediaSlice } from "./reducer.ts";
import { resolveApiKey, transcribeOperation, type KeyEnvironment } from "./transcribe.ts";
import {
  MEDIA_COMPONENT,
  type Config as MediaConfig,
  type MediaDeps,
  type TranscriptionConfig,
} from "./types.ts";

export * from "./types.ts";

declare module "@cs/project/types" {
  interface ComponentStates {
    /** The media component keeps no state; the slice is empty. Absent while the component is not loaded. */
    media?: MediaSlice;
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The media inspection feature component: read-only agent tools over a project's media. */
    csMedia: CsMedia;
  }
}

/** `csMedia` plugin configuration. */
export type Config = MediaConfig;

const transcriptionGroup = z.object({
  baseURL: z.string().required(),
  model: z.string().required(),
  apiKeyEnv: z.string().role("credential-ref"),
});
// `.default(undefined)` keeps an absent group absent, which is how dsh declares an optional group; the widening cast is
// the one dsh's own plugins use (tool-subagent's `allowedAgentPresets`).
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- widening to include undefined.
const optionalTranscription = transcriptionGroup as z<TranscriptionConfig | undefined>;

/** Loader validation. */
export const Config: z<Config> = z.object({
  transcription: optionalTranscription.default(undefined),
});

/**
 * @param value - a service read by name.
 * @returns whether it has the one method of DSH's launch environment that the key lookup uses.
 */
function isKeyEnvironment(value: unknown): value is KeyEnvironment {
  return (
    typeof value === "object" && value !== null && "get" in value && typeof value.get === "function"
  );
}

/** The media inspection feature component. */
export default class CsMedia extends Service {
  static inject = ["csProject"];
  static Config = Config;

  constructor(ctx: Context, config: Config) {
    super(ctx, "csMedia");
    const assets = ctx.csProject.assets();
    const deps: MediaDeps = {
      // ffmpeg is optional: it is read at each call, so a late or missing service is no problem.
      ffmpeg: () => ctx.get("csFfmpeg"),
      facts: (asset, project) => assets.get(asset, project),
      path: (asset, project) => assets.path(asset, project),
      read: (asset) => assets.read(asset),
      owns: (asset, project) => assets.path(asset, project) !== null,
    };
    ctx.effect(() => ctx.csProject.registerComponent(MEDIA_COMPONENT), "csMedia component");
    ctx.effect(
      () => ctx.csProject.registerReducer(MEDIA_COMPONENT, mediaReducer),
      "csMedia reducer",
    );
    for (const spec of mediaOperations(deps)) {
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csMedia ${spec.name}`);
    }
    // Transcription exists only when a server is configured: a tool that could only refuse would still be called.
    const { transcription } = config;
    if (transcription !== undefined) {
      // DSH's launch environment (the process environment plus the .env files), read when no credential service is
      // mounted; this package does not depend on its package, so the service is read by name and checked by shape.
      const launchEnvironment = (): KeyEnvironment | undefined => {
        const service: unknown = ctx.get("launchEnvironment");
        return isKeyEnvironment(service) ? service : undefined;
      };
      const spec = transcribeOperation({
        ...deps,
        transcription,
        fetch: globalThis.fetch,
        // Resolved at every call and never kept: the secret lives in DSH's credential store, the setting names it.
        apiKey: () =>
          resolveApiKey(ctx.get("credentials"), transcription.apiKeyEnv, launchEnvironment()),
      });
      ctx.effect(() => ctx.csProject.registerOperation(spec), `csMedia ${spec.name}`);
    }
  }
}
