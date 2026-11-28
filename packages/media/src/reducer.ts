/**
 * The reducer of the media component. The component keeps no state: its operations are reads and write no record, so
 * the slice is empty and the project summary gets nothing from it.
 *
 * @module @cs/media/reducer
 */
import type { Reducer } from "@cs/project/types";

/** The media component's state slice: none. */
export type MediaSlice = Record<string, never>;

/** The reducer of the `media` slice. */
export const mediaReducer: Reducer<"media"> = {
  initial(): MediaSlice {
    return {};
  },
  reduce(slice) {
    return slice;
  },
  agentSummary() {
    return {};
  },
};
