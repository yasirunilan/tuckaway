import { describe, expect, it } from "vitest";

import { cpuMs } from "../../../tests/cpu-time";
import { newWrappedCandidate, openAccountKey } from "./account-key";
import { SEALED_FILE_OVERHEAD } from "@/lib/capture/file-size";

import {
  LIST_LIMITS,
  openFile,
  openList,
  openSmallFile,
  openText,
  SEALED_FILE_LABEL,
  sealedFromDatabase,
  sealFile,
  sealList,
  sealSmallFile,
  sealText,
  SealedValueError,
  type ListField,
  type SealedFile,
  type SealedSmallFile,
  type SealedHex,
  type TextField,
} from "./content";
import { ENVELOPE_OVERHEAD } from "./envelope";

// The codec for sealed content (USE-136, decision 125), under the run's
// made-up main key (tests/content-key-setup.ts). Every key is made here.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const OTHER_ITEM = "4a3d2b65-0c2f-4d8b-9e3a-7b6c5d4e3f2a";

const keyOf = (user: string) => openAccountKey(user, newWrappedCandidate(user));

const TEXT_FIELDS: TextField[] = [
  "items.source_url",
  "items.final_url",
  "items.user_note",
  "items.shared_title",
  "item_content.title",
  "item_content.summary",
  "item_content.item_type",
  "item_content.extracted_text",
  "item_content.owner_title",
];
const LIST_FIELDS: ListField[] = ["item_content.tags", "item_content.owner_tags_added", "item_content.owner_tags_removed"];

/** The bytes of a sealed value as the database would hand them back. */
const bytesOf = (sealed: string) => sealedFromDatabase(sealed)!;

describe("text", () => {
  it.each(TEXT_FIELDS)("opens to exactly what was sealed for %s", (field) => {
    const key = keyOf(A);
    for (const text of ["plain", "", "😀 ẞ ස and a\nline break", "﻿starts with a byte order mark", "\u0000 NUL inside"]) {
      expect(openText(key, field, ITEM, bytesOf(sealText(key, field, ITEM, text)))).toBe(text);
    }
  });

  it("is written in the database API's bytea form, 29 bytes longer than its UTF-8, a new IV each time", () => {
    const key = keyOf(A);
    const first = sealText(key, "items.user_note", ITEM, "héllo");
    expect(first).toMatch(/^\\x01[0-9a-f]+$/);
    expect(bytesOf(first)).toHaveLength(Buffer.byteLength("héllo") + 29);
    expect(sealText(key, "items.user_note", ITEM, "héllo")).not.toBe(first);
  });

  it("does not open for another field, item, account or key", () => {
    const key = keyOf(A);
    const sealed = bytesOf(sealText(key, "items.user_note", ITEM, "a made-up note"));
    expect(() => openText(key, "item_content.summary", ITEM, sealed)).toThrow(SealedValueError);
    expect(() => openText(key, "items.user_note", OTHER_ITEM, sealed)).toThrow(SealedValueError);
    expect(() => openText(keyOf(B), "items.user_note", ITEM, sealed)).toThrow(SealedValueError);
    // The same account, another key: a planted or replaced key row.
    expect(() => openText(keyOf(A), "items.user_note", ITEM, sealed)).toThrow(SealedValueError);
  });

  it.each([
    ["a byte of the IV", 5],
    ["a byte of the tag", 20],
    ["a byte of the body", 31],
  ])("does not open with %s changed", (_what, at) => {
    const key = keyOf(A);
    const sealed = bytesOf(sealText(key, "items.user_note", ITEM, "a made-up note"));
    const changed = Buffer.from(sealed);
    changed[at] ^= 0x01;
    expect(() => openText(key, "items.user_note", ITEM, changed)).toThrow(SealedValueError);
  });

  it("does not open 28 bytes, a first byte other than 1, or nothing", () => {
    const key = keyOf(A);
    const sealed = bytesOf(sealText(key, "items.user_note", ITEM, ""));
    expect(() => openText(key, "items.user_note", ITEM, sealed.subarray(0, 28))).toThrow(SealedValueError);
    const version = Buffer.from(sealed);
    version[0] = 0x02;
    expect(() => openText(key, "items.user_note", ITEM, version)).toThrow(SealedValueError);
    expect(() => openText(key, "items.user_note", ITEM, Buffer.alloc(0))).toThrow(SealedValueError);
  });

  it("refuses bytes that are not UTF-8, even sealed with the right key, field and item", () => {
    const key = keyOf(A);
    for (const bytes of [[0xff], [0xc3], [0xed, 0xa0, 0x80], [0x61, 0xe2, 0x82]]) {
      const sealed = key.seal("items.user_note", ITEM, Buffer.from(bytes));
      expect(() => openText(key, "items.user_note", ITEM, sealed)).toThrow(SealedValueError);
    }
  });

  it("carries nothing of the value or the key in its error", () => {
    const key = keyOf(A);
    const sealed = bytesOf(sealText(key, "items.user_note", ITEM, "secret-made-up-note"));
    const failure = (() => {
      try {
        openText(keyOf(B), "items.user_note", ITEM, sealed);
      } catch (error) {
        return error as Error;
      }
    })();
    expect(failure).toBeInstanceOf(SealedValueError);
    expect(failure?.message).toBe("sealed content can't be read");
    expect(JSON.stringify(failure)).not.toMatch(/secret|01[0-9a-f]{20}/);
  });

  it("passes on a field or item id that is not in its fixed form: the caller's bug, not an unreadable value", () => {
    const key = keyOf(A);
    const sealed = bytesOf(sealText(key, "items.user_note", ITEM, "x"));
    expect(() => openText(key, "items.user_note", ITEM.toUpperCase(), sealed)).toThrow(RangeError);
    expect(() => openText(key, "items.nothing" as TextField, ITEM, sealed)).toThrow(RangeError);
    expect(() => openList(key, "items.nothing" as ListField, ITEM, sealed)).toThrow(RangeError);
  });
});

