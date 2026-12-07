import { effectiveTags } from "@/lib/items/corrections";
import { safeHttpUrl } from "@/lib/items/url";

import type { ExportRecord } from "./record";

// bookmarks.html: the owner's links in the Netscape bookmark format that
// Chrome, Firefox, Safari and Edge import (USE-46).
//
// Every title, note and tag is saved content: typed by someone, read from a
// page or written by a model. The file may be opened from disk in a browser,
// so it must not run or mislead (threat 118):
//   - every text and attribute value escapes & < > " and ';
//   - control characters and the characters that reverse the direction of
//     text become U+FFFD; line breaks and tabs in a note become a space;
//   - an address is written only when it is a plain http(s) one, checked
//     again here (the database's check stands behind it); any other link is
//     left out of this file, and stays in items.json;
//   - the file says, before anything else can, that the page may load and
//     run nothing.

const REPLACEMENT = "\uFFFD";
// C0 and C1 controls and DEL, and the bidirectional formatting characters.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const SPACES = /[\t\r\n]+/g;

/** Text made safe to place in HTML, in an element or in a quoted attribute. */
export function escapeHtml(text: string): string {
  return text
    .replace(SPACES, " ")
    .replace(UNSAFE, REPLACEMENT)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Seconds since 1970, as the format writes dates. */
function unixSeconds(iso: string): number {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? Math.floor(time / 1000) : 0;
}

const HEADER = [
  "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n",
  // A browser opening this file from disk may load and run nothing.
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">\n`,
  `<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n`,
  "<TITLE>Bookmarks</TITLE>\n",
  "<H1>Bookmarks</H1>\n",
  "<DL><p>\n",
  "    <DT><H3>Tuckaway</H3>\n",
  "    <DL><p>\n",
];
const FOOTER = ["    </DL><p>\n", "</DL><p>\n"];

/** One link's lines, or null when it is not a link that may be written. */
export function bookmarkLine(record: ExportRecord): string | null {
  if (record.kind !== "link") return null;
  const url = safeHttpUrl(record.url);
  if (!url) return null;
  const href = url.href;
  // The owner's title and tags as shown, when they corrected them (USE-50, decision 93).
  const title = record.edited?.title || record.description?.title || href;
  const shown = effectiveTags(record.description?.tags ?? [], record.edited?.tagsAdded ?? null, record.edited?.tagsRemoved ?? null);
  // Commas separate tags in this format, so a comma inside a tag becomes a space.
  const tags = shown.map((tag) => tag.replace(/,/g, " ").trim()).filter((tag) => tag !== "");
  const attributes = [
    `HREF="${escapeHtml(href)}"`,
    `ADD_DATE="${unixSeconds(record.createdAt)}"`,
    `LAST_MODIFIED="${unixSeconds(record.updatedAt)}"`,
    ...(tags.length > 0 ? [`TAGS="${escapeHtml(tags.join(","))}"`] : []),
  ];
  let line = `        <DT><A ${attributes.join(" ")}>${escapeHtml(title)}</A>\n`;
  if (record.note) line += `        <DD>${escapeHtml(record.note)}\n`;
  return line;
}

/** The whole file as many small strings, in order, for a Blob. */
export function bookmarksFile(records: Iterable<ExportRecord>): string[] {
  const out = [...HEADER];
  for (const record of records) {
    const line = bookmarkLine(record);
    if (line) out.push(line);
  }
  out.push(...FOOTER);
  return out;
}
