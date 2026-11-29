// The editor's version list: the texts a preset had before each change, newest first. A version
// opens to show its text; "이 버전으로 되돌리기" brings it back (behind a confirm dialog), which
// keeps the current text as a new version. The list is read again whenever the preset changes.
// Test handles: `data-cs-preset-versions`, `data-cs-preset-version="<seq>"`,
// `data-cs-preset-version-open`, `data-cs-preset-version-text`, `data-cs-preset-version-restore`.

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { PresetVersion, PresetVersionInfo } from "@cs/preset/types";
import { ConfirmDialog, Section, Spinner, formatDateTime } from "@cs/ui-kit";
import { useEffect, useState } from "react";
import type { PresetActions } from "./contract.ts";
import { strings } from "./strings.ts";
import styles from "./Versions.module.css";

export interface VersionsProps {
  presetId: string;
  /** The preset's `updated_at`: the list is read again when it moves. */
  updatedAt: string;
  actions: Pick<PresetActions, "loadVersions" | "loadVersion" | "restore">;
}

/**
 * Draw the version list of one preset.
 * @param props - the preset, its last change, and the actions.
 * @returns the element.
 */
export function Versions({ presetId, updatedAt, actions }: VersionsProps) {
  const v = strings.versions;
  // The list as read for one `updatedAt` of the preset; a later change reads it again.
  const [loaded, setLoaded] = useState<{
    stamp: string;
    versions: readonly PresetVersionInfo[];
  } | null>(null);
  const [open, setOpen] = useState<PresetVersion | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const list = loaded?.versions ?? null;

  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      const versions = await actions.loadVersions(presetId);
      if (current && versions !== null) setLoaded({ stamp: updatedAt, versions });
    };
    void load();
    return () => {
      current = false;
    };
  }, [actions, presetId, updatedAt]);

  const toggle = (seq: number): void => {
    if (open?.seq === seq) {
      setOpen(null);
      return;
    }
    setOpening(seq);
    const load = async (): Promise<void> => {
      const version = await actions.loadVersion(presetId, seq);
      setOpening((value) => (value === seq ? null : value));
      if (version !== null) setOpen(version);
    };
    void load();
  };

  const restore = (seq: number): void => {
    setRestoring(true);
    const send = async (): Promise<void> => {
      const restored = await actions.restore(presetId, seq);
      setRestoring(false);
      setConfirming(null);
      if (restored !== null) setOpen(null);
    };
    void send();
  };

  return (
    <Section title={v.title} description={v.description} data-cs-preset-versions="">
      {list === null ? (
        <Spinner size={16} label={v.loading} />
      ) : list.length === 0 ? (
        <p className={styles.empty}>{v.empty}</p>
      ) : (
        <ul className={styles.list}>
          {list.map((version) => {
            const shown = open?.seq === version.seq ? open : null;
            return (
              <li
                key={version.seq}
                className={styles.item}
                data-cs-preset-version={String(version.seq)}
              >
                <div className={styles.row}>
                  <span className={styles.seq}>{v.seq(version.seq)}</span>
                  <span className={styles.meta}>
                    {v.source[version.source]} · {formatDateTime(version.created_at)} ·{" "}
                    {strings.list.chars(version.chars)}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={shown !== null}
                    disabled={opening === version.seq}
                    data-cs-preset-version-open=""
                    onClick={() => {
                      toggle(version.seq);
                    }}
                  >
                    {shown === null ? v.show : v.hide}
                  </Button>
                </div>
                {shown !== null && (
                  <div className={styles.body}>
                    <pre className={styles.text} data-cs-preset-version-text="">
                      {shown.content}
                    </pre>
                    <Button
                      size="sm"
                      variant="outline"
                      className={styles.restore}
                      data-cs-preset-version-restore=""
                      onClick={() => {
                        setConfirming(version.seq);
                      }}
                    >
                      {v.restore}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={confirming !== null}
        title={v.restoreTitle}
        description={v.restoreDescription}
        confirmLabel={v.restore}
        busy={restoring}
        onConfirm={() => {
          if (confirming !== null) restore(confirming);
        }}
        onCancel={() => {
          if (!restoring) setConfirming(null);
        }}
      />
    </Section>
  );
}
