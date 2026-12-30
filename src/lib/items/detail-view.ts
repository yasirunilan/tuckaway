import type { ItemDetail } from "./detail";
import { offersTryAgain, type ReadFailure } from "./read-failure";
import { itemHeading, type ItemKind } from "./summary";
import { safeHttpUrl } from "./url";

// The words and cuts of the item page, from docs/DESIGN.md "Item detail".
// Everything returned here is drawn as a text node. The one exception is
// `href` of `linkTarget`, which is the only value that may become a link.

/** The note and the read text are collapsed when longer than this many code points. */
export const LONG_TEXT_CODE_POINTS = 1200;
/** A stored address is shortened on screen beyond this many code points. */
export const LONG_ADDRESS_CODE_POINTS = 200;
// "Cut back to the last space when one is near": within this many code points of the cut.
const NEAR = 100;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const KIND_WORD: Record<ItemKind, string> = { link: "Link", image: "Image", note: "Note" };
export const READ_TEXT_LABEL = { link: "Text from the page", image: "Text in the image" } as const;

// The owner's words of 26 December 2026 (USE-172's PR (b)): no time, since a wait can last hours.
export const PENDING_PARAGRAPH = "The summary and tags will show here when it's done. You can close this screen.";
/**
 * Under the heading of an item whose saved content can't be read (USE-136,
 * docs/DESIGN.md "This item can't be read (USE-136)"): what can't be shown,
 * and what can still be done. Never why, and calm: it does not urge Delete.
 */
export const UNREADABLE_PARAGRAPH: Record<ItemKind, string> = {
  link: "The link and any note, title, summary, tags and page text can't be shown. You can still delete it.",
  image: "The image and any note, title, summary, tags and text read from it can't be shown. You can still delete it.",
  note: "The note and any title, summary and tags can't be shown. You can still delete it.",
};
// Says what is missing, never why: no reason is stored, and an item may have
// been marked "don't analyze" when saved or stopped by the setting while it
// waited (USE-54). Nor does it claim nothing was sent (threat 27).
export const NOT_ANALYZED_PARAGRAPH: Record<ItemKind, string> = {
  link: "Not analyzed. There is no summary, tags or page text, and search finds this only by its link and your note.",
  image: "Not analyzed. There is no summary, tags or text from the image, and search finds this only by your note.",
  note: "Not analyzed. There is no summary or tags.",
};

// The failed paragraph (USE-207): that the item is saved and why it wasn't
// read, what is missing, and, when another try can't help, that too. Fixed
// words only: never a status number, a code or anything a site sent
// (threats 30 and 269). Sentence 1 with no value is the words from before
// USE-207, true of a failure on Tuckaway's side and of an older `timeout`; a
// kind with no words of its own for a value has these too.
const FAILED_SAVED: Record<ItemKind, string> = {
  link: "The link is saved, but the page couldn't be read.",
  image: "The image is saved, but it couldn't be read.",
  note: "The note is saved, but it couldn't be read.",
};
const FAILED_BECAUSE: Record<ItemKind, Partial<Record<ReadFailure, string>>> = {
  link: {
    // Neutral: the value also holds answers that aren't a refusal, such as
    // 400, and an older failure that may have been a missing page.
    refused: "The link is saved, but the site didn't give Tuckaway the page.",
    gone: "The link is saved, but the site says the page doesn't exist.",
    unsupported: "The link is saved, but it leads to something Tuckaway can't read, such as a PDF.",
    not_allowed: "The link is saved, but for safety Tuckaway doesn't open addresses like this one.",
    missing: "The link is saved without an address, so there is nothing to read.",
    unreachable: "The link is saved, but the page couldn't be reached. The site may have been down or busy.",
  },
  image: {
    unsupported: "The image is saved, but it's too large or in a format Tuckaway can't read.",
    // Not "saved": its file may be gone or may not open.
    missing: "The image's file is missing or damaged, so there is nothing to read.",
  },
  // For a note the value only ever means empty.
  note: { missing: "The note is saved, but it's empty, so there is nothing to read." },
};
// Once an item has tags, part of what is missing stops being true (USE-50).
const FAILED_MISSING: Record<ItemKind, { noTags: string; tags: string }> = {
  link: { noTags: "There is no summary, tags or page text.", tags: "There is no summary or page text." },
  image: { noTags: "There is no summary, tags or text from it.", tags: "There is no summary or text from it." },
  note: { noTags: "There is no summary or tags.", tags: "There is no summary." },
};
const NO_HELP = "Trying again won't help.";

/** The failed paragraph, by why the item couldn't be read and whether the page shows tags. */
export function failedParagraph(kind: ItemKind, hasTags: boolean, failure: ReadFailure | null): string {
  const saved = (failure && FAILED_BECAUSE[kind][failure]) ?? FAILED_SAVED[kind];
  const missing = hasTags ? FAILED_MISSING[kind].tags : FAILED_MISSING[kind].noTags;
  return offersTryAgain(failure) ? `${saved} ${missing}` : `${saved} ${missing} ${NO_HELP}`;
}

