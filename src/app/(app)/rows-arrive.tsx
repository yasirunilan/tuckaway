"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * What takes the loading bars' place, fading in over 100ms as it does (look
 * A's moment 9; `.rows-arrive` in src/app/globals.css), and at once with
 * reduced motion: home's rows, or what shows in their place, and the item
 * page's "Couldn't load this item". The fade is in CSS, so it also plays when the server's
 * answer comes in before the page's script runs. It plays once: the class
 * goes when it has played, so a page the router kept, hidden, doesn't fade
 * again when it is shown.
 */
export function RowsArrive({ children }: { children: ReactNode }) {
  const [arriving, setArriving] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // It played before the page's script ran, or there was none to play.
    const element = box.current;
    if (element && (typeof element.getAnimations !== "function" || element.getAnimations().length === 0)) setArriving(false);
  }, []);
  return (
    <div
      ref={box}
      className={arriving ? "rows-arrive" : undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setArriving(false);
      }}
    >
      {children}
    </div>
  );
}
