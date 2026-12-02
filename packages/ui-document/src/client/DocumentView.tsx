// The document view: the project's text documents and links. This file owns the view's state
// (search, the chosen document, the drafts, the dialogs) and composes the list and the detail
// from what the shell's feed holds. Nothing here touches the network: changes go through
// `actions`.

import { IconChevronLeftOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, IconButton, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import type { AheadSave, DocumentInjected, Draft } from "./contract.ts";
import type { DraftUpdate } from "./DraftNotice.tsx";
import { CreateDialog, LinkDialog } from "./Dialogs.tsx";
import styles from "./DocumentView.module.css";
import { VIEW_ID } from "./ids.ts";
import { LinkDetail } from "./LinkDetail.tsx";
import { ListPane } from "./ListPane.tsx";
import { docAhead, docSliceOf, docsOf, filterDocs, pendingSaves, rebaseDraft } from "./model.ts";
import { strings } from "./strings.ts";
import { TextDetail } from "./TextDetail.tsx";

/** What the user has typed and not saved, and our last save, by document. */
interface Edits {
  readonly drafts: Readonly<Record<string, Draft>>;
  /** Our last save of each document, for the moment before the state shows it. */
  readonly saves: Readonly<Record<string, AheadSave>>;
}

const NO_EDITS: Edits = { drafts: {}, saves: {} };

export type DocumentViewProps = PropsRuntime<"cs.center.view"> & InjectFace<DocumentInjected>;

/**
 * Draw the documents of the open project. The state restarts when the project changes.
 * @param props - the project view props with this view's actions and hooks.
 * @returns the view.
 */
export function DocumentView(props: DocumentViewProps) {
  return <DocumentBody key={props.projectId} {...props} />;
}

function DocumentBody({ projectId, request, actions, useProject }: DocumentViewProps) {
  const feed = useProject((value) => value);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The drafts and our last saves live in one state, so that a change of a draft sees the save
  // that was recorded just before it, whatever the handler that made the change still held.
  const [edits, setEdits] = useState<Edits>(NO_EDITS);
  const { drafts } = edits;
  const [dialog, setDialog] = useState<"create" | "link" | null>(null);
  const [importing, setImporting] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const slice = useMemo(() => docSliceOf(state), [state]);
  const docs = useMemo(() => docsOf(slice), [slice]);
  const visible = useMemo(() => filterDocs(docs, query), [docs, query]);
  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  const targetDocumentId =
    request !== null &&
    request !== undefined &&
    typeof request.target["documentId"] === "string" &&
    request.target["documentId"] !== ""
      ? request.target["documentId"]
      : null;

  if (
    request !== null &&
    request !== undefined &&
    state !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    if (targetDocumentId !== null && docs.some((doc) => doc.id === targetDocumentId)) {
      if (!visible.some((doc) => doc.id === targetDocumentId)) setQuery("");
      setSelectedId(targetDocumentId);
    }
  }

  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);
  // A save of ours counts only until the state knows its record. After that the state is the
  // truth again: an undo brings the older document back, and it must be drawn as it is.
  const saves = pendingSaves(edits.saves, state);
  if (saves !== edits.saves) setEdits({ ...edits, saves });
  const found = docs.find((doc) => doc.id === selectedId) ?? null;
  const selected = found === null ? null : docAhead(found, saves[found.id] ?? null);

  /** Change one document's draft; an untouched draft is forgotten. */
  const changeDraft = useCallback((id: string, update: DraftUpdate): void => {
    setEdits((current) => {
      const next = rebaseDraft(update(current.drafts[id] ?? null), current.saves[id] ?? null);
      const rest = Object.fromEntries(Object.entries(current.drafts).filter(([key]) => key !== id));
      return { ...current, drafts: next === null ? rest : { ...rest, [id]: next } };
    });
  }, []);
  const onDraft = useCallback(
    (update: DraftUpdate): void => {
      if (selectedId !== null) changeDraft(selectedId, update);
    },
    [changeDraft, selectedId],
  );
  const onSaved = useCallback(
    (save: AheadSave): void => {
      if (selectedId === null) return;
      setEdits((current) => ({ ...current, saves: { ...current.saves, [selectedId]: save } }));
    },
    [selectedId],
  );
  const onClearDraft = useCallback((): void => {
    if (selectedId !== null) changeDraft(selectedId, () => null);
  }, [changeDraft, selectedId]);

  const onPicked = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    for (const file of files) {
      setImporting((count) => count + 1);
      const run = async (): Promise<void> => {
        const id = await actions.importFile(file);
        setImporting((count) => count - 1);
        if (id !== null) setSelectedId(id);
      };
      void run();
    }
  };

  const root = (content: ReactNode) => (
    <div
      className={cx(styles.root, selected !== null && styles.withDetail)}
      data-cs-document={projectId}
      data-cs-view={VIEW_ID}
    >
      <input
        ref={fileInput}
        className={styles.fileInput}
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden
        data-cs-doc-file-input=""
        onChange={onPicked}
      />
      {content}
    </div>
  );

  if (state === null) {
    return root(
      feed.phase === "failed" ? (
        <EmptyState title={strings.states.failedTitle} description={feed.error ?? undefined} />
      ) : (
        <div className={styles.centered}>
          <Spinner size={20} label={strings.states.loading} />
        </div>
      ),
    );
  }

  return root(
    <>
      <aside className={styles.list}>
        <ListPane
          total={docs.length}
          docs={visible}
          query={query}
          onQuery={setQuery}
          selectedId={selected?.id ?? null}
          onSelect={setSelectedId}
          importing={importing > 0}
          onCreate={() => {
            setDialog("create");
          }}
          onAddLink={() => {
            setDialog("link");
          }}
          onImport={() => {
            fileInput.current?.click();
          }}
        />
      </aside>
      <section className={styles.detail}>
        {selected === null ? (
          <EmptyState
            variant="inline"
            title={strings.states.pickTitle}
            description={strings.states.pickDescription}
          />
        ) : (
          <>
            <div className={styles.backBar}>
              <IconButton
                icon={<IconChevronLeftOutlineRegular size={16} />}
                label={strings.detail.back}
                data-cs-doc-back=""
                onClick={() => {
                  setSelectedId(null);
                }}
              />
            </div>
            {selected.kind === "link" ? (
              <LinkDetail
                key={selected.id}
                doc={selected}
                draft={drafts[selected.id] ?? null}
                onDraft={onDraft}
                onClearDraft={onClearDraft}
                onSaved={onSaved}
                actions={actions}
                onDeleted={() => {
                  setSelectedId(null);
                }}
              />
            ) : (
              <TextDetail
                key={selected.id}
                doc={selected}
                draft={drafts[selected.id] ?? null}
                onDraft={onDraft}
                onClearDraft={onClearDraft}
                onSaved={onSaved}
                actions={actions}
                onDeleted={() => {
                  setSelectedId(null);
                }}
              />
            )}
          </>
        )}
      </section>
      {dialog === "create" && (
        <CreateDialog
          onSubmit={async (name) => {
            const id = await actions.create(name);
            if (id !== null) setSelectedId(id);
            return id !== null;
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "link" && (
        <LinkDialog
          onSubmit={async (url, title) => {
            const id = await actions.addLink(url, title);
            if (id !== null) setSelectedId(id);
            return id !== null;
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>,
  );
}
