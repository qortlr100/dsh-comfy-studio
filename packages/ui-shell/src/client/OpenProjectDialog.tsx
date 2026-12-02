// Modal dialog for opening an existing ComfyStudio project folder already on disk.

import { useState } from "react";
import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field } from "@cs/ui-kit";
import type { OpenExistingOutcome } from "./contract.ts";
import styles from "./Center.module.css";
import { strings } from "./strings.ts";

export interface OpenProjectDialogProps {
  onOpen: (folder: string) => Promise<OpenExistingOutcome>;
  onClose: () => void;
}

/**
 * Ask for the path of an existing `.comfy-studio/` folder and open it, showing inline refusal
 * reasons if the path is missing or does not hold a project.
 */
export function OpenProjectDialog({ onOpen, onClose }: OpenProjectDialogProps) {
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    if (busy) return;
    if (folder.trim().length === 0) {
      setError(strings.openExistingEmptyError);
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const result = await onOpen(folder);
        if (result.ok) {
          onClose();
        } else {
          setError(result.error);
        }
      } finally {
        setBusy(false);
      }
    })();
  };

  const footer = (
    <div className={styles.dialogFooter}>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        data-cs-open-project-cancel=""
        onClick={onClose}
      >
        {strings.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy}
        data-cs-open-project-confirm=""
        onClick={submit}
      >
        {strings.openExistingConfirm}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={strings.openExistingTitle}
      closeLabel={strings.close}
      footer={footer}
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogDescription}>{strings.openExistingDescription}</p>
        <Field label={strings.openExistingPathLabel}>
          <Input
            className={styles.dialogInput}
            type="text"
            placeholder={strings.openExistingPathPlaceholder}
            value={folder}
            disabled={busy}
            data-modal-autofocus=""
            data-cs-open-project-input=""
            onChange={(event) => {
              setFolder(event.currentTarget.value);
              if (error !== null) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submit();
              }
            }}
          />
        </Field>
        {error !== null && (
          <p className={styles.dialogError} role="alert" data-cs-open-project-error="">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
