// A row that is a link keeps its link in its title, while focus shows on the
// whole row: its ring is drawn on the row, around every line. The browser
// brings into view only the box of what takes focus, so a row whose title is
// in view could stay partly under the floating Save button (USE-184), whether
// Tab took focus there or a script moved it there.
//
// Here, the link's scroll margins reach out to its row's top and bottom
// edges, so the browser's own scroll for focus brings the whole row into
// view, within the room the page keeps for the button (globals.css). Focus
// moved by a script that asks for no scrolling, as on a Back to home
// (USE-188) or after a delete (USE-45), still leaves the page where it is,
// and so does a tap: neither scrolls at all.
//
// The margins are measured from the link's box, so that box must hold only
// the lines shown: a title is cut at two lines by its link, not by the
// paragraph around it, whose cut would leave the hidden lines in the link's
// box. They are measured as the row is drawn, before a script could move
// focus to it, and again whenever the row or what holds its link changes
// size, as when the text size does.

let observer: ResizeObserver | null = null;
// Each element watched for its size, to the link whose margins it moves.
const linkOf = new Map<Element, HTMLElement>();

function reach(links: Iterable<HTMLElement>) {
  // Every box is read before any margin is set, so the page is laid out once.
  const margins = [...links].map((link) => {
    const row = link.closest("li")?.getBoundingClientRect();
    const own = link.getBoundingClientRect();
    return { link, top: row ? own.top - row.top : 0, bottom: row ? row.bottom - own.bottom : 0 };
  });
  for (const { link, top, bottom } of margins) {
    link.style.scrollMarginTop = `${Math.max(0, top)}px`;
    link.style.scrollMarginBottom = `${Math.max(0, bottom)}px`;
  }
}

/**
 * Measures `link`'s margins again now, from its row as drawn. Its observer
 * measures them only after a commit's change is laid out, so home measures
 * first when it moves the page in the same commit for a row that grew
 * (USE-336, keep-focus-clear.tsx). Nothing for a control that is not a link in a row.
 */
export function measureWholeRow(link: Element) {
  if (link instanceof HTMLAnchorElement && link.closest("li")) reach([link]);
}

function onResize(entries: ResizeObserverEntry[]) {
  const links = new Set<HTMLElement>();
  for (const entry of entries) {
    const link = linkOf.get(entry.target);
    if (link) links.add(link);
  }
  reach(links);
}

/** For the link of a row that is a link: focus that scrolls to it brings the whole row into view (USE-184). */
export function focusShowsWholeRow(link: HTMLAnchorElement | null) {
  const row = link?.closest("li");
  if (!link || !row) return;
  reach([link]);
  if (typeof ResizeObserver === "undefined") return;
  // The row, the link and all between: a change in any of their sizes can move the link within the row.
  const watched: Element[] = [row];
  for (let part: Element | null = link; part && part !== row; part = part.parentElement) watched.push(part);
  observer ??= new ResizeObserver(onResize);
  for (const part of watched) {
    linkOf.set(part, link);
    observer.observe(part);
  }
  return () => {
    for (const part of watched) {
      linkOf.delete(part);
      observer?.unobserve(part);
    }
    if (linkOf.size > 0) return;
    observer?.disconnect();
    observer = null;
  };
}
