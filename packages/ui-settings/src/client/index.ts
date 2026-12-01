// Browser half: two sections of dsh's settings screen. The first is for the registered ComfyUI
// servers; the second, "모델 로그인", is for the sign-in flows the host offers, and exists only when
// the host offers any. Exports `inject` and `apply` only; `ctx` stays in this file. The routes come
// through the shell's service (`ctx.csShell`). Design: docs/archive/PLAN_3-5.md "화면" and
// docs/archive/PLAN_3-7.md "화면".

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@cs/ui-shell/service";
import { createServerActions } from "./actions.ts";
import type { SettingsInjected } from "./contract.ts";
import { SECTION_ID, SECTION_ORDER, SIGN_IN_SECTION_ID, SIGN_IN_SECTION_ORDER } from "./ids.ts";
import { SettingsView } from "./SettingsView.tsx";
import { createSignInActions } from "./sign-in/actions.ts";
import type { SignInInjected } from "./sign-in/contract.ts";
import { SignInView } from "./sign-in/SignInView.tsx";
import { createSignInStore } from "./sign-in/store.ts";
import { createServersStore } from "./store.ts";
import { signInStrings, strings } from "./strings.ts";

export const inject = ["slots", "csShell"];

export function apply(ctx: Context): void {
  const actions = createServerActions(ctx.csShell);
  const store = createServersStore(actions);
  const injected: SettingsInjected = {
    control: store.control,
    hooks: { servers: store.servers, models: store.models, busy: actions.busy },
  };
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: SECTION_ID,
        order: SECTION_ORDER,
        label: () => strings.nav,
        inject: () => injected,
      },
      SettingsView,
    ),
  );

  registerSignIn(ctx);
}

/**
 * Register the sign-in section when the host offers a flow. The list is read once here: if the read
 * fails or the list is empty, nothing is registered (and nothing is shown). The registration is
 * made after the read, so a plugin that went down meanwhile must not make it.
 * @param ctx - the plugin's context.
 */
function registerSignIn(ctx: Context): void {
  const signInActions = createSignInActions(ctx.csShell);
  const signInStore = createSignInStore(signInActions, (message) => {
    ctx.csShell.reportFailure(new Error(message));
  });
  const face: SignInInjected = {
    control: signInStore.control,
    hooks: { flows: signInStore.flows, busy: signInActions.busy },
  };

  let disposed = false;
  let unregister: (() => void) | null = null;
  ctx.effect(
    () => () => {
      disposed = true;
      unregister?.();
      unregister = null;
    },
    "cs-ui-settings: sign-in section",
  );

  const probe = async (): Promise<void> => {
    const outcome = await signInActions.flows();
    if (disposed || outcome.status !== "ok" || outcome.value.length === 0) return;
    unregister = ctx.slots.inject("settings.section", () =>
      ctx.slots.register(
        {
          name: "settings.section",
          id: SIGN_IN_SECTION_ID,
          order: SIGN_IN_SECTION_ORDER,
          label: () => signInStrings.nav,
          inject: () => face,
        },
        SignInView,
      ),
    );
  };
  void probe();
}
