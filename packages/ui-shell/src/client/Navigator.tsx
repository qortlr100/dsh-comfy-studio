// The left navigator: home, the search box, then every project with its chat sessions. Replaces
// dsh's workspace browser (`sidebar.workspaces`). Behaviour follows docs/archive/PLAN_3-0.md
// "만들 것" and docs/archive/PLAN_3-6.md (state dots, proposal counts, search, a chat's rename and archive).

import {
  Button,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Input,
  Menu,
  Modal,
  StateDot,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { ConfirmDialog } from "@cs/ui-kit";
import { GENERAL_PRESET } from "@cs/roles/types";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { SearchControls, ShellActions, ShellInjected } from "./contract.ts";
import styles from "./Navigator.module.css";
import type { NavDot, SessionStatusFacts } from "./navigation.ts";
import {
  pendingProposalCounts,
  presetOfProjection,
  projectDot,
  projectSessions,
  sessionDot,
  visibleSessions,
} from "./navigation.ts";
import { SEARCH_MAX_LENGTH, mergeSearchResults } from "./search.ts";
import { strings } from "./strings.ts";

type NavigatorProps = PropsRuntime<"sidebar.workspaces"> & InjectFace<ShellInjected>;

type ProjectBlockProps = {
  project: { id: string; title: string };
  open: boolean;
  actions: ShellActions;
  currentSessionId: string | undefined;
} & Pick<NavigatorProps, "useWorkspaces" | "useSessions" | "useSessionStatus" | "useProject">;

const DOT_LABELS: Readonly<Record<NavDot, string>> = {
  warning: strings.dotWarning,
  ongoing: strings.dotOngoing,
  done: strings.dotDone,
};

/**
 * A state dot with its words for screen readers and the pointer. `done` comes from dsh's
 * `completionUnread`, which dsh keeps in the browser's memory only: it is gone after a reload.
 */
function DotMark(props: { dot: NavDot | null; handle: "project" | "session" }): JSX.Element | null {
  const { dot, handle } = props;
  if (dot === null) return null;
  return (
    <span
      className={styles.dot}
      role="img"
      aria-label={DOT_LABELS[dot]}
      title={DOT_LABELS[dot]}
      data-cs-project-dot={handle === "project" ? dot : undefined}
      data-cs-session-dot={handle === "session" ? dot : undefined}
    >
      <StateDot state={dot} />
    </span>
  );
}

/** Close an open menu on Escape and on a press outside the returned wrapper element. */
function useDismiss(open: boolean, setOpen: (open: boolean) => void): RefObject<HTMLSpanElement> {
  const wrapRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && wrapRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, setOpen]);
  return wrapRef;
}

/**
 * The menu next to a project's "새 채팅" button: one item per agent preset of ours the host has.
 * Hidden unless the host has another preset besides the general one.
 */
