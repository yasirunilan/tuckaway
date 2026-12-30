import { KEPT_CLASS } from "@/components/kept-message";

// For page tests of a busy button (USE-241, docs/DESIGN.md "Busy button",
// "Nothing moves while it waits"): a message that went at the press leaves its
// space, unseen, until the answer. The simulated page has no layout and loads
// no stylesheet, so `textContent` holds the kept words too: these tell them
// from the words that are shown. That nothing moves is checked in Chrome, in
// tests/built/pressed-again.test.ts.

const copyOf = (element: Element) => element.cloneNode(true) as Element;

/** What `element` shows: its text without the message whose space is kept in it. */
export function shownText(element: Element): string {
  const copy = copyOf(element);
  for (const kept of copy.querySelectorAll(`.${KEPT_CLASS}`)) kept.remove();
  return copy.textContent ?? "";
}

/** The words of the message whose space is kept in `element`, or null when none is. */
export function keptText(element: Element): string | null {
  const kept = element.querySelectorAll(`.${KEPT_CLASS}`);
  if (kept.length > 1) throw new Error("More than one message's space is kept in one place.");
  return kept[0]?.textContent ?? null;
}

/** The label whose room a waiting button keeps, or null when it has only its own. */
export function keptLabel(button: Element): string | null {
  return button.querySelector("[data-kept]")?.getAttribute("data-kept") ?? null;
}