describe("lists", () => {
  it.each(LIST_FIELDS)("opens %s to the list that was sealed, up to its count", (field) => {
    const key = keyOf(A);
    const full = Array.from({ length: LIST_LIMITS[field] }, (_, index) => `tag ${index} "quoted" \u0001`);
    for (const list of [[], ["one"], full]) {
      expect(openList(key, field, ITEM, bytesOf(sealList(key, field, ITEM, list)))).toEqual(list);
    }
  });

  it("holds the limits of the columns: 20, 20 and 40", () => {
    expect(LIST_LIMITS).toEqual({ "item_content.tags": 20, "item_content.owner_tags_added": 20, "item_content.owner_tags_removed": 40 });
  });

  it.each([
    ["not an array", '{"tags":["a"]}'],
    ["a string", '"a"'],
    ["a number in it", '["a",1]'],
    ["a null in it", '["a",null]'],
    ["a list in it", '["a",["b"]]'],
    ["trailing text", '["a"]x'],
    ["not JSON", "a, b"],
    ["nothing", ""],
  ])("refuses a sealed value that is %s", (_what, text) => {
    const key = keyOf(A);
    const sealed = key.seal("item_content.tags", ITEM, Buffer.from(text, "utf8"));
    expect(() => openList(key, "item_content.tags", ITEM, sealed)).toThrow(SealedValueError);
  });

  it.each(LIST_FIELDS)("refuses %s with one entry more than its column holds", (field) => {
    const key = keyOf(A);
    const over = JSON.stringify(Array.from({ length: LIST_LIMITS[field] + 1 }, (_, index) => `t${index}`));
    expect(() => openList(key, field, ITEM, key.seal(field, ITEM, Buffer.from(over, "utf8")))).toThrow(SealedValueError);
  });

  it("is not sealed when it would not open: too many entries, or an entry that is not text", () => {
    const key = keyOf(A);
    expect(() => sealList(key, "item_content.tags", ITEM, Array.from({ length: 21 }, () => "t"))).toThrow(RangeError);
    expect(() => sealList(key, "item_content.tags", ITEM, [1 as unknown as string])).toThrow(RangeError);
  });

  it("does not open as another list field, or as text of another field", () => {
    const key = keyOf(A);
    const sealed = bytesOf(sealList(key, "item_content.owner_tags_added", ITEM, ["a"]));
    expect(() => openList(key, "item_content.owner_tags_removed", ITEM, sealed)).toThrow(SealedValueError);
    expect(() => openText(key, "item_content.owner_title", ITEM, sealed)).toThrow(SealedValueError);
  });
});

