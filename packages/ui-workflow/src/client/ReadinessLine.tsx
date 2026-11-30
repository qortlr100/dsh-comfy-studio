// The readiness line over the run form: one line read from the host for the place the run would go
// to ("준비됨", or what the place lacks), openable to the lists, with the family warnings in the
// warning tone and the families found as secondary text. It re-reads when the workflow, its
// version or the place changes, and an answer that arrives after a newer request was made is
// dropped. It only informs: nothing here disables the run button. A host without the route (404)
// or an answer that is not understood shows nothing.
// Test handles: `data-cs-wf-readiness` with `data-cs-wf-readiness-state="checking|ready|missing|unverifiable|failed"`,
// `-headline`, `-toggle`, `-details` (with `-missing-node`, `-missing-model`, `-unverifiable-model` items),
// `-warnings` with one `-warning` per line, `-families` with one `-family` per file.

import { Spinner } from "@cs/ui-kit";
import { useEffect, useState } from "react";
import type { LookupResult, TargetKey, WorkflowActions } from "./contract.ts";
import { createLatest, readinessView } from "./lookups.ts";
import type { ReadinessView } from "./lookups.ts";
import styles from "./ReadinessLine.module.css";
import { strings } from "./strings.ts";
import type { ReadinessAnswer } from "@cs/workflow/lookup-wire";

export interface ReadinessLineProps {
  /** The workflow's id. */
  workflow: string;
  /** The workflow's `updatedAt`: a change of the workflow reads again. */
  version: string;
  /** The place the run would go to; null when none is chosen (nothing is read then). */
  target: TargetKey | null;
  actions: Pick<WorkflowActions, "readiness">;
}

/** An answer with what it was asked for. */
interface Settled {
  readonly key: string;
  readonly result: LookupResult<ReadinessAnswer>;
}

/**
 * @param view - what the line shows.
 * @returns the state handle.
 */
function stateOf(view: Extract<ReadinessView, { kind: "checked" }>): string {
  if (view.ready) return "ready";
  return view.missingNodes.length > 0 || view.missingModels.length > 0 ? "missing" : "unverifiable";
}

/**
 * Draw the readiness line.
 * @param props - the workflow, its version, the place and the read.
 * @returns the line; null when there is nothing to say.
 */
export function ReadinessLine({ workflow, version, target, actions }: ReadinessLineProps) {
  const provider = target?.provider ?? null;
  const place = target?.target ?? null;
  const key = `${workflow}|${version}|${provider ?? ""}|${place ?? ""}`;
  const [settled, setSettled] = useState<Settled | null>(null);
  const [open, setOpen] = useState(false);
  const [latest] = useState(createLatest);

  useEffect(() => {
    if (provider === null || place === null) return undefined;
    const ticket = latest.begin();
    const read = async (): Promise<void> => {
      const result = await actions.readiness(workflow, { provider, target: place });
      // A later request (or a leave) has begun a newer ticket: this answer is stale.
      if (latest.current(ticket)) setSettled({ key, result });
    };
    void read();
    return () => {
      latest.begin();
    };
  }, [actions, workflow, provider, place, key, latest]);

  if (target === null) return null;
  if (settled === null || settled.key !== key) {
    return (
      <div
        className={styles.root}
        role="status"
        data-cs-wf-readiness=""
        data-cs-wf-readiness-state="checking"
      >
        <Spinner size={14} label={strings.readiness.checking} />
      </div>
    );
  }
  const { result } = settled;
  if (!result.ok && result.message === null) return null;
  const view: ReadinessView = result.ok
    ? readinessView(result.value)
    : { kind: "failed", message: result.message ?? "" };
  if (view.kind === "none") return null;
  if (view.kind === "failed") {
    return (
      <div
        className={styles.root}
        role="status"
        data-cs-wf-readiness=""
        data-cs-wf-readiness-state="failed"
      >
        <p className={styles.quiet}>
          {strings.readiness.failed}
          {view.message !== "" && (
            <>
              {" "}
              <span data-cs-wf-readiness-message="">{view.message}</span>
            </>
          )}
        </p>
      </div>
    );
  }

  return (
    <div
      className={styles.root}
      role="status"
      aria-label={strings.readiness.label}
      data-cs-wf-readiness=""
      data-cs-wf-readiness-state={stateOf(view)}
    >
      <div className={styles.head}>
        <span
          className={view.ready ? styles.ready : styles.lacking}
          data-cs-wf-readiness-headline=""
        >
          {view.headline}
        </span>
        {view.expandable && (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            data-cs-wf-readiness-toggle=""
            onClick={() => {
              setOpen((now) => !now);
            }}
          >
            {open ? strings.readiness.close : strings.readiness.open}
          </button>
        )}
      </div>
      {open && view.expandable && (
        <div className={styles.details} data-cs-wf-readiness-details="">
          {view.missingNodes.length > 0 && (
            <section>
              <h4 className={styles.listTitle}>{strings.readiness.nodesTitle}</h4>
              <ul className={styles.list}>
                {view.missingNodes.map((name) => (
                  <li key={name} data-cs-wf-readiness-missing-node="">
                    {name}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {view.missingModels.length > 0 && (
            <section>
              <h4 className={styles.listTitle}>{strings.readiness.modelsTitle}</h4>
              <ul className={styles.list}>
                {view.missingModels.map((use) => (
                  <li
                    key={`${use.node}.${use.input}.${use.file}`}
                    data-cs-wf-readiness-missing-model=""
                  >
                    {use.file}{" "}
                    <span className={styles.quiet}>
                      {strings.readiness.use(use.node, use.input)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {view.unverifiable.length > 0 && (
            <section>
              <h4 className={styles.listTitle}>{strings.readiness.unverifiableTitle}</h4>
              <ul className={styles.list}>
                {view.unverifiable.map((use) => (
                  <li
                    key={`${use.node}.${use.input}.${use.file}`}
                    data-cs-wf-readiness-unverifiable-model=""
                  >
                    {use.file}{" "}
                    <span className={styles.quiet}>
                      {strings.readiness.use(use.node, use.input)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {view.warnings.length > 0 && (
        <ul className={styles.warnings} data-cs-wf-readiness-warnings="">
          {view.warnings.map((line, at) => (
            <li key={`${String(at)}:${line}`} data-cs-wf-readiness-warning="">
              {line}
            </li>
          ))}
        </ul>
      )}
      {view.families.length > 0 && (
        <ul className={styles.families} data-cs-wf-readiness-families="">
          {view.families.map((entry) => (
            <li key={entry.file} data-cs-wf-readiness-family="">
              {strings.readiness.familyOf(entry.file, entry.family)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
