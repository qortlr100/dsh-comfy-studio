// The browser tab title the shell wants (decided by the user, 2026-11-30). chrome.ts holds it
// against dsh's own title.

import type { ShellState } from "./contract.ts";
import { strings } from "./strings.ts";

/**
 * The tab title for the shell state: the product name on the home page and on dsh's own pages,
 * `<project> — ComfyStudio` while a project is open in the center.
 * @param state - the open project and the project list (null before the first read).
 * @param dshPage - whether one of dsh's main panels (Plugins, Automation tasks, …) has the center.
 * @returns the title.
 */
export function tabTitle(
  state: Pick<ShellState, "projects" | "projectId">,
  dshPage: boolean,
): string {
  if (dshPage || state.projectId === null) return strings.brandName;
  const title = state.projects?.find((project) => project.id === state.projectId)?.title.trim();
  return title === undefined || title === "" ? strings.brandName : strings.projectTabTitle(title);
}
