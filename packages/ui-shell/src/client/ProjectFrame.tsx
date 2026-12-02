// The page of an open project: a top bar (title, the views' tab strip, undo/redo and the chat
// button) and the area the registered views are drawn in.

import { useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent } from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { resolveSlotLabel } from "@deepseek-ai/dsh-client-ui-slots";
import type { InjectFace, PropsRenderSlots } from "@deepseek-ai/dsh-client-ui-slots";
import { IconButton } from "@cs/ui-kit";
import type { CenterViewRequest } from "./center-view.ts";
import type { ShellInjected } from "./contract.ts";
import styles from "./Center.module.css";
import { RedoIcon, UndoIcon } from "./HistoryIcons.tsx";
import { CENTER_VIEW_SLOT } from "./ids.ts";
import { nextTabIndex, sessionOfProject } from "./navigation.ts";
import { canRedo, canUndo } from "./project-feed.ts";
import { strings } from "./strings.ts";
import type { WorkspaceRow } from "./navigation.ts";

export interface ProjectFrameProps
  extends
    Pick<InjectFace<ShellInjected>, "actions" | "useShell" | "useViews" | "useProject">,
    PropsRenderSlots<"cs.center.view"> {
  projectId: string;
  /** The dsh main session, as the center received it. */
  sessionId: string | undefined;
  /** The slot's workspace hook; its items carry each workspace's session ids. */
  useWorkspaces: <S>(selector: (state: { items: readonly WorkspaceRow[] }) => S) => S;
}

/**
 * The frame of the open project.
 * @param props - the project, the main session and what the shell injects.
 * @returns the page.
 */
export function ProjectFrame({
  projectId,
  sessionId,
  actions,
  useShell,
  useViews,
  useProject,
  useWorkspaces,
  renderSlot,
}: ProjectFrameProps) {
  const projects = useShell((state) => state.projects);
  const chosen = useShell((state) => state.view);
  const viewFields = useShell((state) => state.viewFields);
  const viewRequest = useShell((state) => state.viewRequest);
  const tabs = useViews((views) => views);
  const items = useWorkspaces((state) => state.items);
  const undoable = useProject((feed) => canUndo(feed, projectId));
  const redoable = useProject((feed) => canRedo(feed, projectId));

  const title = projects?.find((project) => project.id === projectId)?.title ?? "";
  const selectedId = tabs.find((tab) => tab.id === chosen)?.id ?? tabs[0]?.id;
  const activeRequest: CenterViewRequest | null = useMemo(
    () =>
      viewRequest !== null && selectedId !== undefined && viewRequest.viewId === selectedId
        ? {
            seq: viewRequest.seq,
            target: viewRequest.target,
            take: () => {
              actions.takeViewRequest(viewRequest.seq);
            },
          }
        : null,
    [viewRequest, selectedId, actions],
  );
  const viewSessionId = useMemo(
    () => sessionOfProject(projects, items, sessionId, projectId),
    [projects, items, sessionId, projectId],
  );
  const stripRef = useRef<HTMLDivElement>(null);

  // The strip scrolls sideways once the views outgrow the top bar; the selected tab stays in it.
  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null || selectedId === undefined) return;
    const tab = Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (element) => element.dataset["csViewTab"] === selectedId,
    );
    if (tab === undefined) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = right - strip.clientWidth;
    }
  }, [selectedId]);

  /** The tab list's keys (WAI-ARIA tabs, selection follows focus): arrows, Home and End. */
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = tabs.findIndex((tab) => tab.id === selectedId);
    const next = nextTabIndex(event.key, index, tabs.length);
    if (next === null) return;
    event.preventDefault();
    const id = tabs[next]?.id;
    if (id === undefined) return;
    actions.selectView(id);
    const target = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
    ).find((element) => element.dataset["csViewTab"] === id);
    target?.focus();
  };

  return (
    <div className={styles.page} data-cs-project-frame={projectId}>
      <div className={styles.topbar}>
        <h1 className={styles.projectTitle} data-cs-project-title="">
          {title}
        </h1>
        {tabs.length >= 2 && (
          <div
            ref={stripRef}
            className={styles.tabs}
            role="tablist"
            aria-label={strings.views}
            data-cs-view-tabs=""
            onKeyDown={onTabKey}
            onWheel={(event) => {
              // A mouse wheel turns the strip sideways; the top bar has nothing to scroll down.
              const strip = event.currentTarget;
              if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.scrollLeft += event.deltaY;
            }}
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={tab.id === selectedId}
                tabIndex={tab.id === selectedId ? 0 : -1}
                className={styles.tab}
                data-cs-view-tab={tab.id}
                onClick={() => {
                  actions.selectView(tab.id);
                }}
              >
                {resolveSlotLabel(tab.label) ?? tab.id}
              </button>
            ))}
          </div>
        )}
        <div className={styles.topbarEnd}>
          <div className={styles.historyMoves}>
            <IconButton
              icon={<UndoIcon />}
              label={strings.undo}
              size="sm"
              disabled={!undoable}
              onClick={actions.undo}
              data-cs-undo=""
            />
            <IconButton
              icon={<RedoIcon />}
              label={strings.redo}
              size="sm"
              disabled={!redoable}
              onClick={actions.redo}
              data-cs-redo=""
            />
          </div>
          <Button variant="outline" size="sm" onClick={actions.showChat} data-cs-open-chat="">
            {strings.openChat}
          </Button>
        </div>
      </div>
      <div className={styles.viewArea}>
        {selectedId === undefined ? (
          <div className={styles.empty} data-cs-no-views="">
            <p className={styles.emptyTitle}>{strings.noViews}</p>
            <p className={styles.note}>{strings.noViewsHint}</p>
          </div>
        ) : (
          renderSlot(
            CENTER_VIEW_SLOT,
            {
              projectId,
              sessionId: viewSessionId,
              request: activeRequest,
              viewFields,
              setViewFields: actions.setViewFields,
            },
            { only: selectedId },
          )
        )}
      </div>
    </div>
  );
}
