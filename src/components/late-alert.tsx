"use client";

import { useEffect, useRef, useState } from "react";

/** How long after an answer its words are said: after TalkBack's last landing, which came up to about 1 second after the answer. */
export const SAID_AFTER_MS = 2000;
/** How long the words stay in the region. */
export const SAID_FOR_MS = 1500;

/**
 * The visually hidden alert region beside a field, which says the message
 * under the field 2 seconds after it shows (docs/DESIGN.md, "When a field's
 * error is said", USE-362, USE-364). As it shows, focus goes to the field,
 * or to the button after a notice, and TalkBack lands there, and often on the
 * pressed button or the keyboard too. Each landing drops what was waiting to
 * be said, so words said at once are lost.
 * Settings, import and export use it too, for a message whose answer moves
 * focus to a button or link (USE-392), and import for an answer that comes
 * at once, as TalkBack lands on the pressed button (USE-423).
 *
 * Draw it only while there are `words`: gone before the 2 seconds are up,
 * they aren't said. `answer` is what they came with, a new one each time, so
 * the same words given twice are said twice. An answer's words are said
 * once. They leave the region again, so that nobody finds them twice on the
 * page, and a page that was left doesn't say them again when it is shown. If
 * it is left before they were said, the 2 seconds start again then: React
 * runs the clean-up as it hides a page, and the effect as it shows it.
 */
export function LateAlert({ words, answer }: { words: string; answer: object | null }) {
  const [saying, setSaying] = useState(false);
  const said = useRef<{ words: string; answer: object | null }>(null);

  useEffect(() => {
    if (said.current?.words === words && said.current.answer === answer) return;
    let timer = setTimeout(() => {
      said.current = { words, answer };
      setSaying(true);
      timer = setTimeout(() => setSaying(false), SAID_FOR_MS);
    }, SAID_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSaying(false);
    };
  }, [words, answer]);

  return (
    <div role="alert" className="sr-only">
      {saying ? words : null}
    </div>
  );
}
