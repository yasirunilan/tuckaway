/**
 * The first `max` UTF-16 units of `text`, or one fewer when the cut would
 * land inside a surrogate pair. A plain `slice` can leave half of an emoji at
 * the end; Postgres rejects such text and a provider may too.
 */
// Characters that show nothing: controls, format characters (zero-width
// space and joiners, direction marks, the byte-order mark), unassigned and
// private-use code points, every kind of space and line separator, combining
// marks with nothing to sit on, and the few letters that are drawn blank
// (Hangul fillers, the empty braille cell).
const VISIBLE = /[^\p{C}\p{Z}\p{M}\s\u115F\u1160\u3164\uFFA0\u2800]/u;

/** Whether a reader would see anything of `text`. */
export function hasVisibleCharacter(text: string): boolean {
  return VISIBLE.test(text);
}

export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}
