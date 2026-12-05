import { describe, expect, it } from "vitest";

import { normalizeDescription, type Description } from "./schema";

const reply = (overrides: Partial<Description> = {}): Description => ({
  title: "A title",
  summary: "A summary",
  itemType: "image",
  tags: ["one"],
  extractedText: "text",
  ...overrides,
});

const wellFormed = (text: string) => text === text.toWellFormed();

describe("normalizeDescription", () => {
  it("leaves an ordinary reply as it is", () => {
    expect(normalizeDescription(reply())).toEqual(reply());
  });

  it("cuts each field to its column limit without leaving half of an emoji", () => {
    const result = normalizeDescription(
      reply({
        title: `${"t".repeat(499)}😀`,
        summary: `${"s".repeat(3999)}😀`,
        extractedText: `${"x".repeat(199_999)}😀 and more`,
        tags: [`${"g".repeat(39)}😀`],
      }),
    );
    expect(result.title).toBe("t".repeat(499));
    expect(result.summary).toBe("s".repeat(3999));
    expect(result.extractedText).toBe("x".repeat(199_999));
    expect(result.tags).toEqual(["g".repeat(39)]);
    for (const text of [result.title, result.summary, result.extractedText, ...result.tags]) expect(wellFormed(text)).toBe(true);
  });

  it("removes what the database cannot store: U+0000 and half surrogate pairs", () => {
    const result = normalizeDescription(
      reply({ title: "ti\u0000tle\ud83d", summary: "\udc00sum\u0000mary", extractedText: "read\u0000 out \ud83d of it", tags: ["ta\u0000g"] }),
    );
    for (const text of [result.title, result.summary, result.extractedText, ...result.tags]) {
      expect(text).not.toContain("\u0000");
      expect(wellFormed(text)).toBe(true);
    }
    expect(result.title).toBe("title�");
    expect(result.extractedText).toBe("read out � of it");
    expect(result.tags).toEqual(["tag"]);
  });

  it("keeps the text read out of an image otherwise untouched: line breaks, emoji and other scripts", () => {
    const text = "Line one\n  indented 😀\n\nزبان 日本語";
    expect(normalizeDescription(reply({ extractedText: text })).extractedText).toBe(text);
  });

  it("lower-cases, de-duplicates and caps the tags", () => {
    const tags = ["  Travel ", "travel", "", "two  words", ...Array.from({ length: 30 }, (_, index) => `tag${index}`)];
    const result = normalizeDescription(reply({ tags }));
    expect(result.tags.slice(0, 3)).toEqual(["travel", "two words", "tag0"]);
    expect(result.tags).toHaveLength(20);
  });
});
