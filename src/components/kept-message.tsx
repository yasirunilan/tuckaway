"use client";

import { useState, type ReactNode } from "react";

import { sameFields } from "@/lib/same-fields";

// Nothing moves while a busy button waits (USE-241; docs/DESIGN.md,
// Components, "Busy button"). A message above it goes at the press, but its
// space stays until the answer, so neither the button nor what is above it
// jumps under the finger. A button with others next to it keeps its size too,
// so they stay where they were.

/**
 * The message that went at the press, while the press waits: `shown` is the
 * message drawn now, or null for none. Null when nothing waits, when a
 * message is still drawn, and when there was none at the press. Closing the
 * place that shows the message, or typing before the press, lets go of it.
 *
 * Taken during the render, as `useLeavingSheet` does. `shown` may be made
 * during the render too: it is compared field by field.
 */
export function useKept<T>(waiting: boolean, shown: T | null): T | null {
  const [last, setLast] = useState(shown);
  if (!waiting && !sameFields(last, shown)) setLast(() => shown);
  return waiting && shown === null ? last : null;
}

/** `visibility: hidden`: nothing in it is shown, read or focusable. `opacity: 0` and `aria-hidden` would leave its link focusable. */
export const KEPT_CLASS = "invisible";

/** A message's space without the message: as tall as its words, at any text size, and if the screen turns meanwhile. */
export function KeptSpace({ children }: { children: ReactNode }) {
  return <div className={KEPT_CLASS}>{children}</div>;
}

/**
 * The message in a place that is always on the page, such as an alert
 * region: `children` draws it. While a press waits, the message that went
 * keeps its space. The answer's is a new element, never the kept one shown
 * again, so a screen reader says it even when its words are the same.
 */
export function KeptMessage<T>({ waiting, shown, children }: { waiting: boolean; shown: T | null; children(message: T): ReactNode }) {
  const kept = useKept(waiting, shown);
  return (
    <>
      {kept === null ? null : <KeptSpace>{children(kept)}</KeptSpace>}
      {shown === null ? null : children(shown)}
    </>
  );
}

/**
 * The label of a button that has others next to it. While a press waits, the
 * button stays as wide and as tall as the label it had at the press made it,
 * with the one it has now in the middle. That goes for a button next to the
 * pressed one too, whose own label may change meanwhile, as when its
 * countdown ends. The answer's label takes its own room at once.
 */
export function KeptSize({ waiting, children }: { waiting: boolean; children: string }) {
  const [last, setLast] = useState(children);
  if (!waiting && last !== children) setLast(children);
  if (!waiting || last === children) return children;
  return <SizedAs label={last}>{children}</SizedAs>;
}

/**
 * A button's label, in the middle of a button that is as wide and as tall as
 * `label` would make it. For a button whose label changes, given the widest
 * one it ever has: the buttons next to it never move (USE-393).
 *
 * `label` only takes up room, as CSS content: it isn't in the page's text,
 * and `invisible` keeps it from being read as part of the button's name.
 */
export function SizedAs({ label, children }: { label: string; children: string }) {
  return (
    <span data-kept={label} className="grid before:invisible before:[grid-area:1/1] before:content-[attr(data-kept)]">
      {/* No width of its own: only `label` sets the button's. A word a little wider, as "Checking…" is than "Try 1 again", goes past it by as much on each side. */}
      <span className="flex w-0 min-w-full justify-center self-center [grid-area:1/1]">{children}</span>
    </span>
  );
}
