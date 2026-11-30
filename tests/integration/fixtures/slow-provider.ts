// A throwaway generation provider for the generation view's test. Next to the instant entry of
// `catalog-provider.ts` (`fake/one`) it registers two more `graph` entries on the same fake
// provider: `fake/slow`, whose run stays queued until it is stopped (so a batch can be seen
// unfinished and stopped), and `fake/broken`, whose run fails after it was queued. dsh's Node loads
// this file directly through a patch row, so it takes its services from `ctx`.

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@cs/catalog";
import { fakeGraphEntry } from "@cs/catalog/testing/fake-provider";

export const SLOW_TARGET = "slow";
export const BROKEN_TARGET = "broken";
/** The sentence the broken entry's run fails with. */
export const BROKEN_MESSAGE = "The fake server broke on purpose.";

export const inject = ["csCatalog"];

export function apply(ctx: Context): void {
  // A promise that never settles: the run goes on only when its signal aborts.
  ctx.effect(() =>
    ctx.csCatalog.register(
      fakeGraphEntry({ target: SLOW_TARGET, hold: new Promise<void>(() => undefined) }),
    ),
  );
  ctx.effect(() =>
    ctx.csCatalog.register(fakeGraphEntry({ target: BROKEN_TARGET, failure: BROKEN_MESSAGE })),
  );
}
