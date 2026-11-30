// The picker of inputs to expose as new fields: the candidates of one workflow, grouped by node,
// with the current value of each. A candidate that the template already exposes or that is in the
// draft list is shown and cannot be picked. A pick appends the candidate's field to the draft
// list through `onPick` and the dialog stays open, so several can be added in one visit.
// Test handles: `data-cs-wf-candidates` (the dialog body; `data-cs-wf-candidates-catalog="no"`
// when kinds were inferred from the values), `-loading`, `-failed`, `-empty`, `-filter` (the
// filter box, shown when there are many), `-group="<node>"`, `-candidate="<node>.<input>"` with
// `data-cs-wf-candidate-state="free|exposed|picked"`, `-pick`, `-close`.

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Spinner } from "@cs/ui-kit";
import { WORKFLOW_LIMITS } from "@cs/workflow/types";
import type { CandidatesAnswer, FieldCandidate } from "@cs/workflow/lookup-wire";
import type { WorkflowParam } from "@cs/comfy/workflow";
import { useEffect, useMemo, useState } from "react";
import type { LookupResult, WorkflowActions } from "./contract.ts";
import styles from "./CandidateDialog.module.css";
import { CANDIDATE_FILTER_FROM, candidateGroups, freeCount } from "./lookups.ts";
import { strings } from "./strings.ts";

export interface CandidateDialogProps {
  /** The workflow whose inputs are listed. */
  workflow: string;
  /** The draft list: what a pick is added to, and what marks a candidate "picked". */
  fields: readonly WorkflowParam[];
  actions: Pick<WorkflowActions, "candidates">;
  onPick: (candidate: FieldCandidate) => void;
  onClose: () => void;
}

/**
 * Draw the dialog. Mount it while it is open: it reads the candidates when it mounts.
 * @param props - the workflow, the draft list and the callbacks.
 * @returns the dialog.
 */
export function CandidateDialog({
  workflow,
  fields,
  actions,
  onPick,
  onClose,
}: CandidateDialogProps) {
  /** What the read came to; null while it is out. */
  const [read, setRead] = useState<LookupResult<CandidatesAnswer> | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      const result = await actions.candidates(workflow);
      if (live) setRead(result);
    };
    void load();
    return () => {
      live = false;
    };
  }, [actions, workflow]);

  const answer = read !== null && read.ok ? read.value : null;
  const groups = useMemo(
    () => (answer === null ? [] : candidateGroups(answer, fields, query)),
    [answer, fields, query],
  );
  const full = fields.length >= WORKFLOW_LIMITS.fields;
  const failure = read !== null && !read.ok ? read.message : null;

  const footer = (
    <div className={styles.footer}>
      <Button variant="primary" size="sm" data-cs-wf-candidates-close="" onClick={onClose}>
        {strings.candidates.done}
      </Button>
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={strings.candidates.title}
      closeLabel={strings.candidates.close}
      footer={footer}
    >
      <div
        className={styles.body}
        data-cs-wf-candidates=""
        data-cs-wf-candidates-catalog={answer === null ? undefined : answer.catalog ? "yes" : "no"}
      >
        <p className={styles.hint}>{strings.candidates.intro}</p>
        {read === null && (
          <div data-cs-wf-candidates-loading="">
            <Spinner size={16} label={strings.candidates.loading} />
          </div>
        )}
        {read !== null && !read.ok && (
          <p className={styles.error} role="alert" data-cs-wf-candidates-failed="">
            {strings.candidates.failed}
            {failure !== null && failure !== "" && (
              <>
                {" "}
                <span className={styles.detail}>{strings.candidates.failedDetail(failure)}</span>
              </>
            )}
          </p>
        )}
        {answer !== null && !answer.catalog && (
          <p className={styles.hint} data-cs-wf-candidates-inferred="">
            {strings.candidates.inferred}
          </p>
        )}
        {answer !== null && answer.candidates.length === 0 && (
          <div data-cs-wf-candidates-empty="">
            <EmptyState variant="inline" title={strings.candidates.empty} />
          </div>
        )}
        {answer !== null && answer.candidates.length > 0 && freeCount(answer, fields) === 0 && (
          <p className={styles.hint} data-cs-wf-candidates-none-free="">
            {strings.candidates.empty}
          </p>
        )}
        {answer !== null && answer.candidates.length > CANDIDATE_FILTER_FROM && (
          <Input
            type="search"
            autoComplete="off"
            aria-label={strings.candidates.filterLabel}
            placeholder={strings.candidates.filterPlaceholder}
            value={query}
            data-cs-wf-candidates-filter=""
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
          />
        )}
        {full && (
          <p className={styles.error}>{strings.candidates.tooMany(WORKFLOW_LIMITS.fields)}</p>
        )}
        {answer !== null && answer.candidates.length > 0 && groups.length === 0 && (
          <p className={styles.hint}>{strings.candidates.noMatch}</p>
        )}
        {groups.map((group) => (
          <section
            key={group.node}
            className={styles.group}
            data-cs-wf-candidates-group={group.node}
          >
            <h4 className={styles.groupTitle}>
              <span className={styles.nodeTitle}>{group.title ?? strings.candidates.untitled}</span>
              <span className={styles.nodeMeta}>
                {group.classType} · {strings.candidates.node(group.node)}
              </span>
            </h4>
            <ul className={styles.rows}>
              {group.rows.map((row) => {
                const { candidate, state } = row;
                return (
                  <li
                    key={`${candidate.node}.${candidate.input}`}
                    className={styles.row}
                    data-cs-wf-candidate={`${candidate.node}.${candidate.input}`}
                    data-cs-wf-candidate-state={state}
                  >
                    <span className={styles.text}>
                      <span className={styles.input}>{candidate.input}</span>
                      <span className={styles.value}>{strings.candidates.valueOf(row.value)}</span>
                    </span>
                    <span className={styles.tail}>
                      <span className={styles.kind}>
                        {strings.fields.typeNames[candidate.field.type]}
                      </span>
                      {state === "free" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={full}
                          aria-label={strings.candidates.pickLabel(candidate.node, candidate.input)}
                          data-cs-wf-candidate-pick=""
                          onClick={() => {
                            onPick(candidate);
                          }}
                        >
                          {strings.candidates.pick}
                        </Button>
                      ) : (
                        <span className={styles.state} data-cs-wf-candidate-mark="">
                          {state === "exposed"
                            ? strings.candidates.exposed
                            : strings.candidates.picked}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
}
