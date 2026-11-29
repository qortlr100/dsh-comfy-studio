// The notice both details show when the document was changed elsewhere while the user has an
// unsaved draft: take the new version (the draft goes) or save the draft over it.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { Draft } from "./contract.ts";
import styles from "./DraftNotice.module.css";
import { strings } from "./strings.ts";

/** A change of one document's draft: from the draft now (null: none) to the draft after. */
export type DraftUpdate = (draft: Draft | null) => Draft | null;

export interface DraftNoticeProps {
  /** Drop the draft and show the document as it is now. */
  onLoad: () => void;
  /** Save the draft over the document as it is now. */
  onOverwrite: () => void;
  /** Whether the draft can be saved. */
  canOverwrite: boolean;
}

/**
 * Draw the notice.
 * @param props - the two answers.
 * @returns the notice.
 */
export function DraftNotice({ onLoad, onOverwrite, canOverwrite }: DraftNoticeProps) {
  return (
    <div className={styles.notice} role="status" data-cs-doc-notice="">
      <span>{strings.notice.text}</span>
      <div className={styles.buttons}>
        <Button variant="outline" size="sm" data-cs-doc-notice-load="" onClick={onLoad}>
          {strings.notice.load}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!canOverwrite}
          data-cs-doc-notice-overwrite=""
          onClick={onOverwrite}
        >
          {strings.notice.overwrite}
        </Button>
      </div>
    </div>
  );
}
