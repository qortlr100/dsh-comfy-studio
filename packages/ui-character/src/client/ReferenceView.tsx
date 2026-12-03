// The reference view: the project's characters, locations and styles, one sub-tab each. This
// file owns the view's state (the sub-tab, and per sub-tab the search and the selection), the
// focus requests from other screens and the URL-hash field of the sub-tab. One kind's list and
// detail are drawn by `KindPane`. Nothing here touches the network: changes go through `actions`.

import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { EmptyState, Spinner, cx } from "@cs/ui-kit";
import type {} from "@cs/ui-shell/center-view";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { ReferenceInjected } from "./contract.ts";
import { REF_FIELD } from "./ids.ts";
import { KINDS, refKindOf } from "./kinds.ts";
import type { RefKind } from "./kinds.ts";
import { KindPane } from "./KindPane.tsx";
import type { PaneState } from "./KindPane.tsx";
import {
  assetViews,
  availableKinds,
  focusOf,
  itemRows,
  pickerItems,
  refSliceOf,
  stateKnows,
} from "./model.ts";
import styles from "./ReferenceView.module.css";
import { strings } from "./strings.ts";

export type ReferenceViewProps = PropsRuntime<"cs.center.view"> & InjectFace<ReferenceInjected>;

/** A sub-tab nobody has searched or chosen in. */
const FRESH_PANE: PaneState = { query: "", selectedId: null };

/**
 * Draw the reference view of the open project. The state restarts when the project changes.
 * @param props - the project view props with the view's actions and hooks.
 * @returns the view.
 */
export function ReferenceView(props: ReferenceViewProps) {
  return <ReferenceBody key={props.projectId} {...props} />;
}

function ReferenceBody({
  projectId,
  request,
  viewFields,
  setViewFields,
  actions,
  library,
  useProject,
}: ReferenceViewProps) {
  const feed = useProject((value) => value);
  // The sub-tab the user or a focus request chose, until the URL hash says the same.
  const [picked, setPicked] = useState<RefKind | null>(null);
  const [panes, setPanes] = useState<Readonly<Record<RefKind, PaneState>>>({
    character: FRESH_PANE,
    location: FRESH_PANE,
    style: FRESH_PANE,
  });
  const [handledReqSeq, setHandledReqSeq] = useState<number | null>(null);

  // A feed that still holds the previous project's state is not ours to draw.
  const state = feed.projectId === projectId ? feed.state : null;
  const kinds = useMemo(() => availableKinds(state), [state]);
  const views = useMemo(() => assetViews(state), [state]);
  const choices = useMemo(() => pickerItems(state, views), [state, views]);
  const knows = useCallback((record: string) => stateKnows(state, record), [state]);

  const hashKind = refKindOf(viewFields?.[REF_FIELD]) ?? "character";
  if (picked !== null && hashKind === picked) setPicked(null);
  const wanted = picked ?? hashKind;
  const active: RefKind | null = kinds.includes(wanted) ? wanted : (kinds[0] ?? null);

  const setPane = useCallback((kind: RefKind, patch: Partial<PaneState>) => {
    setPanes((current) => ({ ...current, [kind]: { ...current[kind], ...patch } }));
  }, []);

  if (
    request !== null &&
    request !== undefined &&
    state !== null &&
    handledReqSeq !== request.seq
  ) {
    setHandledReqSeq(request.seq);
    const focus = focusOf(request.target);
    const slice = focus === null ? null : refSliceOf(KINDS[focus.kind], state);
    if (focus !== null && slice !== null) {
      if (focus.id === null) {
        setPicked(focus.kind);
      } else if (Object.hasOwn(slice.items, focus.id)) {
        const query = panes[focus.kind].query;
        const shown = itemRows(slice, views, new Set(), query).some((row) => row.id === focus.id);
        setPicked(focus.kind);
        setPane(focus.kind, { query: shown ? query : "", selectedId: focus.id });
      }
    }
  }

  useEffect(() => {
    if (request === null || request === undefined || state === null) return;
    if (handledReqSeq === request.seq) request.take();
  }, [request, state, handledReqSeq]);

  // The URL hash names the sub-tab drawn (none for characters), so a reload or the browser's
  // back and forward come back to it.
  useEffect(() => {
    if (state === null || active === null || setViewFields === undefined) return;
    const expected = active === "character" ? null : active;
    const current = viewFields?.[REF_FIELD] ?? null;
    if (expected !== current) setViewFields({ [REF_FIELD]: expected }, { history: "replace" });
  }, [state, active, viewFields, setViewFields]);

  const choose = (kind: RefKind): void => {
    if (kind === active) return;
    setPicked(kind);
    setViewFields?.({ [REF_FIELD]: kind === "character" ? null : kind }, { history: "push" });
  };

  const root = (content: ReactNode) => (
    <div className={styles.root} data-cs-char={projectId} data-cs-ref={active ?? ""}>
      {content}
    </div>
  );

  const slice = active === null ? null : refSliceOf(KINDS[active], state);
  if (state === null || active === null || slice === null) {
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

  return root(
    <>
      {kinds.length > 1 && (
        <div className={styles.tabs} role="tablist" aria-label={strings.tabs.label}>
          {kinds.map((kind) => (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={kind === active}
              className={cx(styles.tab, kind === active && styles.tabActive)}
              data-cs-ref-tab={kind}
              onClick={() => {
                choose(kind);
              }}
            >
              {KINDS[kind].strings.tab}
            </button>
          ))}
        </div>
      )}
      <KindPane
        key={active}
        kind={KINDS[active]}
        projectId={projectId}
        state={state}
        slice={slice}
        views={views}
        choices={choices}
        knows={knows}
        actions={actions[active]}
        library={library}
        pane={panes[active]}
        onPane={(patch) => {
          setPane(active, patch);
        }}
      />
    </>,
  );
}
