// A dialog that asks before something that is hard to undo. Spec: docs/DESIGN.md "ConfirmDialog".

import { Button, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ReactNode } from "react";
import styles from "./ConfirmDialog.module.css";
import { cx } from "./cx.ts";
import { strings } from "./strings.ts";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** One or two sentences under the title. */
  description?: ReactNode;
  confirmLabel: string;
  /** Default `strings.confirm.cancel`. */
  cancelLabel?: string;
  /** Draws the confirm button in the error colour and the title with a warning mark. The cancel button takes the first focus. */
  danger?: boolean;
  /** While true the confirm button is disabled and shows a small spinner. */
  busy?: boolean;
  onConfirm: () => void;
  /** Called by the cancel button, Escape and a click on the mask. */
  onCancel: () => void;
  /** Content under the description, such as a list of what will be removed. */
  children?: ReactNode;
}

/**
 * Draw a confirmation dialog.
 * @param props - the question, the two answers and whether the work is under way.
 * @returns the dialog.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = strings.confirm.cancel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  const footer = (
    <div className={styles.footer}>
      <Button
        variant="outline"
        size="sm"
        data-cs-confirm-cancel=""
        {...(danger ? { "data-modal-autofocus": "" } : {})}
        onClick={onCancel}
      >
        {cancelLabel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        className={cx(danger && styles.danger)}
        data-cs-confirm-accept=""
        {...(danger ? {} : { "data-modal-autofocus": "" })}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={onConfirm}
      >
        {busy && <span className={styles.spinner} aria-hidden="true" />}
        {confirmLabel}
      </Button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      closeLabel={strings.confirm.close}
      {...(danger ? { tone: "warning" as const } : {})}
      footer={footer}
    >
      <div className={styles.body}>
        {description !== undefined && <p className={styles.description}>{description}</p>}
        {children}
      </div>
    </Modal>
  );
}
