// Compact right-sidebar asset pool tab: 2-column draggable grid; clicking opens the asset
// detail in the center gallery view (`csShell.openView`). Uses distinct `data-cs-right-assets*`
// markers so center gallery selectors never collide.

import { useMemo, useState } from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type { Observable, ProjectFeed } from "@cs/ui-shell/service";
import { EmptyState, MediaThumb, Select, Spinner } from "@cs/ui-kit";
import type { SelectOption } from "@cs/ui-kit";
import type { KindFilter } from "./contract.ts";
import { CS_ASSET_DRAG_MIME, CS_ASSET_KIND_DRAG_MIME, FOLDER_ALL } from "./ids.ts";
import { applyFilter, foldersOf, itemsOf } from "./model.ts";
import styles from "./RightAssetsTab.module.css";
import { strings } from "./strings.ts";

export interface RightAssetsInjected {
  openDetail(this: void, assetId: string): void;
  hooks: {
    project: Observable<ProjectFeed>;
  };
}

export type RightAssetsTabProps = PropsRuntime<"sidebar.right.pane.tab"> &
  InjectFace<RightAssetsInjected>;

const KIND_OPTIONS: readonly SelectOption<KindFilter>[] = [
  { value: "all", label: strings.toolbar.kindAll },
  { value: "image", label: strings.toolbar.kindImage },
  { value: "video", label: strings.toolbar.kindVideo },
  { value: "audio", label: strings.toolbar.kindAudio },
  { value: "file", label: strings.toolbar.kindFile },
];

/**
 * Draw the compact right-sidebar asset library for the currently open project.
 */
export function RightAssetsTab({ sessionId, useProject, openDetail }: RightAssetsTabProps) {
  const feed = useProject((value) => value);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");

  const activeSeat = feed.projectId !== null && feed.sessionId === sessionId;
  const projectId = feed.projectId;
  const state = activeSeat ? feed.state : null;
  const items = useMemo(() => itemsOf(state), [state]);
  const folders = useMemo(() => foldersOf(state), [state]);
  const visible = useMemo(
    () =>
      applyFilter(
        items,
        { review: "all", folder: FOLDER_ALL, kind, query, tag: null, sort: "newest" },
        folders,
      ),
    [items, kind, query, folders],
  );

  if (!activeSeat || projectId === null) {
    return <div className={styles.root} hidden />;
  }

  let body;
  if (state === null) {
    body =
      feed.phase === "failed" ? (
        <EmptyState
          variant="inline"
          title={strings.rightTab.failed}
          description={feed.error ?? undefined}
        />
      ) : (
        <div className={styles.centered}>
          <Spinner size={20} label={strings.rightTab.loading} />
        </div>
      );
  } else if (items.length === 0) {
    body = <EmptyState variant="inline" title={strings.rightTab.emptyTitle} />;
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        variant="inline"
        title={strings.rightTab.emptyFiltered}
        action={
          <Button
            size="sm"
            variant="outline"
            data-cs-right-assets-clear=""
            onClick={() => {
              setQuery("");
              setKind("all");
            }}
          >
            {strings.rightTab.clearFilter}
          </Button>
        }
      />
    );
  } else {
    body = (
      <div className={styles.grid} data-cs-right-assets-grid="">
        {visible.map((item) => (
          <button
            key={item.id}
            type="button"
            className={styles.tile}
            draggable
            data-cs-right-asset={item.id}
            aria-label={strings.rightTab.openDetail(item.name)}
            onDragStart={(event) => {
              event.dataTransfer.setData(CS_ASSET_DRAG_MIME, item.id);
              event.dataTransfer.setData(CS_ASSET_KIND_DRAG_MIME, item.kind);
              event.dataTransfer.setData("text/plain", item.name);
              event.dataTransfer.effectAllowed = "copyMove";
            }}
            onClick={() => {
              openDetail(item.id);
            }}
          >
            <MediaThumb
              ratio={1}
              fit="cover"
              kind={item.kind}
              src={item.thumbUrl ?? (item.kind === "image" ? item.url : null)}
              alt={item.name}
              durationSec={item.durationSec}
            />
            <span className={styles.name} title={item.name}>
              {item.name}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className={styles.root} data-cs-right-assets={projectId}>
      <div className={styles.bar}>
        <div className={styles.search}>
          <Input
            className={styles.searchInput}
            type="text"
            aria-label={strings.rightTab.searchLabel}
            placeholder={strings.rightTab.searchPlaceholder}
            value={query}
            data-cs-right-assets-search=""
            onChange={(event) => {
              setQuery(event.currentTarget.value);
            }}
          />
        </div>
        <Select
          size="sm"
          value={kind}
          options={KIND_OPTIONS}
          aria-label={strings.rightTab.kindLabel}
          data-cs-right-assets-kind=""
          onChange={setKind}
        />
      </div>
      <div className={styles.scroll}>{body}</div>
    </div>
  );
}
