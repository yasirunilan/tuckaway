import { safeHttpUrl } from "@/lib/items/url";

// The add box has one field and no kind picker. This decides what the text
// is, and the sheet tells the person before they save.

export type TextDraft = { kind: "empty" } | { kind: "link"; url: string } | { kind: "note"; note: string };

/**
 * A link is exactly one web address and nothing else, written with its
 * `http://` or `https://`. Anything else is a note, including an address the
 * capture endpoint would refuse as a link (one with a password in it, say),
 * so nothing typed is ever turned away for its shape.
 */
export function classifyText(text: string): TextDraft {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  const url = /^https?:\/\//i.test(trimmed) ? safeHttpUrl(trimmed) : null;
  // The endpoint stores the address as the URL parser prints it, and counts
  // that form against its length limit.
  if (url && url.href.length <= 2048) return { kind: "link", url: url.href };
  return { kind: "note", note: text };
}

export const LINK_HELPER = "This will be saved as a link.";
export const NOTE_HELPER = "This will be saved as a note.";
export const BARE_ADDRESS_HELPER = "This will be saved as a note. To save it as a link, start it with https://";

// One run of text that looks like a host with no `http://` or `https://`:
// labels separated by dots, the last one two or more letters, then perhaps a
// port and a path. `example.com` and `www.example.org/a?b` fit. `hello.`,
// `e.g.`, `3.14`, `a.b` and `.` do not, and neither does anything with a
// scheme of its own.
const BARE_ADDRESS = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#]\S*)?$/i;

function looksLikeBareAddress(text: string): boolean {
  return BARE_ADDRESS.test(text.trim());
}

export function helperFor(draft: TextDraft): string | undefined {
  if (draft.kind === "link") return LINK_HELPER;
  if (draft.kind === "note") return looksLikeBareAddress(draft.note) ? BARE_ADDRESS_HELPER : NOTE_HELPER;
  return undefined;
}
