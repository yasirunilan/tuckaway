/**
 * The first `max` UTF-16 units of `text`, or one fewer when the cut would
 * land inside a surrogate pair. A plain `slice` can leave half of an emoji at
 * the end; Postgres rejects such text and a provider may too.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}
