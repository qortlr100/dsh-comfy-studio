// The gallery's folder column: the two fixed rows (every asset, the root), the folder tree with
// a menu on each row, and the dialogs that create, rename and delete folders. It draws what it
// is handed; the frame owns the selection and the filter. Test handles: `data-cs-gallery-folders`
// on the column, `data-cs-gallery-folder` on the two fixed rows, the tree's own `data-cs-tree-id`
// on a folder row, `data-cs-gallery-folder-new`, `data-cs-gallery-folder-menu`.

import {
  IconCloseOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
  Menu,
  MenuItemButton,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { ASSET_LIMITS } from "@cs/asset/types";
import type { AssetFolder } from "@cs/asset/types";
import { ConfirmDialog, IconButton, Tree, cx } from "@cs/ui-kit";
import type { TreeNode } from "@cs/ui-kit";
import { useRef, useState } from "react";
import styles from "./FolderPane.module.css";
import { FolderNameDialog } from "./FolderNameDialog.tsx";
import { FOLDER_ALL, FOLDER_ROOT } from "./ids.ts";
import { descendantFolders, folderNodes } from "./model.ts";
import type { Folders } from "./model.ts";
import type { FolderPaneProps } from "./parts.ts";
import { strings } from "./strings.ts";

/** What the folder dialog is doing: making a folder under a parent (null: the root), or renaming one. */
type NameDialog = { kind: "create"; parent: string | null } | { kind: "rename"; id: string };

/**
 * @param folders - the library's folders.
 * @param id - a folder id.
 * @returns the folder, or null when there is none of that id.
 */
function folderById(folders: Folders, id: string): AssetFolder | null {
  return Object.values(folders).find((folder) => String(folder.id) === id) ?? null;
}

/**
 * @param folders - the library's folders.
 * @param id - a folder id.
 * @returns how deep the folder sits: 1 at the root. Safe on a parent cycle.
 */
function depthOf(folders: Folders, id: string): number {
  const seen = new Set<string>();
  let depth = 0;
  let at: string | null = id;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const folder = folderById(folders, at);
    if (folder === null) break;
    depth += 1;
    at = folder.parent === null ? null : String(folder.parent);
  }
  return depth;
}

/**
 * @param folders - the library's folders.
 * @param parent - a folder id, or null for the root.
 * @param except - a folder that does not count (the one being renamed).
 * @returns the names of the folders directly under `parent`.
 */
function siblingNames(folders: Folders, parent: string | null, except: string | null): string[] {
  return Object.values(folders)
    .filter(
      (folder) =>
        (folder.parent === null ? null : String(folder.parent)) === parent &&
        String(folder.id) !== except,
    )
    .map((folder) => folder.name);
}

interface RowMenuProps {
  node: TreeNode;
  depth: number;
  onCreate: () => void;
  onRename: () => void;
  onDelete: () => void;
}

/** The "⋯" button of a folder row and its menu. */
function RowMenu({ node, depth, onCreate, onRename, onDelete }: RowMenuProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const atMaxDepth = depth >= ASSET_LIMITS.folderDepth;
  const pick = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <Menu
      open={open}
      portal
      compact
      align="end"
      anchorRef={anchorRef}
      onClose={() => {
        setOpen(false);
      }}
      anchor={
        <span ref={anchorRef} className={styles.menuAnchor}>
          <IconButton
            icon={<IconEllipsisOutlineRegular size={16} />}
            label={strings.folders.rowMenu(node.label)}
            size="sm"
            pressed={open}
            data-cs-gallery-folder-menu={node.id}
            onClick={() => {
              setOpen((current) => !current);
            }}
          />
        </span>
      }
    >
      <MenuItemButton
        disabled={atMaxDepth}
        disabledReason={atMaxDepth ? strings.folders.maxDepth : undefined}
        onSelect={pick(onCreate)}
      >
        {strings.folders.createChild}
      </MenuItemButton>
      <MenuItemButton onSelect={pick(onRename)}>{strings.folders.rename}</MenuItemButton>
      <MenuItemButton danger separatorBefore onSelect={pick(onDelete)}>
        {strings.folders.delete}
      </MenuItemButton>
    </Menu>
  );
}

interface FixedRowProps {
  id: string;
  label: string;
  count: number;
  selected: boolean;
  onSelect: () => void;
}

/** One of the two rows above the tree, drawn like a tree row. */
function FixedRow({ id, label, count, selected, onSelect }: FixedRowProps) {
  return (
    <button
      type="button"
      className={cx(styles.fixedRow, selected && styles.fixedSelected)}
      aria-current={selected ? "true" : undefined}
      data-cs-gallery-folder={id}
      onClick={onSelect}
    >
      <span className={styles.fixedLabel}>{label}</span>
      <span className={styles.fixedCount}>{count}</span>
    </button>
  );
}