function NewChatMenu(props: { presets: readonly string[]; onPick: (presetId: string) => void }) {
  const { presets, onPick } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useDismiss(open, setOpen);
  if (presets.every((id) => id === GENERAL_PRESET)) return null;
  return (
    <span ref={wrapRef}>
      <button
        type="button"
        className={`${styles.iconButton} ${styles.trailing}`}
        data-cs-new-chat-menu=""
        aria-label={strings.newChatMenu}
        title={strings.newChatMenu}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconChevronDownOutlineRegular size={14} />
      </button>
      {open && (
        <div className={`${styles.menu} ${styles.presetMenu}`} role="menu">
          {presets.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              className={`${styles.menuItem} ${styles.presetItem}`}
              data-cs-new-chat-preset={id}
              onClick={() => {
                setOpen(false);
                onPick(id);
              }}
            >
              <span>{strings.presetNames[id] ?? id}</span>
              {strings.presetDescriptions[id] !== undefined && (
                <span className={styles.presetNote}>{strings.presetDescriptions[id]}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** The "⋯" menu of a project row: closes on Escape and on a press outside it. */
function ProjectMenu(props: { onRename: () => void; onRemove: () => void }): JSX.Element {
  const { onRename, onRemove } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useDismiss(open, setOpen);

  return (
    <span ref={wrapRef}>
      <button
        type="button"
        className={`${styles.iconButton} ${styles.trailing}`}
        data-cs-project-menu=""
        aria-label={strings.projectMenu}
        title={strings.projectMenu}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconEllipsisOutlineRegular size={16} />
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          <button
            type="button"
            role="menuitem"
            className={styles.menuItem}
            data-cs-action="rename"
            onClick={() => {
              setOpen(false);
              onRename();
            }}
          >
            {strings.rename}
          </button>
          <button
            type="button"
            role="menuitem"
            className={`${styles.menuItem} ${styles.danger}`}
            data-cs-action="remove"
            onClick={() => {
              setOpen(false);
              onRemove();
            }}
          >
            {strings.removeProject}
          </button>
        </div>
      )}
    </span>
  );
}

/**
 * The "⋯" menu of a chat row, dsh's `Menu`. It renders into the page body (`portal`), so the
 * sidebar's scroller cannot clip it.
 */
function SessionMenu(props: { onRename: () => void; onArchive: () => void }): JSX.Element {
  const { onRename, onArchive } = props;
  const [open, setOpen] = useState(false);
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      portal
      autoFocus
      items={[
        { id: "rename", label: strings.rename },
        { id: "archive", label: strings.archiveSession },
      ]}
      onSelect={(id) => {
        setOpen(false);
        if (id === "rename") onRename();
        else if (id === "archive") onArchive();
      }}
      anchor={
        <button
          type="button"
          className={`${styles.iconButton} ${styles.trailing}`}
          data-cs-session-menu=""
          aria-label={strings.sessionMenu}
          title={strings.sessionMenu}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <IconEllipsisOutlineRegular size={14} />
        </button>
      }
    />
  );
}

/** The inline title editor: Enter or blur saves, Escape cancels. */
function RenameField(props: {
  title: string;
  label: string;
  handle: "project" | "session";
  onSave: (value: string) => void;
  onDone: () => void;
}): JSX.Element {
  const { title, label, handle, onSave, onDone } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (save: boolean, value: string): void => {
    if (settled.current) return;
    settled.current = true;
    if (save) onSave(value);
    onDone();
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className={styles.renameInput}
      data-cs-rename={handle === "project" ? "" : undefined}
      data-cs-session-rename={handle === "session" ? "" : undefined}
      aria-label={label}
      defaultValue={title}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(true, event.currentTarget.value);
        else if (event.key === "Escape") finish(false, "");
      }}
      onBlur={(event) => finish(true, event.currentTarget.value)}
    />
  );
}

/** dsh's session status snapshot, as the slot's `useSessionStatus` hands it to a selector. */
type StatusSnapshot = Parameters<Parameters<NavigatorProps["useSessionStatus"]>[0]>[0];

/** A chat row's dot. */
function SessionDot(props: {
  useSessionStatus: NavigatorProps["useSessionStatus"];
  statusOf: (statuses: StatusSnapshot) => SessionStatusFacts | undefined;
  running: boolean;
}): JSX.Element | null {
  const { useSessionStatus, statusOf, running } = props;
  const dot = useSessionStatus((statuses) => sessionDot(statusOf(statuses), running));
  return <DotMark dot={dot} handle="session" />;
}

/** The chat sessions of one project. Mounted only while the project is expanded. */
function SessionRows(props: ProjectBlockProps): JSX.Element {
  const {
    project,
    open,
    actions,
    currentSessionId,
    useWorkspaces,
    useSessions,
    useSessionStatus,
    useProject,
  } = props;
  const workspace = useWorkspaces((state) =>
    state.items.find((item) => item.workspaceId === project.id),
  );
  const archived = useWorkspaces((state) => state.archivedSessionIds);
  const byId = useSessions((state) => state.byId);
  const rows = useMemo(
    () => visibleSessions(projectSessions(workspace, byId, archived), currentSessionId),
    [workspace, byId, archived, currentSessionId],
  );
  // The open project's proposals; the feed holds no other project's.
  const proposals = useProject((feed) =>
    feed.projectId === project.id ? feed.state?.components.proj.proposals : undefined,
  );
  const counts = useMemo(() => pendingProposalCounts(proposals), [proposals]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; title: string } | null>(null);
  const [stopping, setStopping] = useState(false);

  // `archiveSession` never rejects: a failure is in the toast already.
  const archive = async (id: string, title: string): Promise<void> => {
    const outcome = await actions.archiveSession(id);
    if (outcome === "active") setConfirming({ id, title });
  };
  const stopAndArchive = async (id: string): Promise<void> => {
    setStopping(true);
    await actions.archiveSession(id, { stopActivity: true });
    setStopping(false);
    setConfirming(null);
  };

  return (
    <div className={styles.sessions}>
      {rows.map((row) => {
        const active = open && row.id === currentSessionId;
        const title = row.blank ? strings.newChat : row.displayTitle;
        const count = counts.get(row.id) ?? 0;
        const preset = presetOfProjection(row.projectionValues);
        const presetName =
          preset === undefined || preset === GENERAL_PRESET
            ? undefined
            : strings.presetNames[preset];
        return (
          <div
            key={row.id}
            className={styles.sessionRow}
            data-cs-session-row={row.id}
            data-active={active ? "" : undefined}
          >
            {renaming === row.id ? (
              <RenameField
                title={row.displayTitle}
                label={strings.renameSessionLabel}
                handle="session"
                onSave={(value) => {
                  if (value.trim() !== row.displayTitle) actions.renameSession(row.id, value);
                }}
                onDone={() => setRenaming(null)}
              />
            ) : (
              <button
                type="button"
                className={styles.session}
                data-cs-session={row.id}
                data-active={active ? "" : undefined}
                title={title}
                onClick={() => {
                  if (open) actions.openSession(row.id);
                  else actions.openProject(project.id, row.id);
                }}
              >
                {title}
              </button>
            )}
            {presetName !== undefined && (
              <span className={styles.presetTag} data-cs-session-preset={preset} title={presetName}>
                {presetName}
              </span>
            )}
            {count > 0 && (
              <span
                className={styles.count}
                data-cs-session-proposals={count}
                aria-label={strings.pendingProposals(count)}
                title={strings.pendingProposals(count)}
              >
                {count}
              </span>
            )}
            <SessionDot
              useSessionStatus={useSessionStatus}
              statusOf={(statuses) => statuses.get(row.id)}
              running={row.running}
            />
            {!row.blank && renaming !== row.id && (
              <SessionMenu
                onRename={() => setRenaming(row.id)}
                onArchive={() => void archive(row.id, title)}
              />
            )}
          </div>
        );
      })}
      <ConfirmDialog
        open={confirming !== null}
        title={strings.archiveActiveTitle}
        description={confirming === null ? undefined : strings.archiveActiveBody(confirming.title)}
        confirmLabel={strings.archiveStop}
        cancelLabel={strings.cancel}
        danger
        busy={stopping}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (confirming !== null) void stopAndArchive(confirming.id);
        }}
      />
    </div>
  );
}

