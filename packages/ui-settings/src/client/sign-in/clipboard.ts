// Copy a short text to the clipboard. The browser offers the clipboard only on a secure page
// (https or localhost), and a studio behind a plain-http address has none: that is a `false`, not an
// error, and the code stays selectable on screen for a manual copy.

/**
 * @param text - what to copy.
 * @returns whether it was copied. Never rejects.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !("clipboard" in navigator)) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
