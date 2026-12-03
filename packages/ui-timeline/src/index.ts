// Host half. The timeline editor reads and mutates the project through the view API and
// `@cs/timeline` operations; dsh still requires a host entry to load the plugin package.

import type { Context } from "@deepseek-ai/cordis";

export const name = "cs-ui-timeline";

export function apply(_ctx: Context): void {}
