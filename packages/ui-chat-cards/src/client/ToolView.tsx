// The view registered in `tool.call.toolview` for every agent tool of our operations. While the
// call is under way: a compact row with a spinner, the operation's label and the agent's reason.
// With the result: a result card or a proposal card, read from the result's meta and the project
// state. A result without our meta (a call refused before it ran) gets a plain row of the label
// and the result text: a keyed entry cannot hand its key back to dsh's default row (the
// renderer draws the owner's fallback only for an unoccupied key, and the default row is not
// exported). Test handles: `data-cs-tool="<tool>"`, `data-cs-call="<call id>"`,
// `data-cs-card="calling"` and `data-cs-card="plain"`.

import { DisclosureRow, IconSparkleRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace } from "@deepseek-ai/dsh-client-ui-slots";
import type { ToolCallViewProps } from "@deepseek-ai/dsh-client-ui-tool/client";
import { REVIEW_OPERATIONS } from "@cs/review/types";
import { Spinner } from "@cs/ui-kit";
import { useMemo } from "react";
import type { ChatCardsInjected } from "./contract.ts";
import { cardOf, operationOfTool, readToolMeta } from "./model.ts";
import { ProposalCardView } from "./ProposalCardView.tsx";
import { ResultCardView } from "./ResultCardView.tsx";
import { reviewCardOf } from "./review.ts";
import { ReviewCardView } from "./ReviewCardView.tsx";
import { strings } from "./strings.ts";
import styles from "./ToolView.module.css";

export type ToolViewProps = ToolCallViewProps & InjectFace<ChatCardsInjected>;

/**
 * @param content - a tool result's content blocks.
 * @returns the text of its text blocks, joined by blank lines.
 */
function textOf(content: readonly unknown[]): string {
  const texts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const type: unknown = Reflect.get(block, "type");
    const text: unknown = Reflect.get(block, "text");
    if (type === "text" && typeof text === "string") texts.push(text);
  }
  return texts.join("\n\n").trim();
}

/** The row of a call under way. */
function CallingRow({ label, reason }: { label: string; reason: string }) {
  return (
    <div className={styles.calling} data-cs-card="calling">
      <Spinner size={14} label={strings.cards.calling} />
      <span className={styles.callingLabel}>{label}</span>
      {reason !== "" && <span className={styles.callingReason}>{reason}</span>}
    </div>
  );
}

/** A settled call without our meta: the label, the first line of the result, the rest folded. */
function PlainRow({
  label,
  text,
  failed,
  useDisclosure,
}: {
  label: string;
  text: string;
  failed: boolean;
  useDisclosure: ToolCallViewProps["useDisclosure"];
}) {
  const { expanded, toggle } = useDisclosure();
  const firstLine = text.split("\n", 1)[0] ?? "";
  const expandable = text !== "";
  return (
    <div className={styles.plain} data-cs-card="plain" data-cs-card-failed={String(failed)}>
      <DisclosureRow
        icon={<IconSparkleRegular size={14} />}
        title={failed ? `${label} · ${strings.cards.callFailed}` : label}
        open={expanded && expandable}
        expandable={expandable}
        onToggle={toggle}
        expandOnRowClick
        collapsedContent={
          firstLine === "" ? undefined : <span className={styles.plainSummary}>{firstLine}</span>
        }
      >
        <pre className={styles.plainBody}>{text}</pre>
      </DisclosureRow>
    </div>
  );
}

/**
 * Draw one call of our tools.
 * @param props - the call as the slot passes it, and the chat cards' face.
 * @returns the row or the card.
 */
export function ToolView(props: ToolViewProps) {
  const { toolName, callId, sessionId, actions, useProject, useOperations, useDisclosure } = props;
  const feed = useProject((value) => value);
  const operations = useOperations((value) => value);
  const result = props.phase === "result" ? props.block : null;
  const meta = useMemo(() => (result === null ? null : readToolMeta(result.meta)), [result]);
  const card = useMemo(
    () => (meta === null ? null : cardOf(meta, feed, sessionId, operations)),
    [meta, feed, sessionId, operations],
  );
  // A review's record is outside the history, so the state's records do not hold it: its card reads the call's
  // arguments and the live `review` slice.
  const review = useMemo(
    () =>
      result === null || meta === null || meta.operation !== REVIEW_OPERATIONS.submit
        ? null
        : reviewCardOf(
            meta,
            { summary: result.args.text("summary"), items: result.args.value("items") },
            feed.state,
            operations,
          ),
    [result, meta, feed, operations],
  );
  const operation = operationOfTool(toolName, operations);
  const label = operation?.label ?? operation?.name ?? toolName;

  let body;
  if (result === null) {
    body = <CallingRow label={label} reason={props.block.args.text("reason")?.trim() ?? ""} />;
  } else if (card === null) {
    const text = textOf(result.content);
    body = (
      <PlainRow
        label={label}
        text={text === "" ? (result.error?.reason ?? result.error?.code ?? "") : text}
        failed={result.isError}
        useDisclosure={useDisclosure}
      />
    );
  } else if (review !== null && card.kind === "result") {
    body = <ReviewCardView card={review} actions={actions} />;
  } else if (card.kind === "result") {
    body = <ResultCardView card={card} actions={actions} />;
  } else {
    body = <ProposalCardView card={card} actions={actions} />;
  }
  return (
    <div className={styles.root} data-cs-tool={toolName} data-cs-call={callId}>
      {body}
    </div>
  );
}
