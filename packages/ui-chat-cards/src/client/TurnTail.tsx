// The entry in `conversation.chat.turnTail`: after a closed turn, whose tool calls dsh folds
// away, the turn's proposals again (with their buttons while pending) and a strip of the assets
// the turn's calls made. Nothing for an open turn, where the tool views show the same cards.
// Test handles: `data-cs-turn-tail="<turn>"`, `data-cs-turn-outputs`.

import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { useMemo } from "react";
import { AssetStrip } from "./AssetStrip.tsx";
import type { ChatCardsInjected } from "./contract.ts";
import { tailOf } from "./model.ts";
import { ProposalCardView } from "./ProposalCardView.tsx";
import { strings } from "./strings.ts";
import styles from "./TurnTail.module.css";

export type TurnTailProps = PropsRuntime<"conversation.chat.turnTail"> &
  InjectFace<ChatCardsInjected>;

/**
 * Draw what follows a closed turn.
 * @param props - the turn as the slot passes it, and the chat cards' face.
 * @returns the proposals and the outputs, or null when the turn is open or has neither.
 */
export function TurnTail({ turn, sessionId, actions, useProject, useOperations }: TurnTailProps) {
  const feed = useProject((value) => value);
  const operations = useOperations((value) => value);
  const closed = turn.status === "closed";
  const number = turn.turn;
  const tail = useMemo(
    () => (closed ? tailOf(feed, sessionId, number, operations) : null),
    [closed, feed, sessionId, number, operations],
  );
  if (tail === null || (tail.proposals.length === 0 && tail.outputs.length === 0)) return null;
  return (
    <div className={styles.root} data-cs-turn-tail={String(number)}>
      {tail.proposals.map((card) => (
        <ProposalCardView key={card.id} card={card} actions={actions} />
      ))}
      {tail.outputs.length > 0 && (
        <AssetStrip
          assets={tail.outputs}
          label={strings.cards.turnOutputs}
          onOpenAsset={actions.openAsset}
          data-cs-turn-outputs=""
        />
      )}
    </div>
  );
}
