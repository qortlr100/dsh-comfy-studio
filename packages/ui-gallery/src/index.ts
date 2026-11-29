// Host half. The gallery has no host-side work: it reads and changes the project through the
// view API and the asset component's routes. dsh still needs this entry to load the package.

import type { Context } from "@deepseek-ai/cordis";

export const name = "cs-ui-gallery";

export function apply(_ctx: Context): void {}
