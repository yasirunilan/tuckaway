import { describe, expect, it } from "vitest";

import { aboutText, linkWords } from "./fields";
import { queryTerms } from "./query";

describe("queryTerms", () => {
  it("cuts the query as typed, then with punctuation as spaces", () => {
    expect(queryTerms("example.com/blog/pricing-guide")).toEqual([
      "example.com/blog/pricing-guide",
      "example.com",
      "/blog/pricing-guide",
      "exampl",
      "com",
      "blog",
      "price",
      "guid",
    ]);
  });

  it("keeps each term once, in the order typed", () => {
    expect(queryTerms("Hotels in Lisbon, hotel")).toEqual(["hotel", "lisbon"]);
  });

  it("keeps at most 12 terms, from the first 200 characters", () => {
    const many = Array.from({ length: 20 }, (_, i) => `word${String.fromCharCode(97 + i)}`).join(" ");
    expect(queryTerms(many)).toHaveLength(12);
    expect(queryTerms(`${"a".repeat(199)} later`)).toEqual(["a".repeat(199)]);
    expect(queryTerms("")).toEqual([]);
  });
});

describe("the search columns' text", () => {
  it("cuts both addresses of a link into runs of letters and digits", () => {
    expect(linkWords("https://www.example.com/blog/pricing-guide", "HTTP://example.org/x?y=1")).toBe("example com blog pricing guide example org x y 1");
    expect(linkWords(null, null)).toBe(" ");
  });

  it("joins the summary and the tags", () => {
    expect(aboutText("A guide.", ["baking", "bread"])).toBe("A guide. baking bread");
    expect(aboutText(null, [])).toBe(" ");
  });
});
