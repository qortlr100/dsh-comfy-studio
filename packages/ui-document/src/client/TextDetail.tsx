// The detail of a text document: the name, the body to edit and save, the notice when someone
// else saved meanwhile, and the versions. The body is read by its blob id; it is read again when
// the document's `content` changes, unless the user has an unsaved draft, which stays and is
// told about the newer text instead.

import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Spinner, TextArea } from "@cs/ui-kit";
import { useEffect, useState } from "react";
import type { AheadSave, DocActions, DocEntry, Draft } from "./contract.ts";
import { DraftNotice } from "./DraftNotice.tsx";
import type { DraftUpdate } from "./DraftNotice.tsx";
import { DetailFrame } from "./DetailFrame.tsx";
import {
  absorbLoaded,
  absorbSaved,
  editDraft,
  isDraftStale,
  nameError,
  textError,
} from "./model.ts";
import { strings } from "./strings.ts";
import styles from "./TextDetail.module.css";
import { Versions } from "./Versions.tsx";

export interface TextDetailProps {
  doc: DocEntry;
  /** What the user typed and has not saved; null when nothing. */
  draft: Draft | null;
  onDraft: (update: DraftUpdate) => void;
  /** Forget this document's draft. */
  onClearDraft: () => void;
  /** Tell the view what a save of ours left, so the document is drawn as saved at once. */
  onSaved: (save: AheadSave) => void;
  actions: Pick<DocActions, "save" | "remove" | "restore" | "readText" | "cite">;
  onDeleted: () => void;
}

/** The text the pane holds, and the blob it was read from. */
interface Loaded {
  content: string;
  text: string;
}

/**
 * Draw the detail of a text document.
 * @param props - the document, its draft and the actions.
 * @returns the detail.
 */
export function TextDetail({
  doc,
  draft,
  onDraft,
  onClearDraft,
  onSaved,
  actions,
  onDeleted,
}: TextDetailProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** The blob whose read failed; null when none did. */
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A restore replaces the text and drops the draft when it answers: nothing typed while it is
  // out could be kept, so the fields are read-only until then.
  const [restoring, setRestoring] = useState(false);

  const { content } = doc;
  // A document without a blob has no text yet.
  const base = content === null ? "" : (loaded?.text ?? null);
  const stale = content !== null && (loaded === null || loaded.content !== content);
  const draftText = draft?.text ?? null;
  const textDirty = draftText !== null && draftText !== base;
  const nameDirty = draft?.name != null && draft.name.trim() !== doc.name;
  const dirty = textDirty || nameDirty;
  /** The document was changed elsewhere under a draft that has something to lose. */
  const newer = dirty && !busy && draft !== null && isDraftStale(draft, doc);

  const failedHere = content !== null && failed === content;
  useEffect(() => {
    let cancelled = false;
    if (content !== null && stale && !failedHere) {
      const load = async (): Promise<void> => {
        const text = await actions.readText(content);
        if (cancelled) return;
        if (text === null) {
          setFailed(content);
          return;
        }
        setFailed(null);
        setLoaded({ content, text });
        // A draft text is kept; one equal to the text read is no change.
        onDraft((current) => absorbLoaded(current, text));
      };
      void load();
    }
    return () => {
      cancelled = true;
    };
  }, [actions, content, stale, failedHere, onDraft]);

  const name = draft?.name ?? doc.name;
  const text = draftText ?? base ?? "";
  const nameProblem = nameError(name);
  const textProblem = textDirty ? textError(text) : null;
  const canSave = dirty && nameProblem === null && textProblem === null && !busy && !restoring;

  const save = (): void => {
    if (!canSave) return;
    setBusy(true);
    const sent = {
      ...(nameDirty ? { name: name.trim() } : {}),
      ...(textDirty ? { text } : {}),
    };
    const change = {
      ...(sent.name === undefined ? {} : { name: sent.name }),
      ...(sent.text === undefined ? {} : { content: sent.text }),
    };
    const run = async (): Promise<void> => {
      const saved = await actions.save(doc, change);
      setBusy(false);
      if (saved === null) return;
      // The text just sent is what the document holds now: show it without reading it again.
      if (sent.text !== undefined && saved.content !== null) {
        setLoaded({ content: saved.content, text: sent.text });
      }
      onSaved({
        record: saved.record,
        name: sent.name ?? null,
        content: saved.content,
        updatedAt: saved.updatedAt,
      });
      // What was typed meanwhile stays, and begins from the saved document.
      onDraft((current) => absorbSaved(current, sent, saved));
    };
    void run();
  };

  return (
    <DetailFrame doc={doc} actions={actions} onDeleted={onDeleted}>
      <Field label={strings.detail.nameLabel} error={nameDirty ? nameProblem : null}>
        <Input
          type="text"
          autoComplete="off"
          value={name}
          readOnly={restoring}
          data-cs-doc-name=""
          onChange={(event) => {
            const value = event.currentTarget.value;
            onDraft((current) => editDraft(current, doc, { name: value }, base));
          }}
        />
      </Field>
      {newer && <DraftNotice onLoad={onClearDraft} onOverwrite={save} canOverwrite={canSave} />}
      {base === null && draftText === null ? (
        failedHere ? (
          <div className={styles.failed} data-cs-doc-load-failed="">
            <span>{strings.detail.loadFailed}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setFailed(null);
              }}
            >
              {strings.detail.retry}
            </Button>
          </div>
        ) : (
          <Spinner size={20} label={strings.detail.loadingText} />
        )
      ) : (
        <>
          <Field label={strings.detail.bodyLabel} error={textProblem}>
            <TextArea
              mono={doc.kind === "markdown"}
              className={styles.body}
              invalid={textProblem !== null}
              spellCheck={false}
              value={text}
              // While a newer text is on its way the pane still shows the older one: a draft begun
              // now would be typed on the old text and saved over the new one without a notice.
              readOnly={restoring || (stale && draftText === null)}
              data-cs-doc-body=""
              onChange={(event) => {
                const value = event.currentTarget.value;
                onDraft((current) => editDraft(current, doc, { text: value }, base));
              }}
            />
          </Field>
          <div className={styles.bar}>
            <span className={styles.count} data-cs-doc-count="">
              {strings.detail.count(text.length)}
            </span>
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
                disabled={!canSave}
                data-cs-doc-save=""
                onClick={save}
              >
                {strings.detail.save}
              </Button>
            </div>
          </div>
        </>
      )}
      <Versions
        doc={doc}
        dirty={dirty}
        actions={actions}
        onRestoring={setRestoring}
        onRestored={onClearDraft}
      />
    </DetailFrame>
  );
}