/** A project row's dot: the most urgent among its chats. */
function ProjectDot(
  props: { projectId: string } & Pick<
    ProjectBlockProps,
    "useWorkspaces" | "useSessions" | "useSessionStatus"
  >,
): JSX.Element | null {
  const { projectId, useWorkspaces, useSessions, useSessionStatus } = props;
  const sessionIds = useWorkspaces(
    (state) => state.items.find((item) => item.workspaceId === projectId)?.sessionIds,
  );
  const archived = useWorkspaces((state) => state.archivedSessionIds);
  const byId = useSessions((state) => state.byId);
  const dot = useSessionStatus((statuses) =>
    projectDot(
      sessionIds ?? [],
      archived,
      (id) => statuses.get(id),
      (id) => byId[id]?.running,
    ),
  );
  return <DotMark dot={dot} handle="project" />;
}

/** One project: its row, its menu, its rename field, its removal dialog and its chat list. */
function ProjectBlock(props: ProjectBlockProps): JSX.Element {
  const { project, open, actions } = props;
  // The user's own fold of the chat list, remembered with the `open` it was chosen under.
  // Opening or leaving the project makes it stale, so an opened project always shows its chats.
  const [fold, setFold] = useState<{ open: boolean; folded: boolean } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [presets, setPresets] = useState<readonly string[]>([]);
  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      const ids = await actions.presets();
      if (live) setPresets(ids);
    };
    void read();
    return () => {
      live = false;
    };
  }, [actions]);
  const showChats = fold !== null && fold.open === open ? !fold.folded : open;

  return (
    <div
      className={styles.project}
      data-cs-project={project.id}
      data-active={open ? "" : undefined}
    >
      <div className={styles.projectRow}>
        <button
          type="button"
          className={`${styles.iconButton} ${styles.caret}`}
          data-cs-chats-toggle=""
          aria-expanded={showChats}
          aria-label={showChats ? strings.hideChats : strings.showChats}
          title={showChats ? strings.hideChats : strings.showChats}
          onClick={() => setFold({ open, folded: showChats })}
        >
          {showChats ? (
            <IconChevronDownOutlineRegular size={14} />
          ) : (
            <IconChevronRightOutlineRegular size={14} />
          )}
        </button>
        {renaming ? (
          <RenameField
            title={project.title}
            label={strings.renameProjectLabel}
            handle="project"
            onSave={(value) => actions.renameProject(project.id, value)}
            onDone={() => setRenaming(false)}
          />
        ) : (
          <button
            type="button"
            className={styles.title}
            data-cs-project-open=""
            title={project.title}
            onClick={() => actions.openProject(project.id)}
          >
            {project.title}
          </button>
        )}
        <ProjectDot
          projectId={project.id}
          useWorkspaces={props.useWorkspaces}
          useSessions={props.useSessions}
          useSessionStatus={props.useSessionStatus}
        />
        <ProjectMenu onRename={() => setRenaming(true)} onRemove={() => setConfirming(true)} />
        <button
          type="button"
          className={`${styles.iconButton} ${styles.trailing}`}
          data-cs-new-chat=""
          aria-label={strings.newChat}
          title={strings.newChat}
          onClick={() => actions.newChat(project.id)}
        >
          <IconPlusOutlineRegular size={16} />
        </button>
        <NewChatMenu presets={presets} onPick={(id) => actions.newChat(project.id, id)} />
      </div>
      {showChats && <SessionRows {...props} />}
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title={strings.removeConfirmTitle}
        closeLabel={strings.cancel}
        footer={
          <div className={styles.confirmFooter}>
            <Button
              variant="outline"
              size="sm"
              data-cs-confirm-cancel=""
              data-modal-autofocus=""
              onClick={() => setConfirming(false)}
            >
              {strings.cancel}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-cs-confirm-remove=""
              onClick={() => {
                setConfirming(false);
                actions.removeProject(project.id);
              }}
            >
              {strings.remove}
            </Button>
          </div>
        }
      >
        <p className={styles.confirmBody}>{strings.removeConfirmBody(project.title)}</p>
      </Modal>
    </div>
  );
}

