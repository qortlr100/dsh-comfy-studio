// The generation view: the batches (`gen.run` records) of the open project, their outputs and
// their review. This file owns the view's state (the filter and the chosen batch) and composes
// the list and the detail from what the shell's feed holds. Nothing here touches the network:
// changes go through `actions`. The list is derived from the feed on every render.

import { IconChevronLeftOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, IconButton, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Batch, BatchFilter, GenerationInjected } from "./contract.ts";
import { DetailPane } from "./DetailPane.tsx";
import styles from "./GenerationView.module.css";
import { VIEW_ID } from "./ids.ts";
import { ListPane } from "./ListPane.tsx";
import { batchesOf, filterBatches, rerunBlockOf, workflowsOf } from "./model.ts";
import { strings } from "./strings.ts";

export type GenerationViewProps = PropsRuntime<"cs.center.view"> & InjectFace<GenerationInjected>;

/**
 * Draw the batches of the open project. The state restarts when the project changes.
 * @param props - the project view props with this view's actions and hooks.
 * @returns the view.
 */
export function GenerationView(props: GenerationViewProps) {
  return <GenerationBody key={props.projectId} {...props} />;
}

function GenerationBody({
  projectId,
  request,
  actions,
  useProject,
  useProgress,
  useCatalog,
}: GenerationViewProps) {
  const feed = useProject((value) => value);
  const progress = useProgress((value) => value);
  const catalog = useCatalog((value) => value);
  const [filter, setFilter] = useState<BatchFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Batches with a run again out, and the sentences that refused the last one of a batch. They
  // live here, not in the detail pane (which is keyed by batch), so leaving a batch and coming
  // back does not lose that a request is out.
  const [rerunning, setRerunning] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<Readonly<Record<string, readonly string[]>>>({});

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const batches = useMemo(() => batchesOf(state), [state]);
  const visible = useMemo(() => filterBatches(batches, filter), [batches, filter]);
  const workflows = useMemo(() => workflowsOf(state), [state]);

  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);
  const reqRecordId =
    request !== null && request !== undefined && typeof request.target["recordId"] === "string"
      ? request.target["recordId"]
      : null;
  if (
    request !== null &&
    request !== undefined &&
    reqRecordId !== null &&
    reqRecordId !== "" &&
    state !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    if (!visible.some((batch) => batch.id === reqRecordId)) setFilter("all");
    setSelectedId(reqRecordId);
  }
  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);

  // The chosen batch stays chosen when the filter hides it; one that is not in the state yet
  // (a run just asked for) is chosen as soon as the state has it.
  const selected = batches.find((batch) => batch.id === selectedId) ?? null;

  const rerun = (batch: Batch): void => {
    const call = batch.rerun;
    if (call === null || rerunning.has(batch.id)) return;
    const source = batch.id;
    setRerunning((current) => new Set(current).add(source));
    setRefused((current) => ({ ...current, [source]: [] }));
    const run = async (): Promise<void> => {
      const result = await actions.rerun(call);
      setRerunning((current) => {
        const next = new Set(current);
        next.delete(source);
        return next;
      });
      if (result.ok) {
        // Select the new batch only when the user is still on the one it copies.
        setSelectedId((current) => (current === source ? result.record : current));
      } else {
        setRefused((current) => ({ ...current, [source]: result.problems }));
      }
    };
    void run();
  };

  const root = (content: ReactNode) => (
    <div
      className={cx(styles.root, selected !== null && styles.withDetail)}
      data-cs-generation={projectId}
      data-cs-view={VIEW_ID}
    >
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

  const fieldLabels: Record<string, string> = {};
  const workflow = selected === null ? undefined : workflows[selected.workflow];
  for (const field of workflow?.fields ?? []) fieldLabels[field.id] = field.label;

  return root(
    <>
      <aside className={styles.list}>
        <ListPane
          total={batches.length}
          batches={visible}
          progress={progress}
          filter={filter}
          onFilter={setFilter}
          selectedId={selected?.id ?? null}
          onSelect={setSelectedId}
          actions={actions}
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
                data-cs-gen-back=""
                onClick={() => {
                  setSelectedId(null);
                }}
              />
            </div>
            <DetailPane
              key={selected.id}
              batch={selected}
              progress={progress[selected.id]}
              fieldLabels={fieldLabels}
              block={rerunBlockOf(selected, workflows, catalog)}
              actions={actions}
              rerunning={rerunning.has(selected.id)}
              problems={refused[selected.id] ?? []}
              onRerun={() => {
                rerun(selected);
              }}
            />
          </>
        )}
      </section>
    </>,
  );
}
