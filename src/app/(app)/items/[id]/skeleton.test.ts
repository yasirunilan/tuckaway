import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ItemSkeleton } from "./skeleton";

describe("the item page's loading state", () => {
  // Look A's moment 9 (USE-312): the band crosses every bar, the title's included.
  it("lets the loading band cross every bar it draws", () => {
    const bars = [...renderToStaticMarkup(createElement(ItemSkeleton)).matchAll(/class="([^"]*\bbg-sunken\b[^"]*)"/g)].map((match) => match[1].split(" "));
    // The title, the metadata line and two lines of text.
    expect(bars).toHaveLength(4);
    for (const classes of bars) expect(classes).toContain("loading-bar");
  });
});
