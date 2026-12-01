/**
 * Sign-in from the settings screen, a host plugin without a service. dsh's authorization seam
 * (`ctx.authorization`) holds flows that obtain a credential by talking to a human, and dsh's own
 * web screen starts none of them. This plugin offers the flows its configuration names (`flows`,
 * from `CS_SIGN_IN_FLOWS`) to our settings screen through HTTP routes on the Connection
 * (`routes.ts`), and holds each attempt in host memory so the screen can read it by polling
 * (`attempts.ts`).
 *
 * It registers no agent tool and no project operation: signing in and out are the owner's alone.
 * It never reads a credential record's value. Which flows a deployment offers is configuration,
 * never written in this repository.
 *
 * The design is `docs/archive/PLAN_3-7.md`.
 *
 * @module @cs/sign-in
 */
import { randomBytes } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-authorization";
import type {} from "@deepseek-ai/dsh-client-connection";
import { parseCredentialKey } from "@deepseek-ai/dsh-credentials";
import z from "@deepseek-ai/schemastery";
import { AttemptManager } from "./attempts.ts";
import { signInRoutes } from "./routes.ts";
import { FLOW_KEY_PATTERN, SIGN_IN_LIMITS, type FlowKey } from "./types.ts";

export * from "./types.ts";
export { SignInError, STATUS_OF } from "./errors.ts";
export { AttemptManager, CANCEL_WAIT_MS, type AttemptDeps, type Timers } from "./attempts.ts";
export { signInRoutes, type RouteDeps } from "./routes.ts";

/** The plugin's name. */
export const name = "cs-sign-in";

/** The services the plugin needs. */
export const inject = ["authorization", "credentials"];

/** `cs-sign-in` plugin configuration. */
export interface Config {
  /** The credential keys of the flows to offer, `<scope>/<id>`, joined with commas. */
  flows?: string;
  /** The longest an attempt runs, in milliseconds. */
  attemptTimeoutMs?: number;
  /** How long an ended attempt can still be read, in milliseconds. */
  keepEndedMs?: number;
}

/** Loader validation. */
export const Config: z<Config> = z.object({
  flows: z.string(),
  attemptTimeoutMs: z.number().min(1000).default(900_000),
  keepEndedMs: z.number().min(0).default(300_000),
});

/**
 * @param key - a configured key.
 * @returns whether dsh accepts it as a credential key.
 */
function isCredentialKey(key: string): boolean {
  if (!FLOW_KEY_PATTERN.test(key)) return false;
  try {
    parseCredentialKey(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the `flows` setting.
 * @param flows - the comma-joined keys, if given.
 * @param warn - told about each key that is left out.
 * @returns the keys, trimmed, without empties and repeats, each a valid credential key, at most
 *   {@link SIGN_IN_LIMITS.flows}, in the order given.
 */
export function parseFlows(flows: string | undefined, warn: (message: string) => void): FlowKey[] {
  const keys: FlowKey[] = [];
  for (const part of (flows ?? "").split(",")) {
    const key = part.trim();
    if (key === "" || keys.includes(key)) continue;
    if (!isCredentialKey(key)) {
      warn(`The sign-in flow "${key}" is not a credential key (<scope>/<id>); it is left out.`);
      continue;
    }
    if (keys.length >= SIGN_IN_LIMITS.flows) {
      warn(`More than ${SIGN_IN_LIMITS.flows} sign-in flows are configured; "${key}" is left out.`);
      continue;
    }
    keys.push(key);
  }
  return keys;
}

/**
 * Offer the configured flows on the Connection while the plugin is up.
 * @param ctx - the plugin's context.
 * @param config - the flows and the durations.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const settings = Config(config);
  const log = ctx.logger("csSignIn");
  const flows = parseFlows(settings.flows, (message) => {
    log.warn(message);
  });
  const attempts = new AttemptManager({
    authorization: {
      describe: (key) => ctx.authorization.describe(parseCredentialKey(key)),
      begin: (request) =>
        ctx.authorization.begin({ ...request, key: parseCredentialKey(request.key) }),
    },
    timers: {
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        // An attempt's timer must not keep the process alive on its own.
        timer.unref();
        return () => {
          clearTimeout(timer);
        };
      },
    },
    newId: () => randomBytes(16).toString("hex"),
    attemptTimeoutMs: settings.attemptTimeoutMs ?? 900_000,
    keepEndedMs: settings.keepEndedMs ?? 300_000,
    onEnded: (key, status, error) => {
      if (status === "failed") log.warn("the sign-in %s failed: %s", key, error ?? "");
    },
  });
  ctx.effect(
    () => () => {
      attempts.dispose();
    },
    "csSignIn attempts",
  );
  ctx.inject(["connection"], (connected) => {
    const routes = signInRoutes({
      flows,
      authorization: { describe: (key) => ctx.authorization.describe(parseCredentialKey(key)) },
      credentials: {
        describeRecord: (key) => ctx.credentials.describeRecord(parseCredentialKey(key)),
        deleteRecord: (key) => ctx.credentials.deleteRecord(parseCredentialKey(key)),
      },
      attempts,
      onInternalError: (message) => {
        log.warn("a sign-in route failed: %s", message);
      },
    });
    for (const route of routes) {
      connected.effect(() => {
        const dispose = connected.connection.fetch.register(route);
        return async () => {
          await dispose();
        };
      }, `csSignIn ${route.path}`);
    }
  });
}
