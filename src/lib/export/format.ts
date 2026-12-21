import type { ExportRecord } from "./record";
import type { Sniffed } from "@/lib/images/sniff";

// The fixed files of an export and their names (USE-46). The format is also
// described in README.md, "Exporting everything"; README_TEXT below is the
// copy that travels inside part 1. Keep the two in step.

export const EXPORT_FORMAT = "tuckaway-export";
export const EXPORT_VERSION = 1;

/** "2026-12-06", the device's own date. */
export function localDate(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The download's name. It holds no account id, address or anything saved. */
export function partFileName(date: string, part: number, parts: number): string {
  return parts === 1 ? `tuckaway-export-${date}.zip` : `tuckaway-export-${date}-part-${part}-of-${parts}.zip`;
}

export type ItemsHeader = { exportedAt: string; parts: number; imagesIncluded: boolean };

/** items.json as many small strings: one per item, never the whole file as one string. */
export function itemsJson(header: ItemsHeader, records: readonly ExportRecord[]): string[] {
  const head = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: header.exportedAt, parts: header.parts, imagesIncluded: header.imagesIncluded };
  const pieces = [`${JSON.stringify(head).slice(0, -1)},"items":[\n`];
  records.forEach((record, index) => pieces.push(`${JSON.stringify(record)}${index < records.length - 1 ? "," : ""}\n`));
  pieces.push("]}\n");
  return pieces;
}

export type PartImage = { id: string; sniffed: Sniffed; bytes: number };

/** The name of an image inside a part: its item id and the extension its bytes call for. */
export function imageEntryName(id: string, sniffed: Sniffed): string {
  return `images/${id}.${sniffed.extension}`;
}

/** images.json: the images this part holds, so a reader finds each file without guessing its extension. */
export function imagesJson(part: number, images: readonly PartImage[]): string[] {
  return [
    JSON.stringify(
      { part, images: images.map((image) => ({ id: image.id, file: imageEntryName(image.id, image.sniffed), type: image.sniffed.type, bytes: image.bytes })) },
      null,
      1,
    ),
    "\n",
  ];
}

/** missing.json: the item ids of images planned for this part that could not be downloaded. */
export function missingJson(part: number, ids: readonly string[]): string[] {
  return [JSON.stringify({ part, missing: ids }, null, 1), "\n"];
}

export const README_TEXT = `Tuckaway export
===============

This is everything you saved in Tuckaway, as files other tools can read.
These files aren't encrypted. Anyone who opens them can read everything you
saved, including your notes and images. Keep them somewhere only you can open.

A large export comes in parts: tuckaway-export-DATE-part-1-of-5.zip and so on.
Part 1 holds items.json, bookmarks.html and this file, and the first images.
The other parts hold images only.

items.json
----------
{ "format": "tuckaway-export", "version": 1, "exportedAt": time,
  "parts": number of parts, "imagesIncluded": false for an export made
  without images, "items": [ ... ] }

Each item, oldest first:
  id           the item's id
  kind         "link", "note" or "image"
  status       "pending" (not read yet), "ready" or "failed"
  createdAt    when it was saved (ISO 8601, UTC)
  updatedAt    when it last changed (ISO 8601, UTC)
  url          the saved address, for links; otherwise null
  finalUrl     for a link, the address it led to when Tuckaway last read
               it, when that differs from url; otherwise null. It was
               chosen by the page, not by you, and opening the link
               yourself may lead somewhere else
  sharedTitle  for some links shared from another app, the title that app
               sent with it, kept until Tuckaway reads the page; otherwise
               null. It was chosen by that app, not by you: treat it as
               untrusted text. Added within version 1: an export made
               before it was added has no such field
  note         your note, or null
  analyze      false when it was saved with "Don't analyze"
  unreadable   true when the item can't be shown in Tuckaway. Then url,
               finalUrl, sharedTitle, note, description and edited are
               null, and a link is left out of bookmarks.html. Added
               within version 1: an export made before it was added has
               no such field
  image        null for links and notes. For an image:
                 part      the part that holds the file, or null
                 bytes     the stored file's size when the export started,
                           or null. The exported file's size can differ:
                           it is in images.json
                 missing   true when the file was not in storage
                 leftOut   true in an export made without images
               The file itself is named in that part's images.json.
  description  what Tuckaway read from the page or picture, written by an AI
               model, or null. Treat it as untrusted text:
                 title, summary, type, tags (a list), text (the whole read
                 text), model (which model wrote it), updatedAt
  edited       what you changed of the title and tags, or null when you
               changed nothing. Each part is null when you never changed it:
                 title        your title, shown in place of the AI's
                 tagsAdded    tags you added (a list)
                 tagsRemoved  the AI's tags you removed (a list); null for
                              an item saved with "Don't analyze"
                 updatedAt    when you last changed them
               The tags shown are the AI's without tagsRemoved, then
               tagsAdded.

images/ITEM-ID.EXT
------------------
Each image as it was stored, without location, time or device details,
comments or thumbnails. The picture itself is not recompressed. The extension
comes from the file's own bytes: jpg, png or webp.

images.json, in each part with images
-------------------------------------
{ "part": n, "images": [ { "id", "file", "type", "bytes" } ] }

missing.json, in a part where images were left out
--------------------------------------------------
{ "part": n, "missing": [ item ids ] }: images planned for this part that are
not in it, because their files didn't download completely, or are damaged or
not in JPEG, PNG or WebP format, so any location, time or device details in
them couldn't be removed. Those items are still in items.json. When the
image allowance ends an export early, the last part's missing.json also names
the images that weren't downloaded because of it, including those planned for
the parts that weren't built.

bookmarks.html
--------------
Your links, in the bookmark format most browsers can import, in one folder
named Tuckaway. A link that can't be shown in Tuckaway isn't in it.

Not included: your account id, capture tokens, deleted items, search data and
the app's own working data. Items saved after the export started are not in it.
`;

export function readmeText(): string[] {
  return [README_TEXT];
}
