// The dialog that makes a character: a name (required, unique in the project) and a summary.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field } from "@cs/ui-kit";
import { CHAR_LIMITS } from "@cs/character/types";
import { useState } from "react";
import styles from "./Dialogs.module.css";
import { lengthOf, nameKey } from "./model.ts";
import { strings } from "./strings.ts";

export interface CreateDialogProps {
  /** The names the project's characters have now. */
  takenNames: readonly string[];
  /** Called with the trimmed name and summary; resolves with whether it worked. */
  onSubmit: (name: string, summary: string) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Draw the dialog. Mount it while it is open: it starts afresh each time.
 * @param props - the taken names and the callbacks.
 * @returns the dialog.
 */
export function CreateDialog({ takenNames, onSubmit, onClose }: CreateDialogProps) {
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const trimmed = name.normalize("NFC").trim();
  const trimmedSummary = summary.normalize("NFC").trim();
  const nameError =
    trimmed === ""
      ? strings.profile.errorNameEmpty
      : lengthOf(trimmed) > CHAR_LIMITS.nameChars
        ? strings.profile.errorTooLong(CHAR_LIMITS.nameChars)
        : takenNames.some((other) => nameKey(other) === nameKey(trimmed))
          ? strings.profile.errorNameTaken
          : null;
  const summaryError =
    lengthOf(trimmedSummary) > CHAR_LIMITS.summaryChars
      ? strings.profile.errorTooLong(CHAR_LIMITS.summaryChars)
      : null;
  const invalid = nameError !== null || summaryError !== null;

  const submit = (): void => {
    setTouched(true);
    if (invalid || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(trimmed, trimmedSummary);
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };
  const onEnter = (event: {
    key: string;
    nativeEvent: { isComposing: boolean };
    preventDefault(): void;
  }): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.createDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || invalid}
        data-cs-char-create-submit=""
        onClick={submit}
      >
        {strings.createDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.createDialog.title}
      closeLabel={strings.createDialog.close}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-char-create-dialog="">
        <Field
          label={strings.createDialog.name}
          htmlFor="cs-char-create-name"
          error={touched ? nameError : null}
          required
        >
          <Input
            id="cs-char-create-name"
            type="text"
            autoComplete="off"
            value={name}
            data-modal-autofocus=""
            data-cs-char-create-name=""
            onChange={(event) => {
              setName(event.target.value);
              setTouched(true);
            }}
            onKeyDown={onEnter}
          />
        </Field>
        <Field
          label={strings.createDialog.summary}
          htmlFor="cs-char-create-summary"
          error={summaryError}
        >
          <Input
            id="cs-char-create-summary"
            type="text"
            autoComplete="off"
            value={summary}
            data-cs-char-create-summary=""
            onChange={(event) => {
              setSummary(event.target.value);
            }}
            onKeyDown={onEnter}
          />
        </Field>
      </fieldset>
    </Modal>
  );
}
