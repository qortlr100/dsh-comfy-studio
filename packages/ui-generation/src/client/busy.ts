// A button's in-flight lock: a call that is out disables its buttons and a second click does not
// start another. The actions drop the duplicate too (actions.ts); this is what the user sees.

import { useState } from "react";

/**
 * @returns whether a task is out, and a function that starts one unless one is out already.
 */
export function useBusy(): [boolean, (task: () => Promise<unknown>) => void] {
  const [busy, setBusy] = useState(false);
  const start = (task: () => Promise<unknown>): void => {
    if (busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      try {
        await task();
      } finally {
        setBusy(false);
      }
    };
    void run();
  };
  return [busy, start];
}
