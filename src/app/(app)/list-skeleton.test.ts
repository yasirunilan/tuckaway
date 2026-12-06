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
});
