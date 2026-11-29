// The small dialog that asks for a folder's name: used to create a folder and to rename one.
// The name is checked here against the same rules the operation applies (trimmed, not empty,
// the length limit, no slash, no sibling of that name in any case), so the user sees the reason
// beside the field instead of in a toast.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field } from "@cs/ui-kit";
import { ASSET_LIMITS } from "@cs/asset/types";
import { useState } from "react";
import styles from "./FolderNameDialog.module.css";
import { strings } from "./strings.ts";

export interface FolderNameDialogProps {
  title: string;
  /** The name the field starts with; empty when creating. */
  initialName: string;
  /** The names of the folders next to the one being made or renamed (not the folder itself). */
  siblingNames: readonly string[];
  /** Called with the trimmed name; resolves with whether it worked. The dialog stays open on false. */
  onSubmit: (name: string) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Check a folder name.
 * @param raw - what the user typed.
 * @param siblingNames - the names of the folders at the same level.
 * @returns the reason the name is refused, or null when it is fine.
 */
export function folderNameError(raw: string, siblingNames: readonly string[]): string | null {
  const name = raw.trim();
  if (name === "") return strings.folders.errorEmpty;
  if (name.length > ASSET_LIMITS.folderNameChars) {
    return strings.folders.errorTooLong(ASSET_LIMITS.folderNameChars);
  }
  if (/[/\\]/.test(name)) return strings.folders.errorSlash;
  const lower = name.toLowerCase();
  if (siblingNames.some((sibling) => sibling.toLowerCase() === lower)) {
    return strings.folders.errorDuplicate;
  }
  return null;
}

/**
 * Draw the folder name dialog. Mount it while it is open: it starts afresh each time.
 * @param props - the title, the starting name, the sibling names and the callbacks.
 * @returns the dialog.
 */
export function FolderNameDialog({
  title,
  initialName,
  siblingNames,
  onSubmit,
  onClose,
}: FolderNameDialogProps) {
  const [name, setName] = useState(initialName);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = folderNameError(name, siblingNames);

  const submit = (): void => {
    setTouched(true);
    if (error !== null || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(name.trim());
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.folders.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || error !== null}
        data-cs-gallery-folder-submit=""
        onClick={submit}
      >
        {strings.folders.confirm}
      </Button>
    </div>
  );

  return (
    <Modal open onClose={onClose} title={title} closeLabel={strings.folders.close} footer={footer}>
      <Field label={strings.folders.nameLabel} error={touched ? error : null}>
        <Input
          type="text"
          autoComplete="off"
          value={name}
          data-modal-autofocus=""
          data-cs-gallery-folder-name=""
          onChange={(event) => {
            setName(event.currentTarget.value);
            setTouched(true);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            submit();
          }}
        />
      </Field>
    </Modal>
  );
}
