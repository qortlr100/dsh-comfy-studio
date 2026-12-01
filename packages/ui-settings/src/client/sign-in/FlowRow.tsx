// One flow's row: its label and state, a sign-in button per method, a sign-out button that asks
// first (inline, under the row's head), and the attempt panel. The sign-out question and its
// failure live in this component; the locks of the requests live in the actions.
// Test handles: `data-cs-sign-in-flow="<key>"` with `data-cs-sign-in-state`,
// `data-cs-sign-in-begin="<method id>"`, `data-cs-sign-in-out`, `data-cs-sign-in-out-confirm`,
// `data-cs-sign-in-out-cancel`, `data-cs-sign-in-out-failure`.

import { Button, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import { useState } from "react";
import { AttemptPanel } from "./AttemptPanel.tsx";
import type { SignInControl } from "./contract.ts";
import styles from "./FlowRow.module.css";
import type { FlowRowView } from "./model.ts";
import { signInStrings as copy } from "../strings.ts";

export interface FlowRowProps {
  row: FlowRowView;
  /** A begin or a sign-out of this flow is out. */
  busy: boolean;
  /** An answer to this flow's attempt is out. */
  answering: boolean;
  /** A cancel of this flow's attempt is out. */
  cancelling: boolean;
  control: Pick<SignInControl, "begin" | "answer" | "cancel" | "signOut">;
}

/**
 * Draw one flow.
 * @param props - the row, which of its requests are out, and the controls.
 * @returns the row.
 */
export function FlowRow({ row, busy, answering, cancelling, control }: FlowRowProps) {
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const confirmSignOut = async (): Promise<void> => {
    const outcome = await control.signOut(row.key);
    if (outcome.status === "busy") return;
    if (outcome.status === "ok") {
      setAsking(false);
      setFailure(null);
    } else {
      setFailure(outcome.failure.message);
    }
  };

  const closeQuestion = (): void => {
    setAsking(false);
    setFailure(null);
  };

  return (
    <li className={styles.row} data-cs-sign-in-flow={row.key} data-cs-sign-in-state={row.state}>
      <div className={styles.head}>
        <span className={styles.name}>{row.label}</span>
        <Tag
          tone={
            row.state === "signed-in" ? "success" : row.state === "running" ? "info" : "neutral"
          }
        >
          {copy.states[row.state]}
        </Tag>
      </div>
      {row.canBegin && (
        <div className={styles.actions}>
          {row.methods.map((method) => (
            <Button
              key={method.id}
              variant={row.state === "signed-in" ? "outline" : "primary"}
              size="sm"
              disabled={busy}
              data-cs-sign-in-begin={method.id}
              onClick={() => {
                void control.begin(row.key, method.id);
              }}
            >
              {row.namesMethods ? copy.beginWith(method.label) : copy.begin}
            </Button>
          ))}
          {row.canSignOut && !asking && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              data-cs-sign-in-out=""
              onClick={() => {
                setFailure(null);
                setAsking(true);
              }}
            >
              {copy.signOut}
            </Button>
          )}
        </div>
      )}
      {row.canSignOut && asking && (
        <div className={styles.question} role="alertdialog" aria-label={copy.signOut}>
          <p className={styles.questionText}>{copy.signOutConfirm.question}</p>
          {failure !== null && (
            <p className={styles.failure} role="alert" data-cs-sign-in-out-failure="">
              {failure}
            </p>
          )}
          <div className={styles.actions}>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              data-cs-sign-in-out-cancel=""
              onClick={closeQuestion}
            >
              {copy.signOutConfirm.cancel}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              data-cs-sign-in-out-confirm=""
              onClick={() => {
                void confirmSignOut();
              }}
            >
              {copy.signOutConfirm.confirm}
            </Button>
          </div>
        </div>
      )}
      {row.attempt !== null && (
        <AttemptPanel
          view={row.attempt}
          answering={answering}
          cancelling={cancelling}
          control={control}
        />
      )}
    </li>
  );
}
