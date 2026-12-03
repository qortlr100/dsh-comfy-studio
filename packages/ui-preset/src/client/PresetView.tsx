// The preset view: the user's saved rules and notes, which apply to every project (they live in
// the dsh home, not in the project), and the agent's proposals to change them. This file owns the
// selection and composes the header, the list column and the detail pane from the store; it
// reads the store again when it mounts. Nothing here touches the network: reads and changes go
// through `actions`. Under 640px of its own width it shows the list or the detail, not both.
// Test handles: `data-cs-preset-view="<project>"`, `data-cs-preset-new`, `-templates`,
// `-templates-note`, `-templates-help`, `data-cs-preset-detail`, `data-cs-preset-back`, `data-cs-preset-empty`.

import { Button, IconChevronLeftOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { PresetInjected } from "./contract.ts";
import { VIEW_ID } from "./ids.ts";
import { pendingCount, presetRows, proposalSections } from "./model.ts";
import { PresetEditor } from "./PresetEditor.tsx";
import { PresetList } from "./PresetList.tsx";
import type { Selection } from "./PresetList.tsx";
import styles from "./PresetView.module.css";
import { ProposalsPanel } from "./ProposalsPanel.tsx";
import { strings } from "./strings.ts";

export type PresetViewProps = PropsRuntime<"cs.center.view"> & InjectFace<PresetInjected>;

const NONE: Selection = { kind: "none" };

/**
 * Draw the preset view.
 * @param props - the project view props with the view's actions and hooks.
 * @returns the view.
 */
export function PresetView({ projectId, actions, usePresets }: PresetViewProps) {
  const snapshot = usePresets((value) => value);
  const [selection, setSelection] = useState<Selection>(NONE);
  const [templatesNote, setTemplatesNote] = useState<string | null>(null);
  const [addingTemplates, setAddingTemplates] = useState(false);

  // Presets are not in the project state and no stream event reports them: read on opening.
  useEffect(() => {
    void actions.refresh();
  }, [actions]);

  const presets = snapshot.presets;
  const proposals = snapshot.proposals;
  const rows = useMemo(
    () => (presets === null ? [] : presetRows(presets, proposals ?? [])),
    [presets, proposals],
  );
  const total = useMemo(() => pendingCount(proposals ?? []), [proposals]);
  const all = useMemo(() => proposalSections(proposals ?? [], presets ?? []), [proposals, presets]);

  // A preset that is gone (deleted here or elsewhere) is no longer selected. Adjusting state
  // while rendering: React's way to derive state from changed inputs.
  const selectedRow =
    selection.kind === "preset" ? rows.find((row) => row.id === selection.id) : undefined;
  if (selection.kind === "preset" && presets !== null && selectedRow === undefined) {
    setSelection(NONE);
  }
  const ownPending = useMemo(
    () =>
      selection.kind === "preset"
        ? proposalSections(proposals ?? [], presets ?? [], selection.id).pending
        : [],
    [selection, proposals, presets],
  );

  const select = (next: Selection): void => {
    setTemplatesNote(null);
    setSelection(next);
  };

  const addTemplates = (): void => {
    if (addingTemplates) return;
    setAddingTemplates(true);
    const send = async (): Promise<void> => {
      const made = await actions.addTemplates();
      setAddingTemplates(false);
      setTemplatesNote(
        made === null ? null : strings.header.templatesResult(made.created, made.skipped),
      );
    };
    void send();
  };

  const root = (content: ReactNode) => (
    <div className={styles.root} data-cs-view={VIEW_ID} data-cs-preset-view={projectId}>
      <header className={styles.header}>
        <div className={styles.headText}>
          <h1 className={styles.title}>{strings.header.title}</h1>
          <p className={styles.scope}>{strings.header.scope}</p>
        </div>
        <div className={styles.headActions}>
          <Button
            variant="outline"
            size="sm"
            disabled={addingTemplates}
            data-cs-preset-templates=""
            onClick={addTemplates}
          >
            {strings.header.templates}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-cs-preset-new=""
            onClick={() => {
              select({ kind: "new" });
            }}
          >
            {strings.header.newPreset}
          </Button>
        </div>
      </header>
      <p className={styles.scope} data-cs-preset-templates-help="">
        {strings.header.templatesHelp}
      </p>
      {templatesNote !== null && (
        <p className={styles.note} data-cs-preset-templates-note="">
          {templatesNote}
        </p>
      )}
      {content}
    </div>
  );

  if (presets === null) {
    return root(
      snapshot.phase === "failed" ? (
        <EmptyState title={strings.states.failedTitle} description={snapshot.error ?? undefined} />
      ) : (
        <div className={styles.centered}>
          <Spinner size={20} label={strings.states.loading} />
        </div>
      ),
    );
  }

  let detail: ReactNode;
  if (selection.kind === "proposals") {
    detail = <ProposalsPanel pending={all.pending} decided={all.decided} actions={actions} />;
  } else if (selection.kind === "new") {
    detail = (
      <PresetEditor
        key="new"
        row={null}
        pending={[]}
        actions={actions}
        familyChoices={snapshot.familyChoices}
        onCreated={(id) => {
          select({ kind: "preset", id });
        }}
        onDeleted={() => {
          select(NONE);
        }}
      />
    );
  } else if (selectedRow !== undefined) {
    detail = (
      <PresetEditor
        key={selectedRow.id}
        row={selectedRow}
        pending={ownPending}
        actions={actions}
        familyChoices={snapshot.familyChoices}
        onCreated={(id) => {
          select({ kind: "preset", id });
        }}
        onDeleted={() => {
          select(NONE);
        }}
      />
    );
  } else if (rows.length === 0) {
    // The kit's EmptyState takes no attributes of its own: the handle is on a wrapper.
    detail = (
      <div data-cs-preset-empty="">
        <EmptyState
          variant="inline"
          title={strings.states.emptyTitle}
          description={strings.states.emptyDescription}
        />
      </div>
    );
  } else {
    detail = (
      <EmptyState
        variant="inline"
        title={strings.states.pickTitle}
        description={strings.states.pickDescription}
      />
    );
  }

  const open =
    selection.kind !== "none" && (selection.kind !== "preset" || selectedRow !== undefined);
  return root(
    <div className={cx(styles.body, open && styles.withDetail)}>
      <aside className={styles.list}>
        <PresetList
          rows={rows}
          familyChoices={snapshot.familyChoices}
          pendingTotal={total}
          selection={selection}
          onSelect={select}
        />
        {rows.length === 0 && <p className={styles.listEmpty}>{strings.states.emptyTitle}</p>}
      </aside>
      <section className={styles.detail} data-cs-preset-detail={open ? selection.kind : "none"}>
        <div className={styles.back}>
          <Button
            variant="ghost"
            size="sm"
            icon={<IconChevronLeftOutlineRegular size={16} />}
            data-cs-preset-back=""
            onClick={() => {
              select(NONE);
            }}
          >
            {strings.editor.back}
          </Button>
        </div>
        {detail}
      </section>
    </div>,
  );
}
