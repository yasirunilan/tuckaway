/**
 * The character on a link's site tile (docs/DESIGN.md, A3 "Site tile"), or
 * null for the globe that stands in for one. `site` is the host the row's
 * metadata shows (`siteName`). It comes from an address someone else may have
 * written, so only one of 36 fixed characters, A to Z and 0 to 9, ever comes
 * out: nothing in an address can change the text around the tile.
 *
 * A name with letters outside a to z is held in its encoded form, "xn--…",
 * which would give every such site an "X", so it gets the globe.
 */
export function siteCharacter(site: string | null): string | null {
  if (site === null || site.startsWith("xn--")) return null;
  const first = site.charAt(0);
  return /^[a-z0-9]$/.test(first) ? first.toUpperCase() : null;
}
