// The view's root component.

import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type {} from "@cs/ui-shell/center-view";
import { VIEW_ID } from "./ids.ts";

export type GenerationViewProps = PropsRuntime<"cs.center.view">;

/**
 * Draw the view of the open project.
 * @param props - the project view props.
 * @returns the view.
 */
export function GenerationView({ projectId }: GenerationViewProps) {
  return <div data-cs-view={VIEW_ID} data-cs-view-project={projectId} />;
}
