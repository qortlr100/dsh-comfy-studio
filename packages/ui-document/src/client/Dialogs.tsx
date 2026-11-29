// The two small dialogs that make something: a document (a name) and a link (an address and an
// optional title). The values are checked here with the same rules the operations apply, so the
// user sees the reason beside the field instead of in a toast.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field } from "@cs/ui-kit";
import { useState } from "react";
import type { ReactNode } from "react";
import styles from "./Dialogs.module.css";
import { nameError, titleError, urlError } from "./model.ts";
import { strings } from "./strings.ts";

/** What both dialogs share. */
interface DialogShellProps {
  title: string;
  /** Whether the form can be sent. */
  valid: boolean;
  busy: boolean;
  /** The value of the submit button's `data-cs-doc-dialog-submit` handle. */
  submitHandle: "create" | "link";
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}

function DialogShell({
  title,
  valid,
  busy,
  submitHandle,
  onSubmit,
  onClose,
  children,
}: DialogShellProps) {
  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.dialogs.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !valid}
        data-cs-doc-dialog-submit={submitHandle}
        onClick={onSubmit}
      >
        {strings.dialogs.confirm}
      </Button>
    </div>
  );
  return (
    <Modal open onClose={onClose} title={title} closeLabel={strings.dialogs.close} footer={footer}>
      {/* Locked while the request is out: the dialog closes when it answers. */}
      <fieldset className={styles.form} disabled={busy}>
        {children}
      </fieldset>
    </Modal>
  );
}

/** What a dialog is handed. */
export interface MakeDialogProps<Args extends unknown[]> {
  /** Resolves with whether the document was made; the dialog stays open on false. */
  onSubmit: (...args: Args) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Run a submit with the busy flag, closing the dialog when it worked.
 * @param send - the call.
 * @param setBusy - the busy flag's setter.
 * @param onClose - closes the dialog.
 */
function submitWith(
  send: () => Promise<boolean>,
  setBusy: (busy: boolean) => void,
  onClose: () => void,
): void {
  setBusy(true);
  const run = async (): Promise<void> => {
    const done = await send();
    setBusy(false);
    if (done) onClose();
  };
  void run();
}

/**
 * @param event - a key event of a text field.
 * @param submit - sends the form.
 */
function submitOnEnter(
  event: { key: string; nativeEvent: { isComposing: boolean }; preventDefault: () => void },
  submit: () => void,
): void {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  submit();
}

/**
 * Draw the dialog that asks for a new document's name. Mount it while it is open.
 * @param props - the submit and close callbacks.
 * @returns the dialog.
 */
export function CreateDialog({ onSubmit, onClose }: MakeDialogProps<[string]>) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = nameError(name);
  const submit = (): void => {
    setTouched(true);
    if (error !== null || busy) return;
    submitWith(() => onSubmit(name.trim()), setBusy, onClose);
  };
  return (
    <DialogShell
      title={strings.dialogs.createTitle}
      valid={error === null}
      busy={busy}
      submitHandle="create"
      onSubmit={submit}
      onClose={onClose}
    >
      <Field
        label={strings.dialogs.nameLabel}
        hint={strings.dialogs.nameHint}
        error={touched ? error : null}
      >
        <Input
          type="text"
          autoComplete="off"
          value={name}
          data-modal-autofocus=""
          data-cs-doc-create-name=""
          onChange={(event) => {
            setName(event.currentTarget.value);
            setTouched(true);
          }}
          onKeyDown={(event) => {
            submitOnEnter(event, submit);
          }}
        />
      </Field>
    </DialogShell>
  );
}

/**
 * Draw the dialog that asks for a link's address and title. Mount it while it is open.
 * @param props - the submit and close callbacks.
 * @returns the dialog.
 */
export function LinkDialog({ onSubmit, onClose }: MakeDialogProps<[string, string]>) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const urlProblem = urlError(url);
  const titleProblem = titleError(title);
  const valid = urlProblem === null && titleProblem === null;
  const submit = (): void => {
    setTouched(true);
    if (!valid || busy) return;
    submitWith(() => onSubmit(url.trim(), title.trim()), setBusy, onClose);
  };
  return (
    <DialogShell
      title={strings.dialogs.linkTitle}
      valid={valid}
      busy={busy}
      submitHandle="link"
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label={strings.dialogs.urlLabel} error={touched ? urlProblem : null}>
        <Input
          type="text"
          autoComplete="off"
          placeholder={strings.dialogs.urlPlaceholder}
          value={url}
          data-modal-autofocus=""
          data-cs-doc-link-url=""
          onChange={(event) => {
            setUrl(event.currentTarget.value);
            setTouched(true);
          }}
          onKeyDown={(event) => {
            submitOnEnter(event, submit);
          }}
        />
      </Field>
      <Field
        label={strings.dialogs.titleLabel}
        hint={strings.dialogs.titleHint}
        error={touched ? titleProblem : null}
      >
        <Input
          type="text"
          autoComplete="off"
          value={title}
          data-cs-doc-link-title=""
          onChange={(event) => {
            setTitle(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            submitOnEnter(event, submit);
          }}
        />
      </Field>
    </DialogShell>
  );
}
