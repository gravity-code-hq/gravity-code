/**
 * Escapes path text going into a `file://` URI. Readers treat `%` as an escape, and native file
 * APIs treat `#` and `?` as the start of a fragment or query.
 */
export function escapeFileUriText(text: string): string {
  return text.replace(/[%#?]/g, (character) => encodeURIComponent(character));
}
