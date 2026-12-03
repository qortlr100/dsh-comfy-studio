// One sub-tab of the reference view: the items of one kind in a list and the chosen one's detail,
// and the dialogs that make an item (create, copy from another project, the shared library).
// The search and the selection live in the view, so each sub-tab keeps its own across switches.

import type { WireState } from "@cs/api/wire";
import type { MediaPickerItem } from "@cs/ui-kit";
import { EmptyState, cx } from "@cs/ui-kit";
import { LibraryDialog } from "@cs/ui-library";
import type { LibraryActions } from "@cs/ui-library";
import { useMemo, useState } from "react";
import type { AssetView, RefActions, RefSlice } from "./contract.ts";
import { CopyDialog } from "./CopyDialog.tsx";
import { CreateDialog } from "./CreateDialog.tsx";
import { DetailPane } from "./DetailPane.tsx";
import type { KindDescriptor } from "./kinds.ts";
import { ListPane } from "./ListPane.tsx";
import { itemRows, libraryItems, proposedItems } from "./model.ts";
import styles from "./ReferenceView.module.css";

/** The search and the selection of one sub-tab. */
export interface PaneState {
  readonly query: string;
  readonly selectedId: string | null;
}

export interface KindPaneProps {
  kind: KindDescriptor;
  projectId: string;
  state: WireState;
  slice: RefSlice;
  views: ReadonlyMap<string, AssetView>;
  choices: readonly MediaPickerItem[];
  /** Whether the project state has caught up with a record a call of ours wrote. */
  knows: (record: string) => boolean;
  actions: RefActions;
  library: LibraryActions;
  pane: PaneState;
  onPane: (patch: Partial<PaneState>) => void;
}

/**
 * Draw one kind's list and detail. Key it by the kind so its dialogs start afresh for each.
 * @param props - the kind, its slice, the asset files and the actions.
 * @returns the sub-tab's body and its open dialog.
 */
export function KindPane({
  kind,
  projectId,
  state,
  slice,
  views,
  choices,
  knows,
  actions,
  library,
  pane,
  onPane,
}: KindPaneProps) {
  const [dialog, setDialog] = useState<"create" | "copy" | "library" | null>(null);
  const said = kind.strings;
  const proposed = useMemo(() => proposedItems(kind, state, slice), [kind, state, slice]);
  const rows = useMemo(
    () => itemRows(slice, views, proposed, pane.query),
    [slice, views, proposed, pane.query],
  );

  const total = Object.keys(slice.items).length;
  // The selected id stays while the item is on its way into the state (just created); an item
  // that is gone shows nothing selected.
  const selected = pane.selectedId === null ? undefined : slice.items[pane.selectedId];
  const takenNames = Object.values(slice.items).map((item) => item.name);
  const select = (id: string | null): void => {
    onPane({ selectedId: id });
  };

  return (
    <>
      <div
        className={cx(styles.body, selected !== undefined && styles.withDetail)}
        data-cs-ref-pane={kind.kind}
      >
        <aside className={styles.list}>
          <ListPane
            strings={said}
            rows={rows}
            total={total}
            query={pane.query}
            onQuery={(query) => {
              onPane({ query });
            }}
            selectedId={pane.selectedId}
            onSelect={select}
            onCreate={() => {
              setDialog("create");
            }}
            onCopy={() => {
              setDialog("copy");
            }}
            onLibrary={() => {
              setDialog("library");
            }}
          />
        </aside>
        <section className={styles.detail}>
          {selected === undefined ? (
            <EmptyState title={said.states.pickTitle} description={said.states.pickDescription} />
          ) : (
            <DetailPane
              key={selected.id}
              kind={kind}
              item={selected}
              slice={slice}
              views={views}
              choices={choices}
              proposal={proposed.has(selected.id)}
              knows={knows}
              actions={actions}
              onBack={() => {
                select(null);
              }}
            />
          )}
        </section>
      </div>
      {dialog === "create" && (
        <CreateDialog
          kind={kind}
          takenNames={takenNames}
          onSubmit={async (name, summary) => {
            const id = await actions.create(name, summary);
            if (id !== null) select(id);
            return id !== null;
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "copy" && (
        <CopyDialog
          kind={kind}
          actions={actions}
          takenNames={takenNames}
          onSubmit={async (project, item, name) => {
            const id = await actions.copy(project, item, name);
            if (id !== null) select(id);
            return id !== null;
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "library" && (
        <LibraryDialog
          kind={kind.kind}
          items={libraryItems(slice)}
          projectId={projectId}
          actions={library}
          onImported={(id) => {
            onPane({ query: "", selectedId: id });
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}
