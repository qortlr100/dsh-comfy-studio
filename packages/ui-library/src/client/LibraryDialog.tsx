// The shared library dialog: the shared items of one kind (import, rename, delete) and the open
// project's items of that kind (publish, update the shared copy, sync). Mount it while it is
// open: it reads the library when it mounts and after every write. Test handles:
// `data-cs-library-dialog="<kind>"`, `-shared="<id>"`, `-local="<id>"`,
// `-action="import|publish|sync|rename|delete"`, `-search`, `-rename-input`, `-rename-save`,
// `-message`.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { ConfirmDialog, EmptyState, Spinner, cx, formatRelativeTime } from "@cs/ui-kit";
import type { LibraryItemInfo, LibraryKind } from "@cs/library/types";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LibraryActions, LibraryProjectItem } from "./contract.ts";
import styles from "./LibraryDialog.module.css";
import { SEARCH_FROM, filterShared, localRows, nameError, nameLimit, sharedRows } from "./model.ts";
import { strings } from "./strings.ts";

export interface LibraryDialogProps {
  kind: LibraryKind;
  /** The open project's items of that kind. */
  items: readonly LibraryProjectItem[];
  projectId: string;
  actions: LibraryActions;
  /** Called with the new project item's id once an import made it. */
  onImported?: (id: string) => void;
  onClose: () => void;
}

/** What the read of the library is doing. */
type Load =
  { phase: "loading" } | { phase: "failed" } | { phase: "ready"; items: LibraryItemInfo[] };

const NONE: readonly LibraryItemInfo[] = [];

/**
 * Draw the dialog.
 * @param props - the kind, the project's items and the callbacks.
 * @returns the dialog.
 */
