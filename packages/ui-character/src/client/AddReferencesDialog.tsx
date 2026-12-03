// The dialog that finishes adding reference images: which role they go under (an existing one,
// or a new name) and an optional one-line note for all of them.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Select } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useState } from "react";
import type { RefRole } from "./contract.ts";
import styles from "./Dialogs.module.css";
import { ROLE_NEW } from "./ids.ts";
import type { KindLimits } from "./kinds.ts";
import { lengthOf } from "./model.ts";
import { strings } from "./strings.ts";

export interface AddReferencesDialogProps {
  /** The images picked; the dialog only counts them. */
  assets: readonly string[];
  roles: readonly RefRole[];
  /** The limits of the item's kind. */
  limits: KindLimits;
  /** Called with the role (a key, or a new name) and the note; resolves with whether it worked. */
  onSubmit: (role: string, note: string) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Draw the dialog. Mount it while it is open: it starts afresh each time.
 * @param props - the picked images, the roles, their limits and the callbacks.
 * @returns the dialog.
 */
export function AddReferencesDialog({
  assets,
  roles,
  limits,
  onSubmit,
  onClose,
}: AddReferencesDialogProps) {
  const first = roles[0];
  const [choice, setChoice] = useState<string>(first === undefined ? ROLE_NEW : first.key);
  const [newName, setNewName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const options: SelectOption[] = [
    ...roles.map((role) => ({ value: role.key, label: role.label })),
    { value: ROLE_NEW, label: strings.addDialog.roleNew },
  ];
  const role = choice === ROLE_NEW ? newName.trim() : choice;
  const trimmedNote = note.trim();
  const errors = {
    role:
      choice !== ROLE_NEW
        ? null
        : role === ""
          ? strings.addDialog.errorRole
          : lengthOf(role) > limits.roleLabelChars
            ? strings.addDialog.errorRoleLong(limits.roleLabelChars)
            : null,
    note:
      lengthOf(trimmedNote) > limits.referenceNoteChars
        ? strings.addDialog.errorNoteLong(limits.referenceNoteChars)
        : null,
  };
  const invalid = errors.role !== null || errors.note !== null;

  const submit = (): void => {
    if (invalid || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(role, trimmedNote);
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.addDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || invalid}
        data-cs-char-add-submit=""
        onClick={submit}
      >
        {strings.addDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.addDialog.title}
      closeLabel={strings.addDialog.close}
      footer={footer}
    >
      <fieldset className={styles.body} disabled={busy} data-cs-char-add-dialog="">
        <p className={styles.text}>{strings.addDialog.selected(assets.length)}</p>
        <Field label={strings.addDialog.role}>
          <Select
            fullWidth
            value={choice}
            options={options}
            aria-label={strings.addDialog.role}
            data-cs-char-add-role=""
            onChange={setChoice}
          />
        </Field>
        {choice === ROLE_NEW && (
          <Field
            label={strings.addDialog.roleNew}
            htmlFor="cs-char-add-new-role"
            hint={strings.addDialog.roleNewHint}
            error={newName === "" ? null : errors.role}
          >
            <Input
              id="cs-char-add-new-role"
              type="text"
              autoComplete="off"
              value={newName}
              placeholder={strings.addDialog.roleNewPlaceholder}
              data-modal-autofocus=""
              data-cs-char-add-new-role=""
              onChange={(event) => {
                setNewName(event.target.value);
              }}
            />
          </Field>
        )}
        <Field
          label={strings.addDialog.note}
          htmlFor="cs-char-add-note"
          hint={strings.addDialog.noteHint}
          error={errors.note}
        >
          <Input
            id="cs-char-add-note"
            type="text"
            autoComplete="off"
            value={note}
            data-cs-char-add-note=""
            onChange={(event) => {
              setNote(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
          />
        </Field>
      </fieldset>
    </Modal>
  );
}
