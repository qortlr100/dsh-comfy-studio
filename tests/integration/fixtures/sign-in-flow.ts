// A throwaway plugin that registers made-up authorization flows for the sign-in tests (stage 3-7).
// The flows talk to the human the three ways a real one does (a choice, a notice with a page and a
// code, a typed text or secret) and commit a record in dsh's credential store, with no network and
// no real account. dsh's Node loads this file directly through a patch row.
//
// The keys: ALPHA is the flow the tests name in CS_SIGN_IN_FLOWS; HIDDEN is registered but never
// configured, so the routes must refuse it.

import { existsSync } from "node:fs";
import type { Context } from "@deepseek-ai/cordis";

export const ALPHA_KEY = "cs-test-flow/alpha";
export const HIDDEN_KEY = "cs-test-flow/hidden";
export const ALPHA_LABEL = "Test Account Alpha";

/** The methods of ALPHA. */
export const METHOD_WEB = "web";
export const METHOD_KEY = "key";
/** The choices the `web` method offers. */
export const OPTION_PAGE = "page";
export const OPTION_DEVICE = "device";

export const PAGE_URL = "https://sign-in.test.invalid/authorize?state=cs-test";
export const DEVICE_URL = "https://sign-in.test.invalid/device";
export const DEVICE_CODE = "ABCD-1234";
/** Typing this as the pasted code makes the flow fail. */
export const WRONG_CODE = "cs-test-wrong-code";
/** A token-shaped run the failure sentence carries; it must not reach the screen. */
export const LEAKY_TOKEN = "csTESTtoken0123456789abcdefghijklmnopqrstuv";

// `@deepseek-ai/dsh-authorization` does not resolve from tests/ (only packages that list it can
// import it), so the part of the service this fixture uses is declared here and read off `ctx`
// with a guard rather than through a module augmentation (another fixture already augments
// `Context` for the root program).
interface Session {
  readonly method: string;
  readonly signal: AbortSignal;
  commit(record: unknown): Promise<void>;
  notify(notice: { message: string; url?: string; code?: string }): void;
  prompt(prompt: Record<string, unknown>): Promise<string>;
}
interface Flow {
  key: string;
  label: string;
  methods: { id: string; label: string }[];
  run(session: Session): Promise<void>;
}
interface Authorization {
  registerFlow(flow: Flow): () => void;
}

interface FixtureConfig {
  /** The `device` choice waits until this file exists: the test "approves on the other page". */
  approveFile: string;
}

export const inject = ["authorization"];

function authorizationOf(ctx: Context): Authorization {
  const service: unknown = Reflect.get(ctx, "authorization");
  if (
    typeof service !== "object" ||
    service === null ||
    !("registerFlow" in service) ||
    typeof service.registerFlow !== "function"
  ) {
    throw new TypeError("ctx.authorization is not the authorization service.");
  }
  const registerFlow = service.registerFlow.bind(service);
  return {
    registerFlow: (flow) => {
      const dispose: unknown = registerFlow(flow);
      if (typeof dispose !== "function") throw new TypeError("registerFlow gave no disposer.");
      return () => {
        dispose();
      };
    },
  };
}

/** Wait for the approval file, the way a device grant polls its issuer. */
function approved(file: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (!existsSync(file)) return;
      clearInterval(timer);
      resolve();
    }, 50);
    signal.addEventListener(
      "abort",
      () => {
        clearInterval(timer);
        reject(new Error("The sign-in was withdrawn."));
      },
      { once: true },
    );
  });
}

async function runWeb(session: Session, config: FixtureConfig): Promise<void> {
  const choice = await session.prompt({
    kind: "select",
    message: "Pick how to sign in:",
    options: [
      { id: OPTION_PAGE, label: "Page login" },
      { id: OPTION_DEVICE, label: "Device code login" },
    ],
  });
  if (choice === OPTION_DEVICE) {
    session.notify({
      message: "Enter this code on the verification page.",
      url: DEVICE_URL,
      code: DEVICE_CODE,
    });
    await approved(config.approveFile, session.signal);
  } else {
    session.notify({ message: "Open the page, sign in and paste the code.", url: PAGE_URL });
    const code = await session.prompt({
      kind: "text",
      message: "Paste the code the page shows:",
      placeholder: "code#state",
    });
    if (code === WRONG_CODE) {
      throw new Error(`The exchange was refused for ${code}; token=${LEAKY_TOKEN}`);
    }
  }
  await session.commit({ kind: "grant", payload: { made: "by the sign-in fixture" } });
}

async function runKey(session: Session): Promise<void> {
  const key = await session.prompt({ kind: "secret", message: "Paste the key:" });
  await session.commit({ kind: "api-key", key });
}

export function apply(ctx: Context, config: FixtureConfig): void {
  const authorization = authorizationOf(ctx);
  ctx.effect(
    () =>
      authorization.registerFlow({
        key: ALPHA_KEY,
        label: ALPHA_LABEL,
        methods: [
          { id: METHOD_WEB, label: "Sign in on a page" },
          { id: METHOD_KEY, label: "Paste a key" },
        ],
        run: (session) =>
          session.method === METHOD_KEY ? runKey(session) : runWeb(session, config),
      }),
    "cs-test sign-in flow alpha",
  );
  ctx.effect(
    () =>
      authorization.registerFlow({
        key: HIDDEN_KEY,
        label: "Test Account Hidden",
        methods: [{ id: METHOD_WEB, label: "Sign in on a page" }],
        run: (session) => runWeb(session, config),
      }),
    "cs-test sign-in flow hidden",
  );
}
