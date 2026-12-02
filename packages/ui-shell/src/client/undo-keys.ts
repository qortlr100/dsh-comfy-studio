// Page-wide Ctrl+Z / Cmd+Z undo and Ctrl+Shift+Z / Cmd+Shift+Z redo listener for the open
// project, guarded against editable elements, open modals/menus, expanded mobile drawers, and dsh's
// own center panels.

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"]';

const BLOCKING_OVERLAY_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"], dialog[open], [role="menu"], [data-sidebar-drawer]:not([data-sidebar-collapsed])';

/** Minimal DOM element surface needed for target/activeElement checks (friendly to Node unit tests). */
export interface UndoKeyElement {
  closest?(selector: string): unknown;
  isContentEditable?: boolean;
}

/** Minimal key event surface consumed by {@link handleUndoKeyEvent}. */
export interface UndoKeyEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  preventDefault(): void;
}

/** Minimal document surface consumed by {@link installUndoKeys}. */
export interface UndoKeyDocument {
  readonly activeElement?: unknown;
  querySelector(selector: string): unknown;
  addEventListener(type: "keydown", listener: (event: UndoKeyEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: UndoKeyEvent) => void): void;
}

/** What the global shortcut needs from the shell. */
export interface UndoKeyDeps {
  hasOpenProject(this: void): boolean;
  isDshPageActive(this: void): boolean;
  undo(this: void): void;
  redo(this: void): void;
}

function isEditableElement(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  if (Reflect.get(node, "isContentEditable") === true) return true;
  const closest = Reflect.get(node, "closest");
  if (typeof closest !== "function") return false;
  return Reflect.apply(closest, node, [EDITABLE_SELECTOR]) !== null;
}

function hasBlockingOverlay(doc: Pick<UndoKeyDocument, "querySelector">): boolean {
  return doc.querySelector(BLOCKING_OVERLAY_SELECTOR) !== null;
}

/**
 * Evaluate one `keydown` event for global undo/redo.
 * @returns `true` when `undo` or `redo` was invoked and default behaviour prevented.
 */
export function handleUndoKeyEvent(
  event: UndoKeyEvent,
  doc: Pick<UndoKeyDocument, "activeElement" | "querySelector">,
  deps: UndoKeyDeps,
): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return false;
  if (typeof event.key !== "string" || event.key.toLowerCase() !== "z") return false;
  if (!deps.hasOpenProject() || deps.isDshPageActive()) return false;
  if (isEditableElement(event.target) || isEditableElement(doc.activeElement)) return false;
  if (hasBlockingOverlay(doc)) return false;
  event.preventDefault();
  if (event.shiftKey) deps.redo();
  else deps.undo();
  return true;
}

/**
 * Attach the global undo/redo keyboard handler to `doc` and return an unsubscriber.
 */
export function installUndoKeys(doc: UndoKeyDocument, deps: UndoKeyDeps): () => void {
  const onKeyDown = (event: UndoKeyEvent): void => {
    handleUndoKeyEvent(event, doc, deps);
  };
  doc.addEventListener("keydown", onKeyDown);
  return () => {
    doc.removeEventListener("keydown", onKeyDown);
  };
}
