// The notice the detail shows when the workflow was changed elsewhere while the user has an
// unsaved draft: take the new version (the draft goes) or keep the draft (the next save
// overwrites what changed).

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import styles from "./DraftNotice.module.css";
import { strings } from "./strings.ts";

export interface DraftNoticeProps {
  /** Drop the draft and show the workflow as it is now. */
  onLoad: () => void;
  /** Keep the draft; it now begins from the workflow as it is. */
  onKeep: () => void;
}

/**
 * Draw the notice.
 * @param props - the two answers.
 * @returns the notice.
 */
export function DraftNotice({ onLoad, onKeep }: DraftNoticeProps) {
  return (
    <div className={styles.notice} role="status" data-cs-wf-notice="">
      <span>{strings.notice.text}</span>
      <div className={styles.buttons}>
        <Button variant="outline" size="sm" data-cs-wf-notice-load="" onClick={onLoad}>
          {strings.notice.load}
        </Button>
        <Button variant="outline" size="sm" data-cs-wf-notice-keep="" onClick={onKeep}>
          {strings.notice.keep}
        </Button>
      </div>
    </div>
  );
}
