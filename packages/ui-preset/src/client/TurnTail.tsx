// The entry in `conversation.chat.turnTail`: after a closed turn, whose tool calls dsh folds
// away, the preset proposals the turn's agent made, again (with their buttons while pending, or
// "자동 적용됨"). Nothing for an open turn, where the tool views show the same cards. A tail that
// appears asks the store to read again: a turn that ended may have made or decided proposals.
// Test handle: `data-cs-preset-tail="<turn>"`.

import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { useEffect, useMemo } from "react";
import type { PresetInjected } from "./contract.ts";
import { proposalView, proposalsOfTurn } from "./model.ts";
import { ProposalCard } from "./ProposalCard.tsx";
import styles from "./TurnTail.module.css";

export type TurnTailProps = PropsRuntime<"conversation.chat.turnTail"> & InjectFace<PresetInjected>;

/**
 * Draw the preset proposals of a closed turn.
 * @param props - the turn as the slot passes it, and the view's face.
 * @returns the cards, or null when the turn is open or made none.
 */
export function TurnTail({ turn, sessionId, actions, usePresets }: TurnTailProps) {
  const snapshot = usePresets((value) => value);
  const closed = turn.status === "closed";
  const number = turn.turn;
  useEffect(() => {
    if (closed) void actions.refresh();
  }, [closed, actions]);
  const cards = useMemo(
    () =>
      closed && snapshot.proposals !== null
        ? proposalsOfTurn(snapshot.proposals, sessionId, number).map((proposal) =>
            proposalView(proposal, snapshot.presets ?? []),
          )
        : [],
    [closed, snapshot, sessionId, number],
  );
  if (cards.length === 0) return null;
  return (
    <div className={styles.root} data-cs-preset-tail={String(number)}>
      {cards.map((card) => (
        <ProposalCard key={card.id} proposal={card} decidable actions={actions} />
      ))}
    </div>
  );
}