/** The search box: Escape or the clear button empties it and the list comes back. */
function SearchBox(props: {
  search: SearchControls;
  useSearch: NavigatorProps["useSearch"];
}): JSX.Element {
  const { search, useSearch } = props;
  const text = useSearch((state) => state.text);
  return (
    <div className={styles.searchRow}>
      <Input
        className={styles.search}
        icon={<IconSearchOutlineRegular size={14} />}
        type="text"
        data-cs-nav-search=""
        aria-label={strings.searchLabel}
        placeholder={strings.searchPlaceholder}
        maxLength={SEARCH_MAX_LENGTH}
        value={text}
        onChange={(event) => search.setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") search.setText("");
        }}
      />
      {text !== "" && (
        <button
          type="button"
          className={`${styles.iconButton} ${styles.searchClear}`}
          data-cs-nav-search-clear=""
          aria-label={strings.searchClear}
          title={strings.searchClear}
          onClick={() => search.setText("")}
        >
          <IconCloseOutlineRegular size={12} />
        </button>
      )}
    </div>
  );
}

/** What the box found: projects and chats by title, then chats by their messages. */
function SearchResults(
  props: {
    projects: readonly { id: string; title: string }[] | null;
    openProjectId: string | null;
    actions: ShellActions;
    search: SearchControls;
  } & Pick<NavigatorProps, "useSearch" | "useWorkspaces" | "useSessions">,
): JSX.Element {
  const { projects, openProjectId, actions, search, useSearch, useWorkspaces, useSessions } = props;
  const query = useSearch((state) => state.query);
  const content = useSearch((state) => state.content);
  const hits = useSearch((state) => state.hits);
  const hasMore = useSearch((state) => state.hasMore);
  const items = useWorkspaces((state) => state.items);
  const archived = useWorkspaces((state) => state.archivedSessionIds);
  const byId = useSessions((state) => state.byId);
  const results = useMemo(
    () =>
      mergeSearchResults({ query, projects, workspaces: items, sessions: byId, archived, hits }),
    [query, projects, items, byId, archived, hits],
  );
  const none = results.projects.length === 0 && results.sessions.length === 0;

  return (
    <div className={styles.results} data-cs-nav-results="">
      {results.projects.length > 0 && <div className={styles.label}>{strings.searchProjects}</div>}
      {results.projects.map((project) => (
        <button
          key={project.id}
          type="button"
          className={styles.hit}
          data-cs-nav-hit-project={project.id}
          onClick={() => {
            search.setText("");
            actions.openProject(project.id);
          }}
        >
          <span className={styles.hitTitle}>{project.title}</span>
        </button>
      ))}
      {results.sessions.length > 0 && <div className={styles.label}>{strings.searchChats}</div>}
      {results.sessions.map((hit) => (
        <button
          key={hit.id}
          type="button"
          className={styles.hit}
          data-cs-nav-hit={hit.id}
          onClick={() => {
            search.setText("");
            if (hit.projectId === openProjectId) actions.openSession(hit.id);
            else actions.openProject(hit.projectId, hit.id);
          }}
        >
          <span className={styles.hitTitle}>{hit.title}</span>
          <span className={styles.hitProject}>{hit.projectTitle}</span>
          {hit.snippet !== undefined && (
            <span className={styles.hitSnippet} data-cs-nav-hit-snippet="">
              {hit.snippet}
            </span>
          )}
        </button>
      ))}
      {content === "pending" && <div className={styles.note}>{strings.searchPending}</div>}
      {content === "unavailable" && (
        <div className={styles.note} data-cs-nav-search-unavailable="">
          {strings.searchUnavailable}
        </div>
      )}
      {content !== "pending" && none && (
        <div className={styles.note} data-cs-nav-search-empty="">
          {strings.searchNoMatches}
        </div>
      )}
      {hasMore && <div className={styles.note}>{strings.searchHasMore}</div>}
    </div>
  );
}

