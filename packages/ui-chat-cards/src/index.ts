// Host half. The chat cards have no host-side work: the operation tools already put what a
// card needs in their results (`@cs/project` agent-tools.ts, `presentationMeta`), and a decision
// goes through the view API. dsh still needs this entry to load the package.

import type { Context } from "@deepseek-ai/cordis";

export const name = "cs-ui-chat-cards";

export function apply(_ctx: Context): void {}
