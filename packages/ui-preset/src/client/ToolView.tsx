// The view registered in `tool.call.toolview` for the two preset tools (`cs_preset_create`,
// `cs_preset_update`). While the call is under way: a compact row with the agent's note. With
// the result: the card of the proposal the call stored (pending with 승인 / 거절, or "자동 적용됨"
// for an edit applied under auto-improve), read from the preset store.
//
// The result names its proposal in its presentation meta (`{ proposal, status, preset }`, kept
// in the session log with the result, so a reload has it too). The card is that proposal and no
// other: a result without that meta (a refused call, or another shape) gets a plain row of its
// text, and so does one whose proposal the store no longer has after a read.
// Test handles: `data-cs-preset-tool="<tool>"`, `data-cs-call="<call id>"`,
// `data-cs-preset-row="calling|finding|plain"`, `data-cs-preset-meta="<proposal id>"` and the card's.

import { DisclosureRow, IconSparkleRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace } from "@deepseek-ai/dsh-client-ui-slots";
import type { ToolCallViewProps } from "@deepseek-ai/dsh-client-ui-tool/client";
import { Spinner } from "@cs/ui-kit";
import { useEffect, useMemo, useState } from "react";
import type { PresetInjected } from "./contract.ts";
import { readPresetMeta } from "./guards.ts";
import { proposalView, toolRowOf } from "./model.ts";
import { ProposalCard } from "./ProposalCard.tsx";
import { strings } from "./strings.ts";
import styles from "./ToolView.module.css";

export type ToolViewProps = ToolCallViewProps & InjectFace<PresetInjected>;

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

/** A settled call without a card: a title, the first line of the text, the rest folded. */
function PlainRow({
  title,
  text,
  failed,
  useDisclosure,
}: {
  title: string;
  text: string;
  failed: boolean;
  useDisclosure: ToolCallViewProps["useDisclosure"];
}) {
  const { expanded, toggle } = useDisclosure();
  const firstLine = text.split("\n", 1)[0] ?? "";
  const expandable = text !== "";
  return (
    <div className={styles.plain} data-cs-preset-row="plain" data-cs-preset-failed={String(failed)}>
      <DisclosureRow
        icon={<IconSparkleRegular size={14} />}
        title={title}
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

/** A compact row with a spinner: the call runs, or its proposal is being read. */
function WaitingRow({ kind, label, note }: { kind: string; label: string; note: string }) {
  return (
    <div className={styles.calling} data-cs-preset-row={kind}>
      <Spinner size={14} label={label} />
      <span className={styles.callingLabel}>{strings.cards.callingLabel}</span>
      {note !== "" && <span className={styles.callingNote}>{note}</span>}
    </div>
  );
}

/**
 * Draw one call of a preset tool.
 * @param props - the call as the slot passes it, and the view's face.
 * @returns the row or the card.
 */
export function ToolView(props: ToolViewProps) {
  const { toolName, callId, sessionId, actions, usePresets, useDisclosure } = props;
  const snapshot = usePresets((value) => value);
  const result = props.phase === "result" ? props.block : null;
  const meta = useMemo(
    () => (result === null || result.isError ? null : readPresetMeta(result.meta)),
    [result],
  );
  const known =
    meta !== null && snapshot.proposals?.some((entry) => entry.id === meta.proposal) === true;
  const missing = meta !== null && !known;
  // Whether a read asked for because the store did not have the named proposal has landed.
  // Only a missing proposal asks; later reads come by the store's own rules.
  const [read, setRead] = useState(false);
  useEffect(() => {
    if (!missing) return undefined;
    let current = true;
    const ask = async (): Promise<void> => {
      await actions.refresh();
      if (current) setRead(true);
    };
    void ask();
    return () => {
      current = false;
    };
  }, [missing, actions]);

  const note = props.block.args.text("note")?.trim() ?? "";
  const row = useMemo(
    () => (result === null ? null : toolRowOf(meta, snapshot.proposals, read)),
    [result, meta, snapshot.proposals, read],
  );

  let body;
  if (result === null || row === null) {
    body = <WaitingRow kind="calling" label={strings.cards.calling} note={note} />;
  } else if (row.kind === "card") {
    const proposal = proposalView(row.proposal, snapshot.presets ?? []);
    body = (
      <ProposalCard
        proposal={proposal}
        decidable={proposal.session === sessionId}
        actions={actions}
      />
    );
  } else if (row.kind === "finding") {
    body = <WaitingRow kind="finding" label={strings.cards.finding} note={note} />;
  } else {
    const text = textOf(result.content);
    let title: string = strings.cards.notFound;
    if (result.isError) title = strings.cards.refused;
    else if (row.meta !== null) title = strings.cards.gone[row.meta.status];
    body = (
      <PlainRow
        title={title}
        text={text === "" ? (result.error?.reason ?? result.error?.code ?? "") : text}
        failed={result.isError}
        useDisclosure={useDisclosure}
      />
    );
  }
  return (
    <div
      className={styles.root}
      data-cs-preset-tool={toolName}
      data-cs-call={callId}
      data-cs-preset-meta={meta?.proposal}
    >
      {body}
    </div>
  );
}
