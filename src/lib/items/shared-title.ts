import { BLANK, JOINERS, REFUSED, within } from "@/lib/plain-text";

import { isPlainTitle, normalizeTitle, TITLE_MAX } from "./corrections";
import type { ItemKind, ItemStatus } from "./summary";
import { safeHttpUrl } from "./url";

// The title another app sends with a shared link (USE-209, decision 190,
// threat 273). Chrome sends the page's title, which a link keeps for one
// use: its title while its page can't be read, or isn't to be read (USE-261),
// and it has no title of its own. Any app on the phone can send any title, so
// it is untrusted (rule 4).
//
// One cleaning, used by the share page before it sends the title and by the
// capture endpoint before it seals it, so nothing here may import server
// code. What it keeps passes the owner's own title rule (`isPlainTitle`,
// threat 162): it can't hide, reorder or imitate the text around it. A
// title is cleaned, never refused: a title that cleans to nothing is simply
// not kept, and never costs a save.

/** The most characters a kept title has, counted by code point: an owner's title's limit. */
export const SHARED_TITLE_MAX = TITLE_MAX;

/** Not a control, a blank or a joiner (src/lib/plain-text.ts). `undefined` is the place before the start or after the end. */
const visible = (point: number | undefined) => point !== undefined && !within(REFUSED, point) && !within(BLANK, point) && !within(JOINERS, point);

const pointOf = (character: string) => character.codePointAt(0) ?? 0;

/** Ignoring case, the scheme, a leading `www.` and a trailing `/`. */
const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");

/** The text with its percent escapes decoded by `decode`, or null when they don't decode. */
function decoded(text: string, decode: (text: string) => string): string | null {
  try {
    return decode(text);
  } catch {
    return null;
  }
}

/**
 * Whether a title says nothing but an address: it starts with `http://` or
 * `https://`, or it is the saved link or the link's host, as saved or with
 * its escapes decoded. Such a title would only repeat the address the row
 * shows anyway, or name another one.
 */
function isOnlyAddress(title: string, link: string): boolean {
  if (/^https?:\/\//i.test(title)) return true;
  const host = safeHttpUrl(link)?.hostname ?? null;
  const forms = [link, decoded(link, decodeURI), decoded(link, decodeURIComponent), host].filter((form): form is string => form !== null && form !== "");
  const said = bare(title);
  return forms.some((form) => bare(form) === said);
}

/**
 * The title as a link keeps it, or null when it keeps none. `link` is the
 * saved address, as the capture endpoint stores it.
 *
 * 1. Text that isn't well-formed is no title.
 * 2. NFC, and each run of line breaks and tabs one space, as an owner's title.
 * 3. Every control and invisible format character is removed (`REFUSED`).
 * 4. A joiner or non-joiner is kept only directly between two visible
 *    characters. NFC again, since a removed character can leave a letter
 *    and its accent side by side. Each run of white space becomes one
 *    space, and the ends are trimmed.
 * 5. At most 200 characters, by code point, then the ends trimmed again,
 *    and a joiner the cut left at the end removed.
 * 6. With nothing visible left, or when it is only an address, no title.
 *
 * What is kept is always a plain title (`isPlainTitle`); the last check
 * holds that even if a step above is ever wrong.
 */
export function cleanSharedTitle(sent: string, link: string): string | null {
  if (!sent.isWellFormed()) return null;
  const characters = Array.from(normalizeTitle(sent)).filter((character) => !within(REFUSED, pointOf(character)));
  const points = characters.map(pointOf);
  const joined = characters.filter((_character, at) => !within(JOINERS, points[at]) || (visible(points[at - 1]) && visible(points[at + 1])));
  const spaced = joined.join("").normalize("NFC").replace(/\s+/g, " ").trim();
  const cut = Array.from(spaced).slice(0, SHARED_TITLE_MAX).join("").trim();
  const last = cut.codePointAt(cut.length - 1);
  const title = last !== undefined && within(JOINERS, last) ? cut.slice(0, -1) : cut;
  if (!isPlainTitle(title)) return null;
  return isOnlyAddress(title, link) ? null : title;
}

/** What decides whether a row shows the shared title: the stored values, whether opened or not. */
export type SharedTitleState = {
  kind: ItemKind;
  status: ItemStatus;
  /** Marked "don't analyze" (`items.skip_ai`). */
  skipAi: boolean;
  /** `items.read_failure` (USE-207), any value. */
  readFailure: string | null | undefined;
  /** The reading's title and the owner's, as stored: set or not. */
  titleSealed: unknown;
  ownerTitleSealed: unknown;
};

const isSet = (value: unknown) => value !== null && value !== undefined;

/**
 * Whether the row and the item page show the title the sharing app sent: a
 * link with no title of its own, neither the reading's nor the owner's,
 * whose page couldn't be read, with a stored reason (USE-207), or which is
 * marked "don't analyze" and ready, so its page isn't to be read (USE-261).
 * Then the title is the row's, and its words count in search. A link waiting
 * to be read, the first time or again, shows its address, so a page that can
 * be read never shows the shared title, not even for a minute (USE-209's Done
 * when 3). `search_sealed_items` holds the same rule on the stored values
 * (supabase/migrations/20261223230000_shared_title_not_analyzed.sql), and
 * tests/db/shared-title.test.ts holds the two together. The title is opened
 * only when this is true.
 */
export function showsSharedTitle({ kind, status, skipAi, readFailure, titleSealed, ownerTitleSealed }: SharedTitleState): boolean {
  return kind === "link" && (isSet(readFailure) || (skipAi && status === "ready")) && !isSet(titleSealed) && !isSet(ownerTitleSealed);
}