describe("sealedFromDatabase", () => {
  it.each([
    ["good hex", "\\x01ab", Buffer.from([0x01, 0xab])],
    ["upper case", "\\x01AB", null],
    ["an odd length", "\\x01a", null],
    ["no \\x", "01ab", null],
    ["\\x alone", "\\x", null],
    ["a character that is not hex", "\\x01ag", null],
    ["a space", "\\x01 ab", null],
    ["a number", 1, null],
    ["null", null, null],
    ["undefined", undefined, null],
    ["bytes", Buffer.from([1]), null],
  ])("reads %s", (_what, value, bytes) => {
    expect(sealedFromDatabase(value)).toEqual(bytes);
  });

  it("reads the largest value a column holds, 800,029 bytes, quickly", () => {
    const value = `\\x01${"ab".repeat(800_028)}`;
    expect(sealedFromDatabase(value)).toHaveLength(800_029);
    // This thread's CPU time, which a busy machine does not stretch as it
    // does the wall clock (USE-158).
    expect(cpuMs(() => sealedFromDatabase(value))).toBeLessThan(500);
  });
});

describe("SealedHex", () => {
  it("is made only by sealing: a plain string is not one", () => {
    const key = keyOf(A);
    const sealed: SealedHex<"items.user_note"> = sealText(key, "items.user_note", ITEM, "x");
    // @ts-expect-error A plain string is not a sealed value.
    const plain: SealedHex<"items.user_note"> = "\\x01";
    // @ts-expect-error A value sealed for one field is not one for another.
    const other: SealedHex<"item_content.summary"> = sealed;
    expect([plain, other]).toHaveLength(2);
  });
});

describe("stored images (USE-140)", () => {
  const image = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("MADE-UP-MARKER and some picture bytes")]);

  it("seals a file whole, 29 bytes longer, with a new IV each time, and opens it to exactly what was sealed", () => {
    const key = keyOf(A);
    const one = sealFile(key, ITEM, image);
    const two = sealFile(key, ITEM, image);
    expect(one.length).toBe(image.length + 29);
    expect(one[0]).toBe(0x01);
    expect(one.equals(two)).toBe(false);
    expect(one.includes(Buffer.from("MADE-UP-MARKER"))).toBe(false);
    expect(openFile(key, ITEM, one).equals(image)).toBe(true);
    expect(openFile(key, ITEM, sealFile(key, ITEM, new Uint8Array(0)))).toHaveLength(0);
  });

  it.each([
    ["another item", () => openFile(keyOf(A), OTHER_ITEM, sealFile(keyOf(A), ITEM, image))],
    ["another account", () => openFile(keyOf(B), ITEM, sealFile(keyOf(A), ITEM, image))],
    ["another field: a note sealed with the same key and item", () => {
      const key = keyOf(A);
      return openFile(key, ITEM, bytesOf(sealText(key, "items.user_note", ITEM, "a note")));
    }],
    ["a plain picture, as stored before USE-140", () => openFile(keyOf(A), ITEM, image)],
    ["a changed byte", () => {
      const key = keyOf(A);
      const sealed = Buffer.from(sealFile(key, ITEM, image));
      sealed[40] ^= 1;
      return openFile(key, ITEM, sealed);
    }],
  ])("refuses a file for %s with SealedValueError", (_name, open) => {
    expect(open).toThrow(SealedValueError);
  });

  it("binds a file to `storage.items`: it opens as no text field", () => {
    const key = keyOf(A);
    expect(() => openText(key, "items.user_note", ITEM, sealFile(key, ITEM, Buffer.from("a note")))).toThrow(SealedValueError);
  });

  it("passes a malformed id through as the caller's fault", () => {
    expect(() => sealFile(keyOf(A), "not-an-id", image)).toThrow(RangeError);
    expect(() => openFile(keyOf(A), "not-an-id", sealFile(keyOf(A), ITEM, image))).toThrow(RangeError);
  });

  it("is made only by sealFile: plain bytes are not a SealedFile", () => {
    const sealed: SealedFile = sealFile(keyOf(A), ITEM, image);
    // @ts-expect-error Plain bytes are not a sealed file.
    const plain: SealedFile = Buffer.from(image);
    // @ts-expect-error A sealed column value is not a sealed file.
    const column: SealedFile = sealText(keyOf(A), "items.user_note", ITEM, "x");
    expect([sealed, plain, column]).toHaveLength(3);
  });

  it("holds the browser's number for the overhead equal to the format's, and stores every file with one label", () => {
    expect(SEALED_FILE_OVERHEAD).toBe(ENVELOPE_OVERHEAD);
    expect(SEALED_FILE_LABEL).toBe("application/octet-stream");
  });
});

