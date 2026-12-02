// The frame both details share: a line with the last change and the delete button (behind a
// confirm dialog), and the body the detail draws.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { CiteButton, ConfirmDialog, formatDateTime } from "@cs/ui-kit";
import { useState } from "react";
import type { ReactNode } from "react";
import type { DocActions, DocEntry } from "./contract.ts";
import styles from "./DetailFrame.module.css";
import { strings } from "./strings.ts";

export interface DetailFrameProps {
  doc: DocEntry;
  actions: Pick<DocActions, "remove" | "cite">;
  /** Called after the document was deleted. */
  onDeleted: () => void;
  children: ReactNode;
}

/**
 * Draw the frame of a document's detail.
 * @param props - the document, the delete action and the body.
 * @returns the frame.
 */
export function DetailFrame({ doc, actions, onDeleted, children }: DetailFrameProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const confirmDelete = (): void => {
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await actions.remove(doc);
      setBusy(false);
      setConfirming(false);
      if (done) onDeleted();
    };
    void run();
  };

  return (
    <div className={styles.root} data-cs-doc-detail={doc.id} data-cs-doc-detail-kind={doc.kind}>
      <div className={styles.top}>
        <span className={styles.updated}>
          {strings.detail.updated(formatDateTime(doc.updatedAt))}
        </span>
        <div className={styles.topActions}>
          <CiteButton
            data-cs-doc-cite=""
            onCite={() => {
              actions.cite(doc.id, doc.name);
            }}
          />
          <Button
            variant="outline"
            size="sm"
            data-cs-doc-delete=""
            onClick={() => {
              setConfirming(true);
            }}
          >
            {strings.detail.delete}
          </Button>
        </div>
      </div>
      <div className={styles.body}>{children}</div>
      <ConfirmDialog
        open={confirming}
        danger
        busy={busy}
        title={strings.detail.deleteTitle(doc.name)}
        description={strings.detail.deleteDescription}
        confirmLabel={strings.detail.deleteConfirm}
        onConfirm={confirmDelete}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </div>
  );
}
