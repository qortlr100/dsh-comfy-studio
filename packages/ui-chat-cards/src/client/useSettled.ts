// A card is drawn the moment a tool result arrives, a little before the shell's feed has read
// the project state that holds the record or the proposal. For that moment the card would say
// "not in the current state", which is not true yet. This hook tells a lasting condition from
// that moment.

import { useEffect, useState } from "react";

/** How long a card waits for the feed before it says the state does not hold its record. */
export const SETTLE_MS = 1500;

/**
 * @param waiting - the condition, such as "the state does not hold this proposal".
 * @param delayMs - how long the condition must last.
 * @returns true once `waiting` has been true for `delayMs` without a break.
 */
export function useSettled(waiting: boolean, delayMs: number = SETTLE_MS): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setElapsed(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
      setElapsed(false);
    };
  }, [waiting, delayMs]);
  return waiting && elapsed;
}
