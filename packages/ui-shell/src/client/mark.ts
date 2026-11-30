// The product mark (temporary art, decided by the user on 2026-11-28): a rounded square with a
// geometric letter C, drawn as a stroked arc so it needs no font. Brand.tsx draws it in the
// sidebar with dsh's colour tokens; the browser tab shows it as the favicon (chrome.ts), which
// cannot read CSS variables and so gets literal colours.

/** The mark's coordinate box: a 24 by 24 square. */
export const MARK_VIEW_BOX = "0 0 24 24";
/** Corner radius of the square, in mark units. */
export const MARK_RADIUS = 6;
/** The letter C: an arc open to the right. */
export const MARK_LETTER = "M16.2 8.2A5.2 5.2 0 1 0 16.2 15.8";
/** Stroke width of the letter, in mark units. */
export const MARK_STROKE_WIDTH = 2.4;

/**
 * Favicon colours: dsh's light-theme brand colour for the square (`--dsw-static-neutral-bluish-1000`)
 * and its near-white for the letter (`--dsw-static-neutral-bluish-50`). One pair for every
 * browser theme: the light letter reads on any tab strip, the dark square on a light one and
 * against the lighter greys of a dark one.
 */
export const FAVICON_FILL = "#0f1115";
export const FAVICON_LETTER = "#f9fafb";

/** The mark as a standalone SVG document with literal colours. */
export const FAVICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_VIEW_BOX}">` +
  `<rect width="24" height="24" rx="${String(MARK_RADIUS)}" fill="${FAVICON_FILL}"/>` +
  `<path d="${MARK_LETTER}" fill="none" stroke="${FAVICON_LETTER}" ` +
  `stroke-width="${String(MARK_STROKE_WIDTH)}" stroke-linecap="round"/></svg>`;

/** The favicon's `href`: the SVG as a data URL, so the bundle ships no binary file. */
export const FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;
