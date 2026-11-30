// Host half. This screen has no host-side work: it reads and changes the server registry through
// the shell's browser-side service. dsh still needs this entry to load the package.

import type { Context } from "@deepseek-ai/cordis";

export const name = "cs-ui-settings";

export function apply(_ctx: Context): void {}
