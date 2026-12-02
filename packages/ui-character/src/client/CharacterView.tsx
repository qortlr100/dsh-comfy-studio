// The character view: the project's characters. This file owns the view's state (search,
// selection, which dialog is open) and composes the list and the detail from what the shell's
// feed holds. Nothing here touches the network: changes go through `actions`.

import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import styles from "./CharacterView.module.css";
import { CopyDialog } from "./CopyDialog.tsx";
import type { CharacterInjected } from "./contract.ts";
import { CreateDialog } from "./CreateDialog.tsx";
import { DetailPane } from "./DetailPane.tsx";
import { ListPane } from "./ListPane.tsx";
import {
  assetViews,
  characterRows,
  charSliceOf,
  pickerItems,
  proposedCharacters,
  stateKnows,
} from "./model.ts";
import { strings } from "./strings.ts";

export type CharacterViewProps = PropsRuntime<"cs.center.view"> & InjectFace<CharacterInjected>;

/**
 * Draw the character view of the open project. The state restarts when the project changes.
 * @param props - the project view props with the view's actions and hooks.
 * @returns the view.
 */
export function CharacterView(props: CharacterViewProps) {
  return <CharacterBody key={props.projectId} {...props} />;
}

function CharacterBody({ projectId, request, actions, useProject }: CharacterViewProps) {
  const feed = useProject((value) => value);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"create" | "copy" | null>(null);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const slice = useMemo(() => charSliceOf(state), [state]);
  const views = useMemo(() => assetViews(state), [state]);
  const choices = useMemo(() => pickerItems(state, views), [state, views]);
  const knows = useCallback((record: string) => stateKnows(state, record), [state]);
  const proposed = useMemo(
    () => (state === null || slice === null ? new Set<string>() : proposedCharacters(state, slice)),
    [state, slice],
  );
  const rows = useMemo(
    () => (slice === null ? [] : characterRows(slice, views, proposed, query)),
    [slice, views, proposed, query],
  );
  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  const targetCharacterId =
    request !== null &&
    request !== undefined &&
    typeof request.target["characterId"] === "string" &&
    request.target["characterId"] !== ""
      ? request.target["characterId"]
      : null;

  if (
    request !== null &&
    request !== undefined &&
    state !== null &&
    slice !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    if (targetCharacterId !== null && Object.hasOwn(slice.items, targetCharacterId)) {
      if (!rows.some((row) => row.id === targetCharacterId)) setQuery("");
      setSelectedId(targetCharacterId);
    }
  }

  useEffect(() => {
    if (request === null || request === undefined || state === null || slice === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, slice, handledReqSeq]);

  const root = (content: ReactNode) => (
    <div className={styles.root} data-cs-char={projectId}>
      {content}
    </div>
  );

  if (state === null || slice === null) {
    return root(
      state === null && feed.phase !== "failed" ? (
        <div className={styles.centered}>
          <Spinner size={20} label={strings.states.loading} />
        </div>
      ) : (
        <EmptyState
          title={strings.states.failedTitle}
          {...(feed.error === null ? {} : { description: feed.error })}
        />
      ),
    );
  }

  const total = Object.keys(slice.items).length;
  // The selected id stays while the character is on its way into the state (just created); a
  // character that is gone shows nothing selected.
  const selected = selectedId === null ? undefined : slice.items[selectedId];
  const takenNames = Object.values(slice.items).map((item) => item.name);

  return root(
    <>
      <div className={cx(styles.body, selected !== undefined && styles.withDetail)}>
        <aside className={styles.list}>
          <ListPane
            rows={rows}
            total={total}
            query={query}
            onQuery={setQuery}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onCreate={() => {
              setDialog("create");
            }}
            onCopy={() => {
              setDialog("copy");
            }}
          />
        </aside>
        <section className={styles.detail}>
          {selected === undefined ? (
            <EmptyState
              title={strings.states.pickTitle}
              description={strings.states.pickDescription}
            />
          ) : (
            <DetailPane
              key={selected.id}
              item={selected}
              slice={slice}
              views={views}
              choices={choices}
              proposal={proposed.has(selected.id)}
              knows={knows}
              actions={actions}
              onBack={() => {
                setSelectedId(null);
              }}
            />
          )}
        </section>
      </div>
      {dialog === "create" && (
        <CreateDialog
          takenNames={takenNames}
          onSubmit={async (name, summary) => {
            const id = await actions.create(name, summary);
            if (id !== null) setSelectedId(id);
            return id !== null;
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "copy" && (
        <CopyDialog
          actions={actions}
          takenNames={takenNames}
          onSubmit={async (project, character, name) => {
            const id = await actions.copy(project, character, name);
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
