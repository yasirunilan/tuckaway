// How the share page's own document was loaded (USE-212, threats 98 and 194).
//
// A share made in the installed app reaches /share by following the service
// worker's 303 from /share-target, in the same page load. When Chrome on
// Android hands an address to the app instead, as it did with the redirect
// after another site's form in phone check 5, the app starts a new page load
// of that address, with no redirect. The document's navigation timing entry
// tells the two apart. The browser writes it; no other site can.
//
// The entry's address must be exactly this share's. An older document does
// not count after the router moved to /share without a page load, as after
// signing in with an emailed code, and neither does any other address.
// Browsers report no redirect when any step of the chain was on another
// origin, so another site's own 307 or 308 in front of /share-target never
// counts either.

/** The fields of a navigation timing entry that are read. Anything else, or a field of another type, counts as no redirect. */
export type NavigationEntry = { type?: unknown; redirectCount?: unknown; name?: unknown };

/**
 * True only when the document's first navigation entry is a navigation (not
 * a reload or Back), followed at least one redirect, and ended at exactly
 * `<origin>/share?id=<shareId>`. Pure: it reads only what it is given.
 */
export function arrivedByRedirect(entries: readonly NavigationEntry[], shareId: string, origin: string): boolean {
  const entry = entries[0];
  if (typeof entry !== "object" || entry === null) return false;
  const { type, redirectCount, name } = entry;
  return type === "navigate" && typeof redirectCount === "number" && redirectCount > 0 && name === `${origin}/share?id=${shareId}`;
}

/**
 * The document's navigation entries, or none when the browser has no such
 * list or reading it fails: the page then asks.
 */
export function navigationEntries(timing: { getEntriesByType?: (type: string) => unknown } | undefined): readonly NavigationEntry[] {
  try {
    const entries = timing?.getEntriesByType?.("navigation");
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}