describe("small copies (USE-115)", () => {
  const small = Buffer.concat([Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP", "latin1"), Buffer.from("MADE-UP-SMALL-MARKER and some picture bytes")]);

  it("seals a small copy whole, 29 bytes longer, and opens it to exactly what was sealed", () => {
    const key = keyOf(A);
    const sealed = sealSmallFile(key, ITEM, small);
    expect(sealed.length).toBe(small.length + 29);
    expect(sealed[0]).toBe(0x01);
    expect(sealed.includes(Buffer.from("MADE-UP-SMALL-MARKER"))).toBe(false);
    expect(openSmallFile(key, ITEM, sealed).equals(small)).toBe(true);
  });

  // Its own field: an original never opens as a small copy, nor a small copy as an original.
  it.each([
    ["the original's own sealed bytes", () => openSmallFile(keyOf(A), ITEM, sealFile(keyOf(A), ITEM, small))],
    ["another item's small copy", () => openSmallFile(keyOf(A), OTHER_ITEM, sealSmallFile(keyOf(A), ITEM, small))],
    ["another account's small copy", () => openSmallFile(keyOf(B), ITEM, sealSmallFile(keyOf(A), ITEM, small))],
    ["a small copy opened as the original", () => openFile(keyOf(A), ITEM, sealSmallFile(keyOf(A), ITEM, small))],
    ["plain bytes", () => openSmallFile(keyOf(A), ITEM, small)],
    ["a changed byte", () => {
      const key = keyOf(A);
      const sealed = Buffer.from(sealSmallFile(key, ITEM, small));
      sealed[40] ^= 1;
      return openSmallFile(key, ITEM, sealed);
    }],
  ])("refuses %s with SealedValueError", (_name, open) => {
    expect(open).toThrow(SealedValueError);
  });

  it("passes a malformed id through as the caller's fault", () => {
    expect(() => sealSmallFile(keyOf(A), "not-an-id", small)).toThrow(RangeError);
    expect(() => openSmallFile(keyOf(A), "not-an-id", sealSmallFile(keyOf(A), ITEM, small))).toThrow(RangeError);
  });

  it("is made only by sealSmallFile: an original's sealed file is not a sealed small copy", () => {
    const sealed: SealedSmallFile = sealSmallFile(keyOf(A), ITEM, small);
    // @ts-expect-error An original's sealed file is not a small copy.
    const original: SealedSmallFile = sealFile(keyOf(A), ITEM, small);
    // @ts-expect-error Nor is a small copy an original's.
    const back: SealedFile = sealed;
    expect([sealed, original, back]).toHaveLength(3);
  });
});
