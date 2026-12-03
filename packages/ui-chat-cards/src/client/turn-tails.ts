// Which closed turn of each chat session is the last one drawn. The `conversation.chat.turnTail`
// slot gives a tail its own turn only, with no sign of whether a later turn follows, so the tails
// of a chat say which turns they draw and the highest one draws what the chat shows of the
// sessions it delegated to (model.ts `delegatedProposalsOf`, review.ts `delegatedReviewsOf`).
// Counted, so that two panes that draw the same chat keep a turn while either of them does.

import type { Observable } from "@cs/ui-shell/service";

/** The drawn closed turns of every chat session, and the highest of each. */
export interface TurnTails extends Observable<ReadonlyMap<string, number>> {
  /**
   * Say that a tail of a closed turn is drawn.
   * @param session - the chat session.
   * @param turn - the dsh turn number.
   * @returns the call that says it is drawn no more.
   */
  add(this: void, session: string, turn: number): () => void;
}

/** @returns an empty set of drawn turns; the snapshot maps each session to its highest drawn turn. */
export function createTurnTails(): TurnTails {
  /** Session → turn → how many tails draw it. */
  const drawn = new Map<string, Map<number, number>>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlyMap<string, number> = new Map();

  const publish = (): void => {
    const next = new Map<string, number>();
    for (const [session, turns] of drawn) {
      if (turns.size > 0) next.set(session, Math.max(...turns.keys()));
    }
    const same =
      next.size === snapshot.size &&
      [...next].every(([session, turn]) => snapshot.get(session) === turn);
    if (same) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    add: (session, turn) => {
      const turns = drawn.get(session) ?? new Map<number, number>();
      drawn.set(session, turns);
      turns.set(turn, (turns.get(turn) ?? 0) + 1);
      publish();
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        const count = (turns.get(turn) ?? 1) - 1;
        if (count > 0) turns.set(turn, count);
        else turns.delete(turn);
        if (turns.size === 0 && drawn.get(session) === turns) drawn.delete(session);
        publish();
      };
    },
  };
}
