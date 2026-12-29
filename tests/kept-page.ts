import { render } from "@testing-library/react";
import { createElement, startTransition, useState, type ReactElement } from "react";

type Mode = "visible" | "hidden";

/**
 * Draws a page the router keeps, and gives back what shows or hides it: in a
 * transition, as the router does (USE-251). `rerender` runs in `act`, which
 * runs a page's effects before it returns; called outside `act`, this leaves
 * them to come when React runs them, so a test can see what is on the page
 * before they do.
 */
export function renderKept(page: (mode: Mode) => ReactElement): (mode: Mode) => void {
  let show!: (mode: Mode) => void;
  function Kept() {
    const [mode, setMode] = useState<Mode>("visible");
    show = (next) => startTransition(() => setMode(next));
    return page(mode);
  }
  render(createElement(Kept));
  return show;
}
