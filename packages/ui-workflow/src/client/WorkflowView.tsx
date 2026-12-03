// The workflow view: the project's ComfyUI workflows, their exposed fields and the run form. This
// file owns the view's state (search, the chosen workflow, the drafts, the run forms, the
// requests that are out) and composes the list and the detail from what the shell's feed and
// catalog hold. Nothing here touches the network: changes go through `actions`.

import { IconChevronLeftOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, IconButton, Spinner, cx } from "@cs/ui-kit";
import { LibraryDialog } from "@cs/ui-library";
import type {} from "@cs/ui-shell/center-view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import type {
  AheadSave,
  Draft,
  FormState,
  RunRequest,
  TargetKey,
  WorkflowInjected,
} from "./contract.ts";
import { CopyDialog } from "./CopyDialog.tsx";
import { Detail } from "./Detail.tsx";
import type { Tab } from "./Detail.tsx";
import { VIEW_ID } from "./ids.ts";
import { ImportRunDialog } from "./ImportRunDialog.tsx";
import { ImportSavedDialog } from "./ImportSavedDialog.tsx";
import { ListPane } from "./ListPane.tsx";
import {
  EMPTY_FORM,
  absorbSaved,
  assetViews,
  cleanForm,
  compactDraft,
  editDraft,
  filterWorkflows,
  infoChange,
  isDraftStale,
  isMedia,
  keepDraft,
  libraryItemsOf,
  pendingSaves,
  pickerItems,
  rebaseDraft,
  targetChoices,
  toSend,
  workflowAhead,
  workflowSliceOf,
  workflowsOf,
} from "./model.ts";
import type { DraftEdit } from "./model.ts";
import { strings } from "./strings.ts";
import styles from "./WorkflowView.module.css";

/** What the user has typed and not saved, and our last save, by workflow. */
interface Edits {
  readonly drafts: Readonly<Record<string, Draft>>;
  /** Our last save of each workflow, for the moment before the state shows it. */
  readonly saves: Readonly<Record<string, AheadSave>>;
}

const NO_EDITS: Edits = { drafts: {}, saves: {} };

/**
 * Add a workflow to a set state, or take it out.
 * @param set - the state's setter.
 * @param id - the workflow.
 * @param on - whether it is in the set after.
 */
