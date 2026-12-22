import { MAX_NOTE_LENGTH, MAX_URL_LENGTH } from "@/lib/capture/schema";
import { safeHttpUrl } from "@/lib/items/url";

import type { ShareProblem } from "./inbox";

// What a share becomes: one link, one note, one image, or a refusal with its
// reason. The rules are docs/DESIGN.md, "What gets saved".
//
// Awaiting the owner's decision: words shared beside a link (often the page
// title, or "Shared from …") are dropped, as the designer recommends. The
// architect's plan would keep them as the note. Changing that is one branch
// in `linkIn` below.

export type ShareFields = { title: string; text: string; url: string; problem: ShareProblem | null; hasFile: boolean };

export type Refusal = ShareProblem | "empty";

export type Interpretation = { kind: "link"; url: string } | { kind: "note"; note: string } | { kind: "image" } | { kind: "refused"; reason: Refusal };

// An http(s) address as it appears in running text: up to the next space or
// angle bracket. Punctuation that ends a sentence is not part of it.
const ADDRESS_IN_TEXT = /https?:\/\/[^\s<>"]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?'")\]}]+$/;

/** The address as the capture endpoint would store it, or null when it is not a link the endpoint takes. */
function asLink(value: string): string | null {
  const trimmed = value.trim();
  const url = /^https?:\/\//i.test(trimmed) ? safeHttpUrl(trimmed) : null;
  return url && url.href.length <= MAX_URL_LENGTH ? url.href : null;
}

function linkIn(fields: ShareFields): string | null {
  const fromField = asLink(fields.url);
  if (fromField) return fromField;
  // Exactly one address in the text makes a link, and the words around it are
  // dropped. Two or more is something the person wrote, kept whole as a note.
  const found = fields.text.match(ADDRESS_IN_TEXT) ?? [];
  if (found.length !== 1) return null;
  return asLink(found[0].replace(TRAILING_PUNCTUATION, ""));
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

export function interpretShare(fields: ShareFields): Interpretation {
  if (fields.problem) return { kind: "refused", reason: fields.problem };
  // A picture is saved as a picture. Words beside it (Android often adds the
  // file name) are not a note the person wrote.
  if (fields.hasFile) return { kind: "image" };

  const url = linkIn(fields);
  if (url) return { kind: "link", url };

  // Anything else is a note, whole, as the add sheet saves it: the text, or
  // what came in the address field when that was not a web address, or the title.
  const note = [fields.text, fields.url, fields.title].find((value) => value.trim() !== "");
  if (note === undefined) return { kind: "refused", reason: "empty" };
  // Refused, never cut: a cut note would be saved as something nobody wrote.
  if (codePoints(note) > MAX_NOTE_LENGTH) return { kind: "refused", reason: "too_long" };
  return { kind: "note", note };
}

/** The plain text to show under "What was shared", for any interpretation that has some. */
export function sharedText(fields: ShareFields, what: Interpretation): string {
  if (what.kind === "link") return what.url;
  if (what.kind === "note") return what.note;
  return [fields.text, fields.url, fields.title].find((value) => value.trim() !== "") ?? "";
}
