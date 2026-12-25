import type { Ref } from "react";

import { KIND_WORD } from "@/lib/items/detail-view";
import type { ItemKind } from "@/lib/items/summary";

/**
 * The item page's heading, the `h1`: the same element, words and accessible
 * name in the loaded page and in its first frame at a tap (USE-313), so
 * nothing about it changes when the server's answer takes the first frame's
 * place with the same words. The kind's word is read out before the words.
 * Saved words sit in <bdi>; an item that can't be read (USE-136) has the
 * app's fixed words instead. `focusable`: focus can be put on it from script,
 * as the loaded page does. The first frame's takes no focus.
 */
export function ItemHeading({ kind, words, unreadable = false, focusable = false, ref }: { kind: ItemKind; words: string; unreadable?: boolean; focusable?: boolean; ref?: Ref<HTMLHeadingElement> }) {
  return (
    <h1 ref={ref} tabIndex={focusable ? -1 : undefined} className={`font-serif text-heading font-medium ${unreadable ? "" : "wrap-anywhere "}outline-none`}>
      <span className="sr-only">{KIND_WORD[kind]}: </span>
      {unreadable ? words : <bdi>{words}</bdi>}
    </h1>
  );
}
