// Browser-safe citation formatter matching `@cs/project/grammar` without importing host-side
// `@deepseek-ai/dsh-brand` (blocked from browser bundles by scripts/build-client.ts).

function encodeId(id: string): string {
  return encodeURIComponent(id).replaceAll("(", "%28").replaceAll(")", "%29");
}

/**
 * Format a `cs:` citation URI (`cs:<kind>/<encoded-id>`).
 */
export function citationUri(kind: string, id: string): string {
  return `cs:${kind}/${encodeId(id)}`;
}

/**
 * Format one markdown citation `@[label](cs:<kind>/<id>)`, matching `@cs/project/grammar`.
 */
export function formatCitation(label: string, kind: string, id: string): string {
  const written = (label === "" ? id : label).replaceAll("]", "").replaceAll(/\r\n|\r|\n/gu, " ");
  return `@[${written}](${citationUri(kind, id)})`;
}
