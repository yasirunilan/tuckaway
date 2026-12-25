"use client";

import { Component } from "react";

import { floatingSaveRoomKept } from "./add-control";

type Props = {
  /** "Show more" is waiting for its page. */
  loadingMore: boolean;
};

/** The control that had focus as a change began, and where its top was then. Null when there is nothing to keep clear. */
type Before = { element: Element; top: number } | null;

/**
 * Anything on home that gets taller above the focused control pushes it
 * down: a row added at the top when home reads its first page again, a
 * notice above the list or above search results, or a row that grows. On a
 * phone that can leave a focused row or "Show more" under the floating Save
 * button, where a tap opens the add sheet and its focus ring is hidden, or
 * below the screen (USE-297; docs/DESIGN.md, "Save button"). Chrome's scroll
 * anchoring holds the control when the change is above the top of the
 * screen. When it isn't held, the page moves just enough to bring the control
 * back into the room kept above the button, as for a control that takes
 * focus: `nearest` moves it the least, and a row's link has scroll margins
 * that reach the row's edges, so the whole row comes into the room.
 *
 * Draws nothing. It is drawn again whenever the component that draws it is,
 * and React reads every snapshot of a commit before it changes the page, and
 * calls every `componentDidUpdate` after, before anything is painted. A
 * class, because only `getSnapshotBeforeUpdate` reads the page before the
 * change: "on screen" means before it, since a notice can push the control
 * below the screen. The move has no animation, so the control is never seen
 * under the button. It moves the page only when some of the control was on
 * screen, the change moved it down, focus is still on it, and the floating
 * Save button shows. So focus on nothing, or on something the change didn't
 * move, such as the search box above it or a row Chrome held, moves nothing.
 *
 * Not the drawing of "Show more"'s answer: the rows it brings in above the
 * button are the ones asked for, to be read from where the page is, and
 * where focus goes and whether the page moves then is home's own
 * (USE-240, USE-258).
 */
export class KeepFocusClearOfSave extends Component<Props, object, Before> {
  getSnapshotBeforeUpdate(previous: Props): Before {
    if (previous.loadingMore && !this.props.loadingMore) return null;
    if (!floatingSaveRoomKept()) return null;
    const element = document.activeElement;
    if (!element || element === document.body) return null;
    const box = element.getBoundingClientRect();
    return box.top < window.innerHeight && box.bottom > 0 ? { element, top: box.top } : null;
  }

  componentDidUpdate(_props: Props, _state: object, before: Before) {
    if (!before || document.activeElement !== before.element) return;
    // Moved down by the change: half a pixel is Chrome's rounding, not a change above.
    if (before.element.getBoundingClientRect().top - before.top <= 0.5) return;
    before.element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }

  render() {
    return null;
  }
}
