import { describe, expect, it } from "vitest";

import { aboutText, linkWords } from "./fields";
import { queryForms, queryTerms } from "./query";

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

describe("queryForms", () => {
  it("also gives a term's first 3 characters as typed, when stemming leaves less than 3 of 3 or more", () => {
    for (const [typed, stem] of [["ins", "in"], ["obs", "ob"], ["abs", "ab"], ["ans", "an"], ["eas", "ea"], ["ads", "ad"], ["ops", "op"], ["ups", "up"], ["Unli", "un"], ["adding", "ad"], ["ERRED", "er"]]) {
      expect(queryForms(typed), typed).toEqual([{ stem, other: typed.slice(0, 3).toLowerCase() }]);
    }
    expect(queryForms("My INS, ads-ops.example/obs")).toEqual([
      { stem: "in", other: "ins" },
      { stem: "ads-ops.example/obs", other: "ads-ops.example/obs" },
      { stem: "ads-ops.example", other: "ads-ops.example" },
      { stem: "/obs", other: "/obs" },
      { stem: "ad", other: "ads" },
      { stem: "op", other: "ops" },
      { stem: "exampl", other: "exampl" },
      { stem: "ob", other: "obs" },
    ]);
  });

  it("gives every other term its stem alone", () => {
    expect(queryForms("insurance hotels of in go x 12 ක්")).toEqual(queryTerms("insurance hotels of in go x 12 ක්").map((stem) => ({ stem, other: stem })));
    // Two typed characters are no beginning, whatever else of the query is.
    expect(queryForms("ad")).toEqual([{ stem: "ad", other: "ad" }]);
    expect(queryForms("")).toEqual([]);
  });

  it("reads no more of a query than queryTerms does: 200 characters, 12 terms", () => {
    expect(queryForms(`${"x".repeat(196)} adsadsads`)).toEqual([{ stem: "x".repeat(196), other: "x".repeat(196) }, { stem: "ad", other: "ads" }]);
    expect(queryForms(Array.from({ length: 20 }, (_, n) => `word${String.fromCharCode(97 + n)}`).join(" "))).toHaveLength(12);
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
