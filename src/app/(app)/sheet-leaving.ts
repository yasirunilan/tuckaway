"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/**
 * What a sheet draws (USE-332; docs/DESIGN.md, look A's moment 5): `now`
 * while it is open; while it slides out after closing, what it drew at its
 * last moment open, so it doesn't empty or change its words on the way out;
 * and null once it has gone.
 *
 * It has gone when the transitions the close started on the dialog itself
 * (its `sheet-motion` class) have ended: read after the commit that closed it,
 * once that commit's effects, the dialog's close() among them, have all run.
 * With nothing moving, as in a browser without `overlay`, where a closed
 * dialog vanishes at once, it has gone at once. Opening again part way down
 * draws `now` straight away.
 *
 * What was kept is let go as the sheet goes and as the page is hidden, so a
 * token or a setup key is never held past its slide. `now`'s fields are
 * compared one by one, so each must be a prop, a state value or a plain
 * value, never an object made during the render: a new one each time would
 * be kept again on every render, without end.
 */
export function useLeavingSheet<T extends object>(dialog: RefObject<HTMLDialogElement | null>, open: boolean, now: T): T | null {
  const [kept, setKept] = useState<T | null>(open ? now : null);
  const [wasOpen, setWasOpen] = useState(open);
  const [leaving, setLeaving] = useState(false);
  // Taken during the render, as the add sheet's `leaving` is (USE-311).
  if (open && (kept === null || !sameFields(kept, now))) setKept(now);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open);
  }

  useEffect(() => {
    if (!leaving) return;
    let live = true;
    const gone = () => {
      if (!live) return;
      setLeaving(false);
      setKept(null);
    };
    queueMicrotask(() => {
      const moving = dialog.current?.getAnimations?.().filter((animation) => animation.playState !== "finished") ?? [];
      if (moving.length === 0) gone();
      // A movement turned round by opening again rejects `finished`. By then,
      // and once the page is hidden, `live` is false, so it ends nothing.
      else void Promise.allSettled(moving.map((animation) => animation.finished)).then(gone);
    });
    return () => {
      live = false;
    };
  }, [leaving, dialog]);

  // Hiding the page (the router keeps it) lets go of what was kept.
  useLayoutEffect(
    () => () => {
      setLeaving(false);
      setKept(null);
    },
    [],
  );

  if (open) return now;
  return leaving ? kept : null;
}

function sameFields(a: object, b: object): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
