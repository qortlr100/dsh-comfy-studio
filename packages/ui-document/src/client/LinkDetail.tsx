// The detail of a link: its address (opened in a new tab, shown as text too), a name to change
// and the delete button. Only an http or https address is ever drawn as a link.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field } from "@cs/ui-kit";
import { useState } from "react";
import type { AheadSave, DocActions, DocEntry, Draft } from "./contract.ts";
import { DetailFrame } from "./DetailFrame.tsx";
import { DraftNotice } from "./DraftNotice.tsx";
import type { DraftUpdate } from "./DraftNotice.tsx";
import styles from "./LinkDetail.module.css";
import { absorbSaved, editDraft, isDraftStale, nameError } from "./model.ts";
import { strings } from "./strings.ts";

export interface LinkDetailProps {
  doc: DocEntry;
  /** What the user typed and has not saved; null when nothing. */
  draft: Draft | null;
  onDraft: (update: DraftUpdate) => void;
  /** Forget this document's draft. */
  onClearDraft: () => void;
  /** Tell the view what a save of ours left, so the link is drawn as saved at once. */
  onSaved: (save: AheadSave) => void;
  actions: Pick<DocActions, "save" | "remove" | "cite">;
  onDeleted: () => void;
}

/**
 * Draw the detail of a link.
 * @param props - the link, its draft and the actions.
 * @returns the detail.
 */
export function LinkDetail({
  doc,
  draft,
  onDraft,
  onClearDraft,
  onSaved,
  actions,
  onDeleted,
}: LinkDetailProps) {
  const [busy, setBusy] = useState(false);
  const name = draft?.name ?? doc.name;
  const error = nameError(name);
  const dirty = draft?.name != null && draft.name.trim() !== doc.name;
  const newer = dirty && !busy && draft !== null && isDraftStale(draft, doc);

  const save = (): void => {
    if (error !== null || !dirty || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const sent = name.trim();
      const saved = await actions.save(doc, { name: sent });
      setBusy(false);
      if (saved === null) return;
      onSaved({ record: saved.record, name: sent, content: null, updatedAt: saved.updatedAt });
      onDraft((current) => absorbSaved(current, { name: sent }, saved));
    };
    void run();
  };

  return (
    <DetailFrame doc={doc} actions={actions} onDeleted={onDeleted}>
      <Field label={strings.detail.nameLabel} error={dirty ? error : null}>
        <Input
          type="text"
          autoComplete="off"
          value={name}
          data-cs-doc-name=""
          onChange={(event) => {
            const value = event.currentTarget.value;
            onDraft((current) => editDraft(current, doc, { name: value }, null));
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            save();
          }}
        />
      </Field>
      {newer && (
        <DraftNotice
          onLoad={onClearDraft}
          onOverwrite={save}
          canOverwrite={!busy && error === null}
        />
      )}
      <div className={styles.address}>
        <span className={styles.label}>{strings.link.urlLabel}</span>
        {doc.url === null ? (
          <span className={styles.unsafe} data-cs-doc-link-unsafe="">
            {strings.link.unsafe}
          </span>
        ) : (
          <>
            <span className={styles.url} data-cs-doc-link-url-text="">
              {doc.url}
            </span>
            <a
              className={styles.open}
              href={doc.url}
              target="_blank"
              rel="noreferrer noopener"
              data-cs-doc-link-open=""
            >
              {strings.link.open}
            </a>
          </>
        )}
      </div>
      <div className={styles.buttons}>
        <Button
          variant="outline"
          size="sm"
          disabled={!dirty}
          data-cs-doc-revert=""
          onClick={onClearDraft}
        >
          {strings.detail.revert}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!dirty || error !== null || busy}
          data-cs-doc-save=""
          onClick={save}
        >
          {strings.detail.save}
        </Button>
      </div>
    </DetailFrame>
  );
}
