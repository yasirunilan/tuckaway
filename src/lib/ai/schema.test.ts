import { describe, expect, it } from "vitest";

import { INSTRUCTIONS } from "./item-message";
import { describeSchema, ITEM_TYPE_DEFINITIONS, ITEM_TYPES, normalizeDescription, type Description } from "./schema";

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

  // The owner's rule of 5 December 2026: tags are in English. A tag with a
  // letter of another script is dropped, never translated.
  it("drops a tag that holds a letter of a script other than Latin, and keeps the rest in their order", () => {
    const tags = ["කන්ද", "hiking", "東京", "Café", "مدينة", "c++", "කන්ද hill", "node.js", "hiking", "3D  printing", "πr²"];
    expect(normalizeDescription(reply({ tags })).tags).toEqual(["hiking", "café", "c++", "node.js", "3d printing"]);
  });

  it("counts only the tags it keeps towards the cap", () => {
    const tags = [...Array.from({ length: 30 }, (_, index) => `ටැග්${index}`), ...Array.from({ length: 25 }, (_, index) => `tag${index}`)];
    const result = normalizeDescription(reply({ tags }));
    expect(result.tags).toHaveLength(20);
    expect(result.tags[0]).toBe("tag0");
  });

  it("stores one kind of line break in the summary and the text read out of an image", () => {
    const result = normalizeDescription(reply({ summary: "one\r\ntwo\rthree\n", extractedText: "a\r\nb\rc\r\n\r\nd" }));
    expect(result.summary).toBe("one\ntwo\nthree");
    expect(result.extractedText).toBe("a\nb\nc\n\nd");
  });

  it("keeps ten lines of terminal text exactly: the blank line, the indentation and the trailing spaces", () => {
    const terminal = ["$ ls -la", "total 12", "drwxr-xr-x  2 sam  staff  64 Dec  7 09:00 .", "", "$ cat notes.txt", "    indented line", "\tafter a tab", "trailing spaces   ", "$ echo done", "done"].join("\n");
    expect(terminal.split("\n")).toHaveLength(10);
    expect(normalizeDescription(reply({ extractedText: terminal })).extractedText).toBe(terminal);
  });
});

describe("the item types", () => {
  it("are the same 14 values that are stored, in their tie-break order", () => {
    expect(new Set(ITEM_TYPES)).toEqual(
      new Set(["article", "video", "product", "recipe", "place", "event", "receipt", "conversation", "code", "document", "social_post", "image", "note", "other"]),
    );
    expect(ITEM_TYPES).toHaveLength(14);
    expect(ITEM_TYPES[0]).toBe("receipt");
    expect(ITEM_TYPES.at(-1)).toBe("other");
    expect(describeSchema.shape.itemType.options).toEqual([...ITEM_TYPES]);
  });

  it("each have one definition of one sentence", () => {
    expect(Object.keys(ITEM_TYPE_DEFINITIONS).sort()).toEqual([...ITEM_TYPES].sort());
    for (const type of ITEM_TYPES) {
      const definition = ITEM_TYPE_DEFINITIONS[type];
      expect(definition, type).toMatch(/^[A-Z][^]*\.$/);
      expect(definition.slice(0, -1), type).not.toMatch(/[.!?](\s|$)/);
    }
  });

  it("are listed in the instructions in this order with their definitions, followed by the rules for choosing", () => {
    const lines = ITEM_TYPES.map((type) => `- ${type}: ${ITEM_TYPE_DEFINITIONS[type]}`);
    expect(INSTRUCTIONS).toContain(lines.join("\n"));
    const after = INSTRUCTIONS.slice(INSTRUCTIONS.indexOf(lines.at(-1)!));
    expect(after).toMatch(/by what it shows and not by how it was saved: a screenshot of a chat is a conversation, and a screenshot of a receipt is a receipt\./);
    expect(after).toMatch(/When two types fit equally well, choose the one that comes first in the list\./);
    expect(after).toMatch(/A note saved in the app is always "note"\./);
  });
});

describe("the instructions", () => {
  it("carry the owner's language rule, the line rule for text in an image, and the field order", () => {
    expect(INSTRUCTIONS).toMatch(/Write the title and the summary in the item's own language, in the script it uses\./);
    expect(INSTRUCTIONS).toMatch(/Write every tag in English, whatever the item's language/);
    expect(INSTRUCTIONS).toMatch(/one line of the picture per line, each line ending with a line break/);
    expect(INSTRUCTIONS).toMatch(/Never call a note an article or a web page, and never describe the JSON object/);
    expect(INSTRUCTIONS.trimEnd().endsWith("Write the fields in the order they are defined, with the text read out of the item last.")).toBe(true);
  });

  it("do not ask the model to explain its choices, which a provider's safety system may decline", () => {
    expect(INSTRUCTIONS).not.toMatch(/\b(explain|reasoning|justify|think step)/i);
  });

  it("are also written into the field descriptions sent with the schema, in case a provider drops the instructions' detail", () => {
    const sent = JSON.stringify(describeSchema.toJSONSchema());
    for (const rule of ["item's own language", "in English whatever the item's language", "one line of the picture per line", "never call it an article or a web page"]) expect(sent).toContain(rule);
    expect(Object.keys(describeSchema.shape).at(-1)).toBe("extractedText");
  });
});
