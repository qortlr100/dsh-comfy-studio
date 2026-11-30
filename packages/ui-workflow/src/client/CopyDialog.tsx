// The dialog that copies a workflow from another project: pick the project, read its workflows,
// pick one. The copy has no parent and no default place to run.

import { Button, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { Field, Select, Spinner } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import { useEffect, useRef, useState } from "react";
import type { ForeignWorkflow, ProjectChoice, WorkflowActions } from "./contract.ts";
import styles from "./CopyDialog.module.css";
import { strings } from "./strings.ts";

export interface CopyDialogProps {
  actions: Pick<WorkflowActions, "projects" | "workflowsOf">;
  /** Called to copy. Resolves with whether it worked. */
  onSubmit: (project: string, workflow: ForeignWorkflow) => Promise<boolean>;
  onClose: () => void;
}

/** What a read of the other projects is doing. */
type Load<T> = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; value: T };

/**
 * Draw the dialog. Mount it while it is open: it reads the project list when it mounts.
 * @param props - the reads and the callbacks.
 * @returns the dialog.
 */
export function CopyDialog({ actions, onSubmit, onClose }: CopyDialogProps) {
  const [projects, setProjects] = useState<Load<ProjectChoice[]>>({ phase: "loading" });
  const [project, setProject] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<Load<ForeignWorkflow[]> | null>(null);
  const [workflow, setWorkflow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The newest project read wins when the user picks again before the first answer.
  const reading = useRef(0);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      const found = await actions.projects();
      if (live) {
        setProjects(found === null ? { phase: "failed" } : { phase: "ready", value: found });
      }
    };
    void read();
    return () => {
      live = false;
    };
  }, [actions]);

  const pickProject = (id: string): void => {
    setProject(id);
    setWorkflow(null);
    setWorkflows({ phase: "loading" });
    reading.current += 1;
    const mine = reading.current;
    const read = async (): Promise<void> => {
      const found = await actions.workflowsOf(id);
      if (reading.current !== mine) return;
      setWorkflows(found === null ? { phase: "failed" } : { phase: "ready", value: found });
    };
    void read();
  };

  const projectOptions: SelectOption[] =
    projects.phase === "ready"
      ? projects.value.map((choice) => ({ value: choice.id, label: choice.title }))
      : [];
  const workflowList = workflows !== null && workflows.phase === "ready" ? workflows.value : [];
  const workflowOptions: SelectOption[] = workflowList.map((entry) => ({
    value: entry.id,
    label: entry.name,
    ...(entry.summary === "" ? {} : { description: entry.summary }),
  }));
  const chosen = workflowList.find((entry) => entry.id === workflow);
  const ready = project !== null && chosen !== undefined;

  const submit = (): void => {
    if (!ready || busy) return;
    setBusy(true);
    const run = async (): Promise<void> => {
      const done = await onSubmit(project, chosen);
      setBusy(false);
      if (done) onClose();
    };
    void run();
  };

  const footer = (
    <div className={styles.footer}>
      <Button variant="outline" size="sm" onClick={onClose}>
        {strings.copyDialog.cancel}
      </Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || !ready}
        data-cs-wf-copy-submit=""
        onClick={submit}
      >
        {strings.copyDialog.submit}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.copyDialog.title}
      closeLabel={strings.copyDialog.close}
      footer={footer}
    >
      {/* Locked while the request is out: the dialog closes when it answers. */}
      <fieldset className={styles.body} disabled={busy} data-cs-wf-copy-dialog="">
        <Field label={strings.copyDialog.project}>
          {projects.phase === "loading" ? (
            <Spinner size={16} label={strings.copyDialog.loading} />
          ) : projects.phase === "failed" ? (
            <p className={styles.error} role="alert">
              {strings.copyDialog.failedProjects}
            </p>
          ) : projects.value.length === 0 ? (
            <p className={styles.hint} data-cs-wf-copy-no-projects="">
              {strings.copyDialog.noProjects}
            </p>
          ) : (
            <Select
              fullWidth
              value={project}
              options={projectOptions}
              placeholder={strings.copyDialog.projectPlaceholder}
              aria-label={strings.copyDialog.project}
              data-cs-wf-copy-project=""
              onChange={pickProject}
            />
          )}
        </Field>
        {workflows !== null && (
          <Field label={strings.copyDialog.workflow}>
            {workflows.phase === "loading" ? (
              <Spinner size={16} label={strings.copyDialog.loading} />
            ) : workflows.phase === "failed" ? (
              <p className={styles.error} role="alert">
                {strings.copyDialog.failedWorkflows}
              </p>
            ) : workflows.value.length === 0 ? (
              <p className={styles.hint} data-cs-wf-copy-no-workflows="">
                {strings.copyDialog.noWorkflows}
              </p>
            ) : (
              <Select
                fullWidth
                value={workflow}
                options={workflowOptions}
                placeholder={strings.copyDialog.workflowPlaceholder}
                aria-label={strings.copyDialog.workflow}
                data-cs-wf-copy-workflow=""
                onChange={setWorkflow}
              />
            )}
          </Field>
        )}
        <p className={styles.hint}>{strings.copyDialog.hint}</p>
      </fieldset>
    </Modal>
  );
}
