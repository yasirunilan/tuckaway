import { safeHttpUrl, siteName } from "./url";

// What one row of the home list needs, and no more. The full note, the page
// text, the summary and the file path stay on the server.

export type ItemKind = "link" | "image" | "note";
/**
 * `saving` and `not_saved` exist only in the browser, for a row added in this
 * visit that the server hasn't stored: on its way, or failed (USE-172).
 */
export type ItemStatus = "saving" | "not_saved" | "pending" | "ready" | "failed";

/** Whether a row with this status is one the server has. Never one that exists only in the browser. */
export function isStored(status: ItemStatus): boolean {
  return status !== "saving" && status !== "not_saved";
}

export type ListItem = {
  id: string;
  kind: ItemKind;
  status: ItemStatus;
  /** Plain text. Never markup, never a class name, never an address to follow. */
  title: string;
  /** The host of a saved link, when the address is a plain web address. */
  site: string | null;
  notAnalyzed: boolean;
  createdAt: string;
  thumbUrl: string | null;
  /**
   * Its saved content can't be read (USE-136): the row shows one fixed state
   * and its kind and date, and `title`, `site` and `thumbUrl` are empty.
   */
  unreadable: boolean;
  /**
   * The words the item page's heading will show, from the same rule
   * (`itemHeading`), for its first frame at a tap (USE-313). Null when they
   * are longer than `MAX_TITLE_LENGTH`: the first frame then draws the title
   * bar. Plain text, like `title`.
   */
  heading: string | null;
  /**
   * Only on a row saved in this visit, which this page built: the
   * how-manyth save of this document it was (`nextSaveNumber`). Never drawn.
   * Its status asks order it by this, as its `createdAt` is the device's
   * clock (src/lib/items/live.ts, `askedRows`).
   */
  savedHere?: number;
};

/** One page of the list. `nextCursor` is null on the last page. */
export type ItemsPage = { items: ListItem[]; nextCursor: string | null };

export type ItemSource = {
  id: string;
  kind: ItemKind;
  status: ItemStatus;
  sourceUrl: string | null;
  note: string | null;
  skipAi: boolean;
  createdAt: string;
  /** The title the row shows: the owner's, else the one from enrichment, written by a model or taken from a page. */
  title: string | null;
  /**
   * A link's title as the sharing app sent it (USE-209), only while the row
   * shows it (`showsSharedTitle` in src/lib/items/shared-title.ts): the
   * caller opens it then and at no other time. Left out, the row has none.
   */
  sharedTitle?: string | null;
  /**
   * The title the item page shows (`pageTitle`), when the caller holds the
   * owner's and the AI's apart: it leaves out the AI's for an item marked
   * "don't analyze". Left out, it is `title`.
   */
  pageTitle?: string | null;
};

// A title is cut to two lines on screen. This bounds what is sent to the
// browser for a 10,000 character note or a 2,048 character link.
export const MAX_TITLE_LENGTH = 300;

function oneLine(text: string): string {
  // Only the start matters, so a long note is not scanned to its end.
  const cleaned = text.slice(0, MAX_TITLE_LENGTH * 4).replace(/\s+/g, " ").trim();
  const characters = Array.from(cleaned);
  if (characters.length <= MAX_TITLE_LENGTH) return cleaned;
  return `${characters.slice(0, MAX_TITLE_LENGTH).join("").trimEnd()}…`;
}

/**
 * Where a row's title text came from: a title (the enrichment's or the
 * owner's, or a link's shared title), the saved address, the note's opening
 * words, or the kind's name.
 */
export type TitleSource = "title" | "link" | "note" | "kind";

