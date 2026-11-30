// Host half. This view has no host-side work: it reads and changes through the shell's
// browser-side service. dsh still needs this entry to load the package.

import type { Context } from "@deepseek-ai/cordis";

export const name = "cs-ui-generation";

export function apply(_ctx: Context): void {}
