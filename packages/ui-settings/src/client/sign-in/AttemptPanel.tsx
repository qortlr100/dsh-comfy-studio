// The attempt of one flow. A running one shows what the flow said (the latest sentence, a page to
// open, a code to enter there), the question it waits on, and a cancel button. An ended one the host
// still holds shows one result line, with the failure's sentence when it failed. The texts the flow
// gave are shown as they are, and the page link opens in a new tab.
// Test handles: `data-cs-sign-in-attempt="<status>"`, `data-cs-sign-in-notice`,
// `data-cs-sign-in-link`, `data-cs-sign-in-code` (its text is exactly the code),
// `data-cs-sign-in-cancel`, `data-cs-sign-in-error`, `data-cs-sign-in-result`.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { useEffect, useState } from "react";
import { copyText } from "./clipboard.ts";
import type { SignInControl } from "./contract.ts";
import type { AttemptView } from "./model.ts";
import { PromptBox } from "./PromptBox.tsx";
import styles from "./AttemptPanel.module.css";
import { signInStrings as copy } from "../strings.ts";

export interface AttemptPanelProps {
  view: AttemptView;
  /** An answer to this attempt is out. */
  answering: boolean;
  /** A cancel of this attempt is out. */
  cancelling: boolean;
  control: Pick<SignInControl, "answer" | "cancel">;
}

/** How long "copied" stays on the copy button. */
const COPIED_MS = 2000;

/**
 * The code to enter on the flow's page, large, with a copy button.
 * @param props - the code.
 * @returns the box.
 */
function CodeBox({ code }: { code: string }) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return undefined;
    const timer = setTimeout(() => {
      setCopied("idle");
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copyCode = async (): Promise<void> => {
    setCopied((await copyText(code)) ? "done" : "failed");
  };

  return (
    <div className={styles.codeRow}>
      <span className={styles.code} data-cs-sign-in-code="">
        {code}
      </span>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          void copyCode();
        }}
      >
        {copied === "done" ? copy.copied : copied === "failed" ? copy.copyFailed : copy.copy}
      </Button>
    </div>
  );
}

/**
 * Draw one attempt.
 * @param props - the attempt, which of its requests are out, and the controls.
 * @returns the panel.
 */
export function AttemptPanel({ view, answering, cancelling, control }: AttemptPanelProps) {
  if (view.status !== "running") {
    return (
      <div className={styles.root} data-cs-sign-in-attempt={view.status} role="status">
        <p
          className={view.status === "failed" ? styles.resultFailed : styles.result}
          data-cs-sign-in-result={view.status}
        >
          {copy.results[view.status]}
        </p>
        {view.status === "failed" && view.error !== null && (
          <p className={styles.error} data-cs-sign-in-error="">
            {view.error}
          </p>
        )}
        {view.status === "authorized" && <p className={styles.note}>{copy.afterSignIn}</p>}
      </div>
    );
  }

  return (
    <div className={styles.root} data-cs-sign-in-attempt="running">
      {view.message !== null && (
        <p className={styles.notice} data-cs-sign-in-notice="">
          {view.message}
        </p>
      )}
      {view.url !== null && (
        <a
          className={styles.link}
          href={view.url}
          target="_blank"
          rel="noopener noreferrer"
          data-cs-sign-in-link=""
        >
          {copy.openPage}
        </a>
      )}
      {view.code !== null && <CodeBox code={view.code} />}
      {view.prompt !== null && (
        <PromptBox
          prompt={view.prompt}
          busy={answering}
          onAnswer={(promptId, value) => control.answer(view.id, promptId, value)}
        />
      )}
      <div className={styles.actions}>
        <Button
          variant="outline"
          size="sm"
          disabled={cancelling}
          data-cs-sign-in-cancel=""
          onClick={() => {
            void control.cancel(view.id);
          }}
        >
          {copy.cancel}
        </Button>
      </div>
    </div>
  );
}
