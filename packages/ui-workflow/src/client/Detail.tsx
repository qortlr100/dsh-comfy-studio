// The detail of one workflow: a tab strip over the three sections, with the notice for a change
// made elsewhere under an unsaved draft. All state lives in the view: the sections are
// controlled, so switching tab or workflow loses nothing.

import { SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives";
import { CiteButton } from "@cs/ui-kit";
import type { MediaPickerItem } from "@cs/ui-kit";
import type {
  AssetView,
  Draft,
  FormState,
  RunRequest,
  TargetChoice,
  TargetKey,
  WorkflowActions,
  WorkflowEntry,
} from "./contract.ts";
import styles from "./Detail.module.css";
import { DraftNotice } from "./DraftNotice.tsx";
import { FieldsSection } from "./FieldsSection.tsx";
import { InfoSection } from "./InfoSection.tsx";
import type { DraftEdit } from "./model.ts";
import { RunSection } from "./RunSection.tsx";
import { strings } from "./strings.ts";

/** The three sections. */
export type Tab = "info" | "fields" | "run";

export interface DetailProps {
  entry: WorkflowEntry;
  draft: Draft | null;
  /** The workflow was changed elsewhere under a draft that has something to lose. */
  newer: boolean;
  tab: Tab;
  onTab: (tab: Tab) => void;
  /** A save of this workflow is out. */
  saving: boolean;
  /** The workflow changed elsewhere under the draft: no part is saved until the notice is answered. */
  blocked: boolean;
  choices: readonly TargetChoice[];
  /** The catalog has not been read yet. */
  loadingCatalog: boolean;
  form: FormState;
  onForm: (update: (form: FormState) => FormState) => void;
  views: ReadonlyMap<string, AssetView>;
  itemsFor: (kind: "image" | "audio" | "video") => MediaPickerItem[];
  /** A run of this workflow is out. */
  running: boolean;
  onRun: (request: RunRequest) => void;
  onEdit: (edit: DraftEdit) => void;
  onRevert: (part: "info" | "fields") => void;
  onSave: (part: "info" | "fields") => void;
  onTarget: (target: TargetKey | null) => void;
  /** Drop the draft: show the workflow as it is. */
  onLoad: () => void;
  /** Keep the draft over what changed. */
  onKeep: () => void;
  actions: Pick<
    WorkflowActions,
    "remove" | "candidates" | "readiness" | "declareFamily" | "cite" | "openBatch"
  >;
  onDeleted: () => void;
}

/**
 * Draw the detail.
 * @param props - the workflow, its draft, its form and the callbacks.
 * @returns the detail.
 */
export function Detail({
  entry,
  draft,
  newer,
  tab,
  onTab,
  saving,
  blocked,
  choices,
  loadingCatalog,
  form,
  onForm,
  views,
  itemsFor,
  running,
  onRun,
  onEdit,
  onRevert,
  onSave,
  onTarget,
  onLoad,
  onKeep,
  actions,
  onDeleted,
}: DetailProps) {
  return (
    <div className={styles.root} data-cs-wf-detail={entry.id}>
      <div className={styles.header}>
        <h2 className={styles.title} data-cs-wf-title="">
          {entry.name}
        </h2>
        <CiteButton
          data-cs-wf-cite=""
          onCite={() => {
            actions.cite(entry.id, entry.name);
          }}
        />
      </div>
      <SegmentedControl
        id="cs-wf-tab"
        label={strings.detail.tabsLabel}
        value={tab}
        options={[
          { value: "info", label: strings.detail.tabInfo },
          {
            value: "fields",
            label: `${strings.detail.tabFields} ${String(entry.fields.length)}`,
          },
          { value: "run", label: strings.detail.tabRun },
        ]}
        onChange={onTab}
      />
      {newer && <DraftNotice onLoad={onLoad} onKeep={onKeep} />}
      <div className={styles.body}>
        {tab === "info" ? (
          <InfoSection
            entry={entry}
            draft={draft}
            busy={saving || blocked}
            choices={choices}
            loadingCatalog={loadingCatalog}
            onEdit={onEdit}
            onRevert={() => {
              onRevert("info");
            }}
            onSave={() => {
              onSave("info");
            }}
            onTarget={onTarget}
            actions={actions}
            onDeleted={onDeleted}
          />
        ) : tab === "fields" ? (
          <FieldsSection
            entry={entry}
            draft={draft}
            busy={saving || blocked}
            actions={actions}
            onEdit={onEdit}
            onRevert={() => {
              onRevert("fields");
            }}
            onSave={() => {
              onSave("fields");
            }}
          />
        ) : (
          <RunSection
            entry={entry}
            form={form}
            onForm={onForm}
            choices={choices}
            loadingCatalog={loadingCatalog}
            views={views}
            itemsFor={itemsFor}
            running={running}
            onRun={onRun}
            actions={actions}
          />
        )}
      </div>
    </div>
  );
}