function mark(
  set: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void,
  id: string,
  on: boolean,
): void {
  set((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
}

export type WorkflowViewProps = PropsRuntime<"cs.center.view"> & InjectFace<WorkflowInjected>;

/**
 * Draw the workflows of the open project. The state restarts when the project changes.
 * @param props - the project view props with this view's actions and hooks.
 * @returns the view.
 */
export function WorkflowView(props: WorkflowViewProps) {
  return <WorkflowBody key={props.projectId} {...props} />;
}

function WorkflowBody({
  projectId,
  request,
  actions,
  library,
  useProject,
  useCatalog,
}: WorkflowViewProps) {
  const feed = useProject((value) => value);
  const catalog = useCatalog((value) => value);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("run");
  // The drafts and our last saves live in one state, so that a change of a draft sees the save
  // that was recorded just before it, whatever the handler that made the change still held.
  const [edits, setEdits] = useState<Edits>(NO_EDITS);
  const { drafts } = edits;
  /** The run forms, by workflow: they survive switching workflows. */
  const [forms, setForms] = useState<Readonly<Record<string, FormState>>>({});
  /** The workflows with a save out, and the ones with a run out. */
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<"copy" | "run" | "saved" | "library" | null>(null);
  const [importing, setImporting] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const slice = useMemo(() => workflowSliceOf(state), [state]);
  const workflows = useMemo(() => workflowsOf(slice), [slice]);
  const libraryItems = useMemo(() => libraryItemsOf(slice), [slice]);
  const visible = useMemo(() => filterWorkflows(workflows, query), [workflows, query]);
  const choices = useMemo(() => targetChoices(catalog), [catalog]);
  const views = useMemo(() => assetViews(state), [state]);
  // A save of ours counts only until the state knows its record. After that the state is the
  // truth again: an undo brings the older workflow back, and it must be drawn as it is.
  const saves = pendingSaves(edits.saves, state);
  if (saves !== edits.saves) setEdits({ ...edits, saves });

  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  const reqWorkflowId =
    request !== null && request !== undefined && typeof request.target["workflowId"] === "string"
      ? request.target["workflowId"]
      : null;
  if (
    request !== null &&
    request !== undefined &&
    reqWorkflowId !== null &&
    state !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    const targetWorkflow = workflows.find((entry) => entry.id === reqWorkflowId);
    if (targetWorkflow !== undefined) {
      if (!visible.some((entry) => entry.id === targetWorkflow.id)) setQuery("");
      setSelectedId(targetWorkflow.id);
      const reqTab = request.target["tab"];
      const reqFieldId = request.target["fieldId"];
      const reqAssetId = request.target["assetId"];
      if (reqTab === "info" || reqTab === "fields" || reqTab === "run") setTab(reqTab);
      else if (typeof reqFieldId === "string" && typeof reqAssetId === "string") setTab("run");
      if (
        typeof reqFieldId === "string" &&
        typeof reqAssetId === "string" &&
        targetWorkflow.fields.some((field) => field.id === reqFieldId && isMedia(field.type))
      ) {
        setForms((current) => {
          const base = cleanForm(current[targetWorkflow.id] ?? EMPTY_FORM, targetWorkflow.fields);
          return {
            ...current,
            [targetWorkflow.id]: {
              ...base,
              media: { ...base.media, [reqFieldId]: reqAssetId },
              problems: [],
              started: null,
            },
          };
        });
      }
    }
  }
  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);

  const found = workflows.find((entry) => entry.id === selectedId) ?? null;
  const selected = found === null ? null : workflowAhead(found, saves[found.id] ?? null);
  const draft = selected === null ? null : (drafts[selected.id] ?? null);
  const isSaving = selected !== null && saving.has(selected.id);
  const newer = selected !== null && draft !== null && !isSaving && isDraftStale(draft, selected);

  /** Change one workflow's draft; an untouched draft is forgotten. */
  const changeDraft = useCallback(
    (id: string, update: (draft: Draft | null) => Draft | null): void => {
      setEdits((current) => {
        const next = rebaseDraft(update(current.drafts[id] ?? null), current.saves[id] ?? null);
        const rest = Object.fromEntries(
          Object.entries(current.drafts).filter(([key]) => key !== id),
        );
        return { ...current, drafts: next === null ? rest : { ...rest, [id]: next } };
      });
    },
    [],
  );

  const onEdit = (edit: DraftEdit): void => {
    if (selected === null) return;
    const entry = selected;
    changeDraft(entry.id, (current) => editDraft(current, entry, edit));
  };

  const onRevert = (part: "info" | "fields"): void => {
    if (selected === null) return;
    changeDraft(selected.id, (current) =>
      current === null
        ? null
        : compactDraft(
            part === "info"
              ? { ...current, name: null, description: null }
              : { ...current, fields: null },
          ),
    );
  };

  /** Save one part of the draft: only what changed. */
  const onSave = (part: "info" | "fields"): void => {
    // While the notice shows, no part is saved: the user answers it first.
    if (selected === null || newer) return;
    const entry = selected;
    const sent: DraftEdit =
      part === "info"
        ? infoChange(draft, entry)
        : draft?.fields == null
          ? {}
          : { fields: toSend(draft.fields) };
    if (Object.keys(sent).length === 0) return;
    mark(setSaving, entry.id, true);
    const run = async (): Promise<void> => {
      const saved = await actions.update(entry, sent);
      mark(setSaving, entry.id, false);
      if (saved === null) return;
      const ahead: AheadSave = { ...saved, from: entry.updatedAt, change: sent };
      setEdits((current) => ({ ...current, saves: { ...current.saves, [entry.id]: ahead } }));
      // What was typed meanwhile stays, and begins from the saved workflow.
      changeDraft(entry.id, (current) => absorbSaved(current, sent, saved, entry.updatedAt));
    };
    void run();
  };

  const onTarget = (target: TargetKey | null): void => {
    if (selected === null || newer) return;
    const entry = selected;
    mark(setSaving, entry.id, true);
    const run = async (): Promise<void> => {
      const saved = await actions.update(entry, { target });
      mark(setSaving, entry.id, false);
      if (saved === null) return;
      const ahead: AheadSave = { ...saved, from: entry.updatedAt, change: { target } };
      setEdits((current) => ({ ...current, saves: { ...current.saves, [entry.id]: ahead } }));
      // A draft in the making begins from the workflow as this save left it.
      changeDraft(entry.id, (current) => current);
    };
    void run();
  };

  const onForm = (update: (form: FormState) => FormState): void => {
    if (selected === null) return;
    const { id, fields } = selected;
    setForms((current) => ({
      ...current,
      [id]: update(cleanForm(current[id] ?? EMPTY_FORM, fields)),
    }));
  };

  /** Ask the server, then start the run; the answer lands in the workflow's form. */
  const onRun = (runRequest: RunRequest): void => {
    if (selected === null) return;
    const { id, fields } = selected;
    const patch = (update: (form: FormState) => FormState): void => {
      setForms((current) => ({
        ...current,
        [id]: update(cleanForm(current[id] ?? EMPTY_FORM, fields)),
      }));
    };
    mark(setRunning, id, true);
    patch((form) => ({ ...form, problems: [], started: null }));
    const run = async (): Promise<void> => {
      const outcome = await actions.startRun(runRequest);
      mark(setRunning, id, false);
      if (outcome === null) return;
      patch((form) =>
        outcome.kind === "refused"
          ? { ...form, problems: outcome.problems }
          : { ...form, started: outcome.run },
      );
    };
    void run();
  };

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
      data-cs-workflow={projectId}
      data-cs-view={VIEW_ID}
    >
      <input
        ref={fileInput}
        className={styles.fileInput}
        type="file"
        multiple
        accept=".json,.png,application/json,image/png"
        tabIndex={-1}
        aria-hidden
        data-cs-wf-file-input=""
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
          total={workflows.length}
          workflows={visible}
          choices={choices}
          query={query}
          onQuery={setQuery}
          selectedId={selected?.id ?? null}
          onSelect={setSelectedId}
          importing={importing > 0}
          onImport={() => {
            fileInput.current?.click();
          }}
          onImportRun={() => {
            setDialog("run");
          }}
          onImportSaved={() => {
            setDialog("saved");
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
                data-cs-wf-back=""
                onClick={() => {
                  setSelectedId(null);
                }}
              />
            </div>
            <Detail
              entry={selected}
              draft={draft}
              newer={newer}
              tab={tab}
              onTab={setTab}
              saving={isSaving}
              blocked={newer}
              choices={choices}
              loadingCatalog={catalog === null}
              form={cleanForm(forms[selected.id] ?? EMPTY_FORM, selected.fields)}
              onForm={onForm}
              views={views}
              itemsFor={(kind) => pickerItems(state, views, kind)}
              running={running.has(selected.id)}
              onRun={onRun}
              onEdit={onEdit}
              onRevert={onRevert}
              onSave={onSave}
              onTarget={onTarget}
              onLoad={() => {
                changeDraft(selected.id, () => null);
              }}
              onKeep={() => {
                const entry = selected;
                changeDraft(entry.id, (current) => keepDraft(current, entry));
              }}
              actions={actions}
              onDeleted={() => {
                setSelectedId(null);
              }}
            />
          </>
        )}
      </section>
      {dialog === "run" && (
        <ImportRunDialog
          choices={choices}
          loadingCatalog={catalog === null}
          workflows={workflows}
          actions={actions}
          onImported={setSelectedId}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "saved" && (
        <ImportSavedDialog
          choices={choices}
          loadingCatalog={catalog === null}
          actions={actions}
          onImported={setSelectedId}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "library" && (
        <LibraryDialog
          kind="workflow"
          items={libraryItems}
          projectId={projectId}
          actions={library}
          onImported={setSelectedId}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog === "copy" && (
        <CopyDialog
          actions={actions}
          onSubmit={async (project, workflow) => {
            const id = await actions.copyFrom(project, workflow.id, workflow.name);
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
