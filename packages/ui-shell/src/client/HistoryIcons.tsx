// The undo and redo glyphs of the project frame. dsh's icon set has none, so they are drawn
// here in its manner: 16px, a one-pixel stroke in the current text colour.

/** A hooked arrow bending back to the left. */
export function UndoIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.5 3.5 2.5 6.5l3 3M2.5 6.5h7a4 4 0 0 1 0 8h-3"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A hooked arrow bending on to the right. */
export function RedoIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10.5 3.5l3 3-3 3M13.5 6.5h-7a4 4 0 0 0 0 8h3"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