/**
 * Draw the folder column.
 * @param props - the folders, the counted items, the selection and the folder actions.
 * @returns the column.
 */
export function FolderPane({
  folders,
  items,
  selected,
  onSelect,
  actions,
  onClose,
}: FolderPaneProps) {
  const [dialog, setDialog] = useState<NameDialog | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const nodes = folderNodes(folders, items);
  const rootCount = items.filter((item) => item.folder === null).length;
  const treeSelected = folderById(folders, selected) === null ? null : selected;

  const dialogProps = ((): {
    title: string;
    initialName: string;
    siblings: string[];
    submit: (name: string) => Promise<boolean>;
  } | null => {
    if (dialog === null) return null;
    if (dialog.kind === "create") {
      const parent = dialog.parent === null ? null : folderById(folders, dialog.parent);
      return {
        title:
          parent === null
            ? strings.folders.dialogCreateTitle
            : strings.folders.dialogChildTitle(parent.name),
        initialName: "",
        siblings: siblingNames(folders, dialog.parent, null),
        submit: (name) => actions.createFolder(name, dialog.parent),
      };
    }
    const folder = folderById(folders, dialog.id);
    if (folder === null) return null;
    return {
      title: strings.folders.dialogRenameTitle,
      initialName: folder.name,
      siblings: siblingNames(
        folders,
        folder.parent === null ? null : String(folder.parent),
        dialog.id,
      ),
      submit: (name) => actions.renameFolder(dialog.id, name),
    };
  })();

  const deletingFolder = deleting === null ? null : folderById(folders, deleting);

  const confirmDelete = (): void => {
    if (deleting === null) return;
    const id = deleting;
    setDeleting(null);
    const wasInside = selected !== FOLDER_ALL && descendantFolders(folders, id).has(selected);
    const run = async (): Promise<void> => {
      const done = await actions.deleteFolder(id);
      if (done && wasInside) onSelect(FOLDER_ALL);
    };
    void run();
  };

  return (
    <div className={styles.root} data-cs-gallery-folders="">
      {onClose !== undefined && (
        <div className={styles.header} data-cs-gallery-folders-header="">
          <span className={styles.headerTitle}>{strings.folders.label}</span>
          <IconButton
            icon={<IconCloseOutlineRegular size={16} />}
            label={strings.folders.closePane}
            size="sm"
            data-cs-gallery-folders-close=""
            onClick={onClose}
          />
        </div>
      )}
      <div className={styles.scroll}>
        <div className={styles.fixed}>
          <FixedRow
            id={FOLDER_ALL}
            label={strings.folders.all}
            count={items.length}
            selected={selected === FOLDER_ALL}
            onSelect={() => {
              onSelect(FOLDER_ALL);
            }}
          />
          <FixedRow
            id={FOLDER_ROOT}
            label={strings.folders.root}
            count={rootCount}
            selected={selected === FOLDER_ROOT}
            onSelect={() => {
              onSelect(FOLDER_ROOT);
            }}
          />
        </div>
        <Tree
          nodes={nodes}
          aria-label={strings.folders.label}
          selectedId={treeSelected}
          defaultExpandedIds={nodes.map((node) => node.id)}
          onSelect={onSelect}
          renderActions={(node) => (
            <RowMenu
              node={node}
              depth={depthOf(folders, node.id)}
              onCreate={() => {
                setDialog({ kind: "create", parent: node.id });
              }}
              onRename={() => {
                setDialog({ kind: "rename", id: node.id });
              }}
              onDelete={() => {
                setDeleting(node.id);
              }}
            />
          )}
        />
      </div>
      <div className={styles.footer}>
        <button
          type="button"
          className={styles.newButton}
          data-cs-gallery-folder-new=""
          onClick={() => {
            setDialog({ kind: "create", parent: null });
          }}
        >
          <IconPlusOutlineRegular size={14} />
          <span>{strings.folders.newFolder}</span>
        </button>
      </div>
      {dialogProps !== null && (
        <FolderNameDialog
          key={
            dialog === null
              ? ""
              : dialog.kind === "create"
                ? `c:${String(dialog.parent)}`
                : dialog.id
          }
          title={dialogProps.title}
          initialName={dialogProps.initialName}
          siblingNames={dialogProps.siblings}
          onSubmit={dialogProps.submit}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      <ConfirmDialog
        open={deletingFolder !== null}
        danger
        title={strings.folders.deleteTitle(deletingFolder?.name ?? "")}
        description={strings.folders.deleteDescription}
        confirmLabel={strings.folders.deleteConfirm}
        onConfirm={confirmDelete}
        onCancel={() => {
          setDeleting(null);
        }}
      />
    </div>
  );
}
