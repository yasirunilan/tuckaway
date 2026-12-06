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

/** How many bytes one code point takes in UTF-8. Half of a surrogate pair is sent as U+FFFD, three bytes. */
const utf8Bytes = (codePoint: number) => (codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4);

/** The length of `text` in UTF-8 bytes. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) bytes += utf8Bytes(character.codePointAt(0)!);
  return bytes;
}

/**
 * The longest start of `text` that is at most `maxBytes` long in UTF-8. The
 * cut falls between characters, never inside one.
 */
export function cutToBytes(text: string, maxBytes: number): string {
  // One UTF-16 unit is never more than three bytes.
  if (text.length * 3 <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    bytes += utf8Bytes(character.codePointAt(0)!);
    if (bytes > maxBytes) break;
    end += character.length;
  }
  return text.slice(0, end);
}
