// The gallery view: the project's asset library.

import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type {} from "@cs/ui-shell/center-view";
import type { GalleryInjected } from "./contract.ts";

export type GalleryProps = PropsRuntime<"cs.center.view"> & InjectFace<GalleryInjected>;

/**
 * Draw the gallery of the open project.
 * @param props - the project view props with the gallery's actions and hooks.
 * @returns the view.
 */
export function Gallery({ projectId }: GalleryProps) {
  return <div data-cs-gallery={projectId} />;
}
