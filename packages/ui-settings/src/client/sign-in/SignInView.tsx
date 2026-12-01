// The body of the sign-in section: a heading, the help line, and one row per flow the host offers.
// While it is mounted it watches the store, which reads the list and polls running attempts.
// Test handle: `data-cs-sign-in-section` on the root; `data-cs-sign-in-failed`,
// `data-cs-sign-in-retry`, `data-cs-sign-in-read-error` for the read's trouble.

import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { EmptyState, Spinner } from "@cs/ui-kit";
import { useEffect } from "react";
import type { SignInInjected } from "./contract.ts";
import { FlowRow } from "./FlowRow.tsx";
import { rowOf } from "./model.ts";
import styles from "./SignInView.module.css";
import { signInStrings as copy } from "../strings.ts";

export type SignInViewProps = PropsRuntime<"settings.section"> & InjectFace<SignInInjected>;

/**
 * Draw the section.
 * @param props - the section's props with the store's control and hooks.
 * @returns the section.
 */
export function SignInView({ control, useFlows, useBusy }: SignInViewProps) {
  const state = useFlows((value) => value);
  const busy = useBusy((value) => value);

  useEffect(() => control.watch(), [control]);

  return (
    <section className={styles.root} data-cs-sign-in-section="">
      <h3 className={styles.title}>{copy.title}</h3>
      <p className={styles.lead}>{copy.lead}</p>
      {state.phase === "loading" && (
        <div className={styles.center}>
          <Spinner size={20} label={copy.loading} />
        </div>
      )}
      {state.phase === "failed" && (
        <div data-cs-sign-in-failed="">
          <EmptyState
            title={copy.failedTitle}
            description={state.error ?? undefined}
            variant="inline"
            action={
              <Button variant="outline" size="sm" data-cs-sign-in-retry="" onClick={control.reload}>
                {copy.retry}
              </Button>
            }
          />
        </div>
      )}
      {state.phase === "ready" && (
        <>
          {state.error !== null && (
            <p className={styles.readError} role="alert" data-cs-sign-in-read-error="">
              {state.error}{" "}
              <Button variant="ghost" size="sm" data-cs-sign-in-retry="" onClick={control.reload}>
                {copy.retry}
              </Button>
            </p>
          )}
          <ul className={styles.list} aria-label={copy.listLabel}>
            {state.flows.map((flow) => {
              const attemptId = flow.attempt?.id ?? "";
              return (
                <FlowRow
                  key={flow.key}
                  row={rowOf(flow)}
                  busy={busy.flows.includes(flow.key)}
                  answering={busy.answering.includes(attemptId)}
                  cancelling={busy.cancelling.includes(attemptId)}
                  control={control}
                />
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
