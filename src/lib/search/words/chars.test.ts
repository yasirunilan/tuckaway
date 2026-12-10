import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { CHAR_TABLE_DIGEST } from "./char-table";
import { charClass, charTableRows, DIGIT, HEX_DIGIT, JOINER, LETTER, lowerWord, SPACE } from "./chars";

describe("charClass", () => {
  it("knows ASCII as the C library does", () => {
    expect(charClass("a".codePointAt(0)!)).toBe(LETTER | HEX_DIGIT);
    expect(charClass("z".codePointAt(0)!)).toBe(LETTER);
    expect(charClass("7".codePointAt(0)!)).toBe(DIGIT | HEX_DIGIT);
    expect(charClass(" ".codePointAt(0)!)).toBe(SPACE);
    expect(charClass("\t".codePointAt(0)!)).toBe(SPACE);
    expect(charClass("-".codePointAt(0)!)).toBe(0);
  });

  it("takes the rest from the database's tables, not from Unicode's categories", () => {
    expect(charClass(0xe9)).toBe(LETTER); // é
    expect(charClass(0x0d9a)).toBe(LETTER); // Sinhala ka
    expect(charClass(0x0dca)).toBe(JOINER); // Sinhala virama
    expect(charClass(0x200d)).toBe(JOINER); // zero-width joiner
    expect(charClass(0x0301)).toBe(JOINER); // combining acute accent
    expect(charClass(0x3000)).toBe(SPACE); // ideographic space
    // A no-break space is neither a space nor a letter to the parser.
    expect(charClass(0xa0)).toBe(0);
    expect(charClass(0x1f600)).toBe(0);
  });

  it("gives nothing past the end of the text or of Unicode", () => {
    expect(charClass(-1)).toBe(0);
    expect(charClass(0x110000)).toBe(0);
  });

  it("is the table its digest names", () => {
    expect(createHash("sha256").update(charTableRows().join(",")).digest("hex")).toBe(CHAR_TABLE_DIGEST);
  });
});

describe("lowerWord", () => {
  it("lower-cases one character at a time, as Postgres's dictionaries do", () => {
    // toLowerCase() would give a final sigma, and a dot above the i.
    expect(lowerWord("ΣΟΦΟΣ")).toBe("σοφοσ");
    expect(lowerWord("İSTANBUL")).toBe("istanbul");
    expect(lowerWord("ẞ")).toBe("ß");
    expect(lowerWord("CAFÉ")).toBe("café");
    expect(lowerWord("Hello")).toBe("hello");
    expect(lowerWord("කිරිබත්")).toBe("කිරිබත්");
  });
});