/**
 * The not-analyzed paragraph, by whether the owner gave the item a title,
 * whether the page shows tags, and whether it shows the title a sharing app
 * sent with a link (USE-261), which search then finds it by too. That title
 * shows only on a link with none of the owner's.
 */
export function notAnalyzedParagraph(kind: ItemKind, titleChanged: boolean, hasTags: boolean, hasSharedTitle: boolean): string {
  if (kind === "note") return hasTags ? "Not analyzed. There is no summary." : NOT_ANALYZED_PARAGRAPH.note;
  const missing = hasTags ? (kind === "link" ? "summary or page text" : "summary or text from the image") : kind === "link" ? "summary, tags or page text" : "summary, tags or text from the image";
  const yours = ["your note", ...(titleChanged ? ["your title"] : []), ...(hasTags ? ["your tags"] : [])];
  const by = kind === "link" ? [...(hasSharedTitle ? ["its title"] : []), "its link", ...yours] : yours;
  const list = by.length === 1 ? by[0] : `${by.slice(0, -1).join(", ")} and ${by.at(-1)}`;
  return `Not analyzed. There is no ${missing}, and search finds this only by ${list}.`;
}

/** The line in the header that says which words are the owner's. Null when the owner changed nothing. */
export function editedLine(item: Pick<ItemDetail, "titleChanged" | "tagsChanged">): string | null {
  if (item.titleChanged && item.tagsChanged) return "You edited the title and tags.";
  if (item.titleChanged) return "You edited the title.";
  if (item.tagsChanged) return "You edited the tags.";
  return null;
}

/**
 * Where a saved link goes, or null when it must not become a link. `host` and
 * `href` come from the same parsed address, so the host on screen is where
 * the button leads. The host is as the parser gives it: whole, lower case,
 * with its port, and in its ASCII (`xn--`) form when the name is not ASCII,
 * so look-alike letters cannot pass for a known name. It is never shortened
 * and never turned back into Unicode.
 */
export function linkTarget(address: unknown): { host: string; href: string } | null {
  const url = safeHttpUrl(address);
  return url ? { host: url.host, href: url.href } : null;
}

/**
 * The address as the page writes it, on the address line and into the
 * clipboard. For an address that can be opened it is the parsed address, the
 * very text "Open link" leads to, so the host is spelled as on the host line
 * (`xn--` included) and what is shown, opened and copied never differ. One
 * that cannot be opened is written exactly as saved.
 */
export function writtenAddress(address: string): string {
  return linkTarget(address)?.href ?? address;
}

/**
 * The page's heading: the enrichment title, or a link's shared title while
 * the page shows it (USE-209), or the host of a link (as `linkTarget` gives
 * it), or the kind's own word. Never the note or the address. For an item
 * that can't be read, the fixed words (USE-136). The rule is
 * `itemHeading`'s, which a row's heading follows too (USE-313).
 */
export function detailTitle(item: Pick<ItemDetail, "kind" | "title" | "url"> & { sharedTitle?: string | null; unreadable?: boolean }): string {
  return itemHeading(item);
}

/** "12 Nov 2026" and "14:05" in `timeZone`; undefined means the device's own. Null if the time cannot be read. */
export function savedAt(createdAt: string, timeZone?: string): { date: string; time: string } | null {
  const then = Date.parse(createdAt);
  if (!Number.isFinite(then)) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(then);
  const part = (type: string) => parts.find((found) => found.type === type)?.value ?? "";
  // The month is written out here because abbreviations differ between engines.
  return { date: `${Number(part("day"))} ${MONTHS[Number(part("month")) - 1]} ${part("year")}`, time: `${part("hour")}:${part("minute")}` };
}

/** Where `count` code points end in `text`, never inside a pair of surrogates. */
function endOf(text: string, count: number): number {
  let end = 0;
  for (let taken = 0; taken < count && end < text.length; taken += 1) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return end;
}

/** The text cut back to its last space when one is near the end, without the space. */
function backToSpace(text: string): string {
  const space = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
  return space > 0 && text.length - space <= NEAR ? text.slice(0, space).trimEnd() : text;
}

/**
 * The start of a long text as it is shown collapsed: at most the first 1,200
 * code points, cut back to a space, then "…". Null when the text is short
 * enough to show whole. `more` says the text given is itself only a start.
 */
export function collapsed(text: string, more = false): string | null {
  const end = endOf(text, LONG_TEXT_CODE_POINTS);
  if (end >= text.length && !more) return null;
  return `${backToSpace(text.slice(0, end))}…`;
}

/** A long stored address as it is shown shortened, or null when it is short enough to show whole. */
export function shortAddress(address: string): string | null {
  const end = endOf(address, LONG_ADDRESS_CODE_POINTS);
  return end >= address.length ? null : `${address.slice(0, end)}…`;
}
