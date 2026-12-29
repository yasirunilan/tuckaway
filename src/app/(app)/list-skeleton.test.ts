import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ListSkeleton } from "./list-skeleton";

describe("the loading list", () => {
  it("pads its placeholder rows as the rows they stand in for, 12px in on desktop", () => {
    const rows = [...renderToStaticMarkup(createElement(ListSkeleton)).matchAll(/<li [^>]*class="([^"]*)"/g)].map((match) => match[1].split(" "));
    expect(rows).toHaveLength(6);
    for (const classes of rows) {
      expect(classes).toEqual(expect.arrayContaining(["px-4", "md:px-3"]));
      expect(classes).not.toContain("md:px-0");
    }
  });

  it("draws each row's picture 64px, as the rows' tiles and pictures are, at any text size (USE-323)", () => {
    const squares = [...renderToStaticMarkup(createElement(ListSkeleton)).matchAll(/<li [^>]*>[\s\S]*?<\/li>/g)].map(([row]) => row.match(/class="([^"]*\bsize-[^"]*)"/)?.[1].split(" "));
    expect(squares).toHaveLength(6);
    for (const classes of squares) expect(classes).toEqual(expect.arrayContaining(["size-[64px]", "shrink-0", "rounded-control"]));
  });

  it("ends each row with the space the real rows keep for a Delete with a mouse, so the squares stand where the pictures will (USE-379)", () => {
    const rows = [...renderToStaticMarkup(createElement(ListSkeleton)).matchAll(/<li [^>]*>([\s\S]*?)<\/li>/g)].map(([, row]) => row);
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row).toMatch(/<span class="loading-bar size-\[64px\][^"]*"><\/span><span data-delete-space="" class="hidden shrink-0 fine:block fine:size-\[48px\]"><\/span>$/);
  });

  // Look A's moment 9 (USE-312): the band crosses every bar, the search box's included.
  it("lets the loading band cross every bar it draws", () => {
    const bars = [...renderToStaticMarkup(createElement(ListSkeleton)).matchAll(/class="([^"]*\bbg-sunken\b[^"]*)"/g)].map((match) => match[1].split(" "));
    // The search box, then a title, a line of metadata and a picture for each of the six rows.
    expect(bars).toHaveLength(1 + 6 * 3);
    for (const classes of bars) expect(classes).toContain("loading-bar");
  });
});
