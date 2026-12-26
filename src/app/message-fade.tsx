"use client";

import { useEffect } from "react";

import { fadeIn } from "@/components/motion";

/** The mark of a message that fades in as it appears: `<p data-fade-in>`. */
export const FADE_IN = "data-fade-in";
const MARKED = `[${FADE_IN}]`;

/**
 * Look A's moment 14 (docs/DESIGN.md, A6): an error, a notice, a "Saved."
 * line or the deleted line fades in over 100ms as it appears, and never
 * slides. With reduced motion it shows at once. Each is marked with
 * `data-fade-in`, and this watches the page for marked elements being put in.
 *
 * Watching for them, rather than each line starting its own fade, is what
 * keeps the fade to the moment a line appears. A line the server drew is in
 * the page before this starts, so it doesn't fade when the page's script
 * runs. A page the router keeps, hidden, is shown again on Back without
 * anything being put in, so its lines don't fade again.
 */
export function MessageFade() {
  useEffect(() => {
    // Delivered after React has put the elements in and before the browser
    // paints them, so a line is never seen before its fade starts.
    const watch = new MutationObserver((records) => {
      for (const line of addedLines(records)) fadeIn(line);
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return null;
}

/** The marked elements that `records` put in, outermost only: a line inside a notice fades with the notice. */
export function addedLines(records: readonly MutationRecord[]): Element[] {
  const found = new Set<Element>();
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      if (node.matches(MARKED)) found.add(node);
      for (const inside of node.querySelectorAll(MARKED)) found.add(inside);
    }
  }
  return [...found].filter((line) => {
    const around = line.parentElement?.closest(MARKED);
    return !around || !found.has(around);
  });
}
