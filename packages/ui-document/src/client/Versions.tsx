// The versions of a text document: the list (newest first), the read-only text of the chosen
// one and the button that brings it back. When the user has an unsaved draft, bringing a version
// back asks first, because the draft goes.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { ConfirmDialog, Section, Spinner, TextArea, formatDateTime } from "@cs/ui-kit";
import { useEffect, useState } from "react";
import type { DocActions, DocEntry, DocVersionEntry } from "./contract.ts";
import { strings } from "./strings.ts";
import styles from "./Versions.module.css";

export interface VersionsProps {
  doc: DocEntry;
  /** Whether the user has an unsaved draft of this document. */
  dirty: boolean;
  actions: Pick<DocActions, "readText" | "restore">;
  /** Called with true when a restore is sent and with false when it answers. */
  onRestoring: (restoring: boolean) => void;
  /** Called after a version was brought back. */
  onRestored: () => void;
}

/** A version's text once read, keyed by the blob it came from. */
interface Loaded {
  content: string;
  text: string | null;
}

/**
 * Draw the versions of a document.
 * @param props - the document, whether a draft exists and the actions.
 * @returns the section.
 */
export function Versions({ doc, dirty, actions, onRestoring, onRestored }: VersionsProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const version = doc.versions.find((each) => each.record === chosen) ?? null;
  const content = version?.content ?? null;

  useEffect(() => {
    let cancelled = false;
    if (content !== null) {
      const load = async (): Promise<void> => {
        const text = await actions.readText(content);
        if (!cancelled) setLoaded({ content, text });
      };
      void load();
    }
    return () => {
      cancelled = true;
    };
  }, [actions, content]);

  const restore = (target: DocVersionEntry): void => {
    setBusy(true);
    onRestoring(true);
    const run = async (): Promise<void> => {
      const done = await actions.restore(doc, target);
      setBusy(false);
      onRestoring(false);
      setConfirming(false);
      if (done) {
        setChosen(null);
        onRestored();
      }
    };
    void run();
  };

  const shown = loaded !== null && loaded.content === content ? loaded : null;

  return (
    <Section title={strings.versions.title} data-cs-doc-versions="">
      {doc.versions.length === 0 ? (
        <p className={styles.empty}>{strings.versions.empty}</p>
      ) : (
        <ul className={styles.list}>
          {doc.versions.map((each) => (
            <li key={each.record} className={styles.item}>
              <button
                type="button"
                className={each.record === chosen ? styles.chosen : styles.row}
                aria-current={each.record === chosen ? "true" : undefined}
                data-cs-doc-version={each.record}
                onClick={() => {
                  setChosen(each.record === chosen ? null : each.record);
                }}
              >
                {strings.versions.row(
                  each.actor === "agent" ? strings.versions.byAgent : strings.versions.byUser,
                  formatDateTime(each.createdAt),
                  each.chars,
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {version !== null && (
        <div className={styles.preview} data-cs-doc-version-preview={version.record}>
          {shown === null ? (
            <Spinner size={16} label={strings.versions.loading} />
          ) : (
            <TextArea
              mono
              readOnly
              rows={8}
              aria-label={strings.versions.previewLabel}
              value={shown.text ?? ""}
              data-cs-doc-version-text=""
            />
          )}
          <div className={styles.buttons}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setChosen(null);
              }}
            >
              {strings.versions.close}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              data-cs-doc-restore=""
              onClick={() => {
                if (dirty) setConfirming(true);
                else restore(version);
              }}
            >
              {strings.versions.restore}
            </Button>
          </div>
          <ConfirmDialog
            open={confirming}
            busy={busy}
            title={strings.versions.restoreTitle}
            description={strings.versions.restoreDescription}
            confirmLabel={strings.versions.restoreConfirm}
            onConfirm={() => {
              restore(version);
            }}
            onCancel={() => {
              setConfirming(false);
            }}
          />
        </div>
      )}
    </Section>
  );
}