/** The title a row shows and where it came from. Search uses the second to avoid saying what the title already shows. */
export function displayTitle(source: ItemSource): { text: string; from: TitleSource } {
  const title = oneLine(source.title ?? "");
  if (title) return { text: title, from: "title" };
  if (source.kind === "link") {
    // Its words are searched as a title's, so a match in it is "in the title" too.
    const shared = oneLine(source.sharedTitle ?? "");
    if (shared) return { text: shared, from: "title" };
    const link = oneLine((source.sourceUrl ?? "").replace(/^https:\/\//i, ""));
    if (link) return { text: link, from: "link" };
  }
  if (source.kind === "note") {
    const note = oneLine(source.note ?? "");
    if (note) return { text: note, from: "note" };
  }
  return { text: KIND_LABEL[source.kind], from: "kind" };
}

const filled = (text: string | null | undefined): string | null => (text ? text : null);

/**
 * The title the item page shows: the owner's (USE-50), else the AI's, and
 * the AI's only when the item is analysed. Null when there is none. The one
 * rule for the page and for the heading a row carries (USE-313).
 */
export function pageTitle(ownerTitle: string | null | undefined, aiTitle: string | null | undefined, skipAi: boolean): string | null {
  return filled(ownerTitle) ?? (skipAi ? null : filled(aiTitle));
}

/**
 * The item page's heading: its title (`pageTitle`), or a link's shared
 * title while the page shows it (USE-209), or the host of a link, or the
 * kind's own word. Never the note or the address. For an item that can't be
 * read, the fixed words (USE-136). The host is as the link block writes it:
 * whole, with `www.` and the port.
 */
export function itemHeading(item: { kind: ItemKind; title: string | null; url: string | null; sharedTitle?: string | null; unreadable?: boolean }): string {
  if (item.unreadable) return UNREADABLE_TITLE;
  const title = item.title?.trim();
  if (title) return title;
  if (item.kind === "link") {
    const shared = item.sharedTitle?.trim();
    if (shared) return shared;
    return safeHttpUrl(item.url)?.host ?? KIND_LABEL.link;
  }
  return KIND_LABEL[item.kind];
}

/** Whether `text` has at most `MAX_TITLE_LENGTH` code points. */
export const withinTitleLength = (text: string): boolean => text.length <= MAX_TITLE_LENGTH || Array.from(text).length <= MAX_TITLE_LENGTH;

/**
 * The heading a row hands the item page (USE-313): `itemHeading`, or null
 * past `MAX_TITLE_LENGTH` code points, so what reaches the browser stays
 * within the row's own bound.
 */
export function pageHeading(item: Parameters<typeof itemHeading>[0]): string | null {
  const heading = itemHeading(item);
  return withinTitleLength(heading) ? heading : null;
}

export function toListItem(source: ItemSource, thumbUrl: string | null = null): ListItem {
  const title = source.pageTitle === undefined ? source.title : source.pageTitle;
  return {
    id: source.id,
    kind: source.kind,
    status: source.status,
    title: displayTitle(source).text,
    site: source.kind === "link" ? siteName(source.sourceUrl) : null,
    notAnalyzed: source.skipAi && source.status === "ready",
    createdAt: source.createdAt,
    thumbUrl: source.kind === "note" ? null : thumbUrl,
    unreadable: false,
    heading: pageHeading({ kind: source.kind, title, url: source.kind === "link" ? source.sourceUrl : null, sharedTitle: source.kind === "link" ? source.sharedTitle : null }),
  };
}

/**
 * What every screen says of an item whose saved content can't be read: the
 * row, the item page's heading and the delete sheet's title line
 * (docs/DESIGN.md, "This item can't be read (USE-136)"). "Shown", not
 * "read": in the app, "read" is the AI reading an item, and a failed item
 * already says "This can't be read…". Never why.
 */
export const UNREADABLE_TITLE = "This item can't be shown";

/**
 * The row of an item whose saved content can't be read (USE-136). It keeps
 * what is not content: the id, the kind, the status and when it was saved.
 * Nothing saved, no address and no picture.
 */
export function unreadableListItem(source: Pick<ItemSource, "id" | "kind" | "status" | "skipAi" | "createdAt">): ListItem {
  return {
    id: source.id,
    kind: source.kind,
    status: source.status,
    title: "",
    site: null,
    notAnalyzed: source.skipAi && source.status === "ready",
    createdAt: source.createdAt,
    thumbUrl: null,
    unreadable: true,
    heading: UNREADABLE_TITLE,
  };
}

const KIND_LABEL = { link: "Link", image: "Image", note: "Note" } as const;
const READING = { link: "Reading this page…", image: "Reading this image…", note: "Reading this note…" } as const;
// USE-207: the thing first, never "Couldn't", which starts the app's error
// messages. The same for every reason: rows never say why.
const FAILED = { link: "Page couldn't be read", image: "Image couldn't be read", note: "Note couldn't be read" } as const;

export type RowView = {
  /** Read out before the title; the icon shows it to everyone else. */
  kindLabel: string;
  /**
   * The status in words. Null for a ready item: its line is the normal
   * metadata. Each follows the source, and the time when it has one:
   * `saving`: on its way, in the waiting colour, with no time, since nothing
   * is saved yet (USE-172). `pending`: saved and waiting to be read, at the
   * end of a saved item's line, in the waiting colour (USE-172's R1).
   * `calm`: a failed item, which is saved, so its line is a saved item's with
   * this as a quiet note at the end, never in `danger` (USE-207).
   * `not_saved`: a save that failed, drawn as a row of its own (USE-172).
   */
  status: { tone: "saving" | "pending" | "calm" | "not_saved"; text: string } | null;
  /** The first metadata part of every row: the site, or the kind. */
  source: string;
  /** A title that may still change, or of an item not saved, is quieter. */
  titleMuted: boolean;
};

/** The words of one row, from docs/DESIGN.md "Item status" and "Saving feels instant (USE-172)". Fixed strings only. */
export function rowView(item: Pick<ListItem, "kind" | "status" | "site">): RowView {
  const kindLabel = KIND_LABEL[item.kind];
  const source = item.kind === "link" ? (item.site ?? kindLabel) : kindLabel;
  switch (item.status) {
    case "saving":
      return { kindLabel, source, titleMuted: true, status: { tone: "saving", text: "Saving…" } };
    case "not_saved":
      return { kindLabel, source, titleMuted: true, status: { tone: "not_saved", text: "Not saved" } };
    case "pending":
      return { kindLabel, source, titleMuted: true, status: { tone: "pending", text: READING[item.kind] } };
    case "failed":
      return { kindLabel, source, titleMuted: false, status: { tone: "calm", text: FAILED[item.kind] } };
    default:
      return { kindLabel, source, titleMuted: false, status: null };
  }
}