export function LibraryDialog({
  kind,
  items,
  projectId,
  actions,
  onImported,
  onClose,
}: LibraryDialogProps) {
  const [load, setLoad] = useState<Load>({ phase: "loading" });
  const [message, setMessage] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [deleting, setDeleting] = useState<LibraryItemInfo | null>(null);
  /** Grows with every write: each growth reads the library again. */
  const [version, setVersion] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // A late answer of an older read is dropped: the cleanup marks it stale.
  useEffect(() => {
    let live = true;
    // `version` is read, not only listed: a write grows it to run this effect again.
    const readingVersion = version;
    const read = async (): Promise<void> => {
      const result = await actions.list(kind);
      if (readingVersion < 0) return;
      if (!live) return;
      if (result.ok) setLoad({ phase: "ready", items: result.value });
      else {
        setLoad((current) => (current.phase === "ready" ? current : { phase: "failed" }));
        setMessage(result.message);
      }
    };
    void read();
    return () => {
      live = false;
    };
  }, [actions, kind, version]);

  /**
   * Run one write with the dialog locked, then read the library again.
   * @param write - the write; answers a sentence when a route refused it.
   */
  const act = (write: () => Promise<string | null>): void => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const run = async (): Promise<void> => {
      const refusal = await write();
      if (!alive.current) return;
      setVersion((current) => current + 1);
      if (refusal !== null) setMessage(refusal);
      setBusy(false);
    };
    void run();
  };

  const shared = useMemo(() => (load.phase === "ready" ? load.items : NONE), [load]);
  const shownRows = useMemo(
    () => sharedRows(filterShared(shared, query), items),
    [shared, query, items],
  );
  const mineRows = useMemo(() => localRows(shared, items), [shared, items]);

  const publish = (item: LibraryProjectItem, sharedId?: string): void => {
    act(async () => {
      const result = await actions.publish(
        kind,
        projectId,
        item,
        sharedId === undefined ? undefined : { sharedId },
      );
      return result.ok ? null : result.message;
    });
  };

  const importOne = (info: LibraryItemInfo): void => {
    act(async () => {
      const id = await actions.importShared(kind, info);
      if (id !== null && alive.current) onImported?.(id);
      return null;
    });
  };

  const syncOne = (item: LibraryProjectItem, info: LibraryItemInfo): void => {
    act(async () => {
      await actions.syncShared(kind, item, info);
      return null;
    });
  };

  const saveRename = (): void => {
    if (renaming === null) return;
    const problem = nameError(kind, renaming.text);
    if (problem !== null) {
      setMessage(problem);
      return;
    }
    const { id, text } = renaming;
    act(async () => {
      const result = await actions.rename(id, text.trim());
      if (result.ok) setRenaming(null);
      return result.ok ? null : result.message;
    });
  };

  const confirmDelete = (): void => {
    if (deleting === null) return;
    const target = deleting;
    act(async () => {
      const result = await actions.remove(target.id, target.name);
      setDeleting(null);
      return result.ok ? null : result.message;
    });
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" data-cs-library-close="" onClick={onClose}>
        {strings.close}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.title(kind)}
      closeLabel={strings.close}
      footer={footer}
    >
      <div className={styles.body} data-cs-library-dialog={kind}>
        <section className={styles.section} aria-label={strings.shared.heading}>
          <h3 className={styles.heading}>{strings.shared.heading}</h3>
          {shared.length > SEARCH_FROM && (
            <Input
              type="search"
              autoComplete="off"
              aria-label={strings.searchLabel}
              placeholder={strings.searchPlaceholder}
              value={query}
              data-cs-library-search=""
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
            />
          )}
          {load.phase === "loading" ? (
            <div className={styles.centered}>
              <Spinner size={16} label={strings.shared.loading} />
            </div>
          ) : shared.length === 0 ? (
            <EmptyState
              variant="inline"
              title={strings.shared.emptyTitle}
              description={strings.shared.emptyDescription}
            />
          ) : shownRows.length === 0 ? (
            <p className={styles.meta}>{strings.shared.noMatch}</p>
          ) : (
            <ul className={styles.list}>
              {shownRows.map(({ info, local }) => (
                <li key={info.id} className={styles.row} data-cs-library-shared={info.id}>
                  {renaming !== null && renaming.id === info.id ? (
                    <div className={styles.renameRow}>
                      <Input
                        aria-label={strings.shared.renameLabel}
                        value={renaming.text}
                        maxLength={nameLimit(kind)}
                        disabled={busy}
                        data-cs-library-rename-input=""
                        onChange={(event) => {
                          setRenaming({ id: info.id, text: event.currentTarget.value });
                        }}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        data-cs-library-rename-save=""
                        onClick={saveRename}
                      >
                        {strings.shared.renameSave}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setRenaming(null);
                        }}
                      >
                        {strings.shared.renameCancel}
                      </Button>
                    </div>
                  ) : (
                    <span className={styles.name}>{info.name}</span>
                  )}
                  {info.summary !== "" && <p className={styles.meta}>{info.summary}</p>}
                  <p className={styles.meta}>
                    {strings.shared.rev(info.rev)} · {formatRelativeTime(info.updated_at)}
                    {local !== null && ` · ${strings.shared.linked}`}
                  </p>
                  <div className={styles.actions}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || local !== null}
                      data-cs-library-action="import"
                      onClick={() => {
                        importOne(info);
                      }}
                    >
                      {strings.shared.import}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      data-cs-library-action="rename"
                      onClick={() => {
                        setRenaming({ id: info.id, text: info.name });
                      }}
                    >
                      {strings.shared.rename}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      data-cs-library-action="delete"
                      onClick={() => {
                        setDeleting(info);
                      }}
                    >
                      {strings.shared.delete}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={styles.section} aria-label={strings.local.heading}>
          <h3 className={styles.heading}>{strings.local.heading}</h3>
          {mineRows.length === 0 ? (
            <p className={styles.meta}>{strings.local.empty}</p>
          ) : (
            <ul className={styles.list}>
              {mineRows.map(({ item, shared: info, linked, behind }) => (
                <li key={item.id} className={styles.row} data-cs-library-local={item.id}>
                  <span className={styles.name}>{item.name}</span>
                  {info !== null && (
                    <p className={styles.meta}>{strings.local.linkedTo(info.name)}</p>
                  )}
                  {linked && info === null && load.phase === "ready" && (
                    <p className={styles.meta}>{strings.local.goneShared}</p>
                  )}
                  {behind && info !== null && item.sharedRev !== null && (
                    <p className={cx(styles.meta, styles.behind)}>
                      {strings.local.syncHint(info.rev, item.sharedRev)}
                    </p>
                  )}
                  <div className={styles.actions}>
                    {info === null ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || load.phase !== "ready"}
                        data-cs-library-action="publish"
                        onClick={() => {
                          publish(item);
                        }}
                      >
                        {strings.local.publish}
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        data-cs-library-action="publish"
                        data-cs-library-publish="update"
                        onClick={() => {
                          publish(item, info.id);
                        }}
                      >
                        {strings.local.update}
                      </Button>
                    )}
                    {behind && info !== null && (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        data-cs-library-action="sync"
                        onClick={() => {
                          syncOne(item, info);
                        }}
                      >
                        {strings.local.sync}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {message !== null && (
        <p className={styles.message} role="alert" data-cs-library-message="">
          {message}
        </p>
      )}
      <ConfirmDialog
        open={deleting !== null}
        danger
        title={strings.confirmDelete.title}
        description={deleting === null ? "" : strings.confirmDelete.description(deleting.name)}
        confirmLabel={strings.confirmDelete.confirm}
        busy={busy}
        onConfirm={confirmDelete}
        onCancel={() => {
          setDeleting(null);
        }}
      />
    </Modal>
  );
}
