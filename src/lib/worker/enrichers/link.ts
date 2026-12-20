import { checkUrl, fetchPage, type FetchPage } from "@/lib/fetcher";
import { finalAddress, fitsFinalUrlColumn, safeHttpUrl } from "@/lib/items/url";
import { cutText } from "@/lib/text";

import { EnrichError } from "../errors";
import { FALLBACK_TITLE_CHARS } from "./note";
import type { Enricher } from "./types";

/** The host of a saved link, as a last-resort title. Never throws. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/**
 * The address the page led to, to store with the item, or null. The fetcher
 * returns only the last hop it was allowed to reach, so this is a second
 * line: the address must pass the fetcher's own address check, the rule the
 * item page opens links by, and the column's own rule. A value that fails is
 * dropped, not refused: the job still completes, and the database's check
 * is never what stops it. Null too when it is the saved address.
 */
export function keptFinalUrl(saved: string, final: unknown): string | null {
  if (typeof final !== "string" || !checkUrl(final).ok || !safeHttpUrl(final) || !fitsFinalUrlColumn(final)) return null;
  return finalAddress(saved, final);
}

/**
 * Build the link enricher around a page fetcher. The real one is the safe
 * fetcher; tests pass one wired to a fake network.
 *
 * Everything the fetcher returns was written by the page's author. It is
 * passed on as text to describe and to store, and is never logged, put into
 * an error, or used to decide anything but this one item's description.
 */
export function createLinkEnricher(fetchSafely: FetchPage): Enricher {
  return async (item, { signal }) => {
    const url = item.sourceUrl;
    // The database requires a link to have an address, so this is a row that
    // was changed behind the app's back. Trying again would not help.
    if (!url) throw new EnrichError("missing_url", false);

    const page = await fetchSafely(url, { signal });
    // A failure carries a fixed reason and nothing from the address or the
    // response, so it can be stored and logged as it is. The fetcher decides
    // what is worth another try: a refused address never is. A status answer
    // also carries its number, for the fetcher's own tests; it is not passed
    // on, so it never reaches a log line or the database (threat 30).
    if (!page.ok) throw new EnrichError(page.reason, page.retryable);

    const note = item.userNote?.trim() || null;
    const text = page.text.trim();
    const about = [page.title, page.description, text].filter(Boolean).join("\n\n");
    const firstLine = cutText(text.split("\n", 1)[0].trim(), FALLBACK_TITLE_CHARS);

    return {
      // The address the user saved, not the one the page redirected to: the
      // final address is chosen by the page (threats 42 and 187).
      input: { kind: "text", source: "page", text: about, url },
      finalUrl: keptFinalUrl(url, page.finalUrl),
      // null, not left out: for a link the stored text is the page's own or
      // nothing. A reply from the model never fills that column.
      extractedText: text || null,
      embedText: [note, page.description, text].filter(Boolean).join("\n"),
      fallback: { title: page.title || firstLine || hostOf(url) || "Saved link", itemType: "other" },
    };
  };
}

export const enrichLink: Enricher = createLinkEnricher(fetchPage);
