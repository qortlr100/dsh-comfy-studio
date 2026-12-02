import { describe, expect, it, vi } from "vitest";
import {
  handleUndoKeyEvent,
  installUndoKeys,
  type UndoKeyDocument,
  type UndoKeyEvent,
} from "./undo-keys.ts";

function fakeEvent(overrides: Partial<UndoKeyEvent> = {}): UndoKeyEvent & { prevented: boolean } {
  const result = {
    key: "z",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: { closest: () => null },
    prevented: false,
    preventDefault() {
      result.prevented = true;
    },
    ...overrides,
  };
  return result;
}

function fakeDoc(
  options: { selectors?: readonly string[]; activeElement?: unknown } = {},
): UndoKeyDocument {
  const matched = new Set(options.selectors ?? []);
  return {
    activeElement: options.activeElement ?? { closest: () => null },
    querySelector: (selector) => {
      for (const item of matched) {
        if (selector.includes(item)) return {};
      }
      return null;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

describe("undo-keys", () => {
  it("invokes undo on Ctrl/Cmd+Z and redo on Ctrl/Cmd+Shift+Z", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    const deps = { hasOpenProject: () => true, isDshPageActive: () => false, undo, redo };

    const ev1 = fakeEvent({ key: "z", ctrlKey: true });
    expect(handleUndoKeyEvent(ev1, fakeDoc(), deps)).toBe(true);
    expect(ev1.prevented).toBe(true);
    expect(undo).toHaveBeenCalledTimes(1);

    const ev2 = fakeEvent({ key: "Z", metaKey: true, ctrlKey: false, shiftKey: true });
    expect(handleUndoKeyEvent(ev2, fakeDoc(), deps)).toBe(true);
    expect(ev2.prevented).toBe(true);
    expect(redo).toHaveBeenCalledTimes(1);
  });

  it("ignores home, dsh pages, modifiers, composing, and defaultPrevented", () => {
    const undo = vi.fn();
    const redo = vi.fn();
    expect(
      handleUndoKeyEvent(fakeEvent(), fakeDoc(), {
        hasOpenProject: () => false,
        isDshPageActive: () => false,
        undo,
        redo,
      }),
    ).toBe(false);
    expect(
      handleUndoKeyEvent(fakeEvent(), fakeDoc(), {
        hasOpenProject: () => true,
        isDshPageActive: () => true,
        undo,
        redo,
      }),
    ).toBe(false);
    for (const bad of [
      fakeEvent({ altKey: true }),
      fakeEvent({ ctrlKey: false, metaKey: false }),
      fakeEvent({ isComposing: true }),
      fakeEvent({ defaultPrevented: true }),
      fakeEvent({ key: "x" }),
    ]) {
      expect(
        handleUndoKeyEvent(bad, fakeDoc(), {
          hasOpenProject: () => true,
          isDshPageActive: () => false,
          undo,
          redo,
        }),
      ).toBe(false);
    }
    expect(undo).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });

  it("ignores editable elements, open modals/menus, and open mobile drawer, but allows collapsed drawer", () => {
    const undo = vi.fn();
    const deps = { hasOpenProject: () => true, isDshPageActive: () => false, undo, redo: vi.fn() };
    const input = { closest: (sel: string) => (sel.includes("input") ? {} : null) };
    const editable = { isContentEditable: true };

    expect(handleUndoKeyEvent(fakeEvent({ target: input }), fakeDoc(), deps)).toBe(false);
    expect(handleUndoKeyEvent(fakeEvent(), fakeDoc({ activeElement: editable }), deps)).toBe(false);
    expect(
      handleUndoKeyEvent(
        fakeEvent(),
        fakeDoc({ selectors: ['[role="dialog"][aria-modal="true"]'] }),
        deps,
      ),
    ).toBe(false);
    expect(handleUndoKeyEvent(fakeEvent(), fakeDoc({ selectors: ['[role="menu"]'] }), deps)).toBe(
      false,
    );
    expect(
      handleUndoKeyEvent(
        fakeEvent(),
        fakeDoc({ selectors: ["[data-sidebar-drawer]:not([data-sidebar-collapsed])"] }),
        deps,
      ),
    ).toBe(false);
    expect(undo).not.toHaveBeenCalled();

    // A collapsed mobile sidebar drawer stays mounted in the DOM without blocking Ctrl+Z.
    const listeners = new Map<string, (e: UndoKeyEvent) => void>();
    const doc: UndoKeyDocument = {
      activeElement: null,
      querySelector: () => null,
      addEventListener: (type, fn) => {
        listeners.set(type, fn);
      },
      removeEventListener: (type) => {
        listeners.delete(type);
      },
    };
    const dispose = installUndoKeys(doc, deps);
    listeners.get("keydown")?.(fakeEvent());
    expect(undo).toHaveBeenCalledTimes(1);
    dispose();
    expect(listeners.size).toBe(0);
  });
});