/** The navigator. Renders nothing in the collapsed rail. */
export function Navigator({
  wide,
  actions,
  search,
  useShell,
  useSearch,
  useProject,
  useWorkspaces,
  useSessions,
  useSessionStatus,
  usePanelInfo,
}: NavigatorProps): JSX.Element | null {
  const projects = useShell((state) => state.projects);
  const projectId = useShell((state) => state.projectId);
  const sessionId = useShell((state) => state.sessionId);
  const searching = useSearch((state) => state.query !== "");
  const activePanelId = usePanelInfo((info) => info.activePanelId);
  const sorted = useMemo(
    () => projects?.toSorted((a, b) => b.created_at.localeCompare(a.created_at)) ?? null,
    [projects],
  );

  if (!wide) return null;
  const homeActive = projectId === null && activePanelId === null;

  return (
    <nav className={styles.root} data-cs-navigator="">
      <button
        type="button"
        className={styles.homeRow}
        data-cs-nav-home=""
        data-active={homeActive ? "" : undefined}
        aria-current={homeActive ? "page" : undefined}
        onClick={actions.goHome}
      >
        {strings.home}
      </button>
      <div className={styles.label}>{strings.projects}</div>
      <SearchBox search={search} useSearch={useSearch} />
      {searching ? (
        <SearchResults
          projects={sorted}
          openProjectId={projectId}
          actions={actions}
          search={search}
          useSearch={useSearch}
          useWorkspaces={useWorkspaces}
          useSessions={useSessions}
        />
      ) : (
        <>
          {sorted === null && <div className={styles.note}>{strings.loadingProjects}</div>}
          {sorted?.length === 0 && (
            <div className={styles.note} data-cs-nav-empty="">
              {strings.noProjects}
            </div>
          )}
          {sorted?.map((project) => (
            <ProjectBlock
              key={project.id}
              project={project}
              open={project.id === projectId}
              actions={actions}
              currentSessionId={sessionId}
              useWorkspaces={useWorkspaces}
              useSessions={useSessions}
              useSessionStatus={useSessionStatus}
              useProject={useProject}
            />
          ))}
        </>
      )}
    </nav>
  );
}
