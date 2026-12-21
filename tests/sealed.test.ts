import { describe, expect, it } from "vitest";

import { newWrappedCandidate, openAccountKey, openList, openText, sealedFromDatabase, sealList, sealText, SealedValueError, type ListField, type SearchField, type TextField } from "@/lib/crypto";

import { asBytea, fingerprintOf, madeUpAccountKey, openContent, scrambleVector, sealContent, sealTags, unwrapAccountKey, wrapAccountKey } from "./sealed";

// The tests' own copy of the sealed format (tests/sealed.ts) against the
// app's codec (src/lib/crypto/content.ts), both ways, under the run's
// made-up main key. Database tests plant rows with the copy, so it must
// make exactly what the app opens.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const OTHER_ITEM = "4a3d2b65-0c2f-4d8b-9e3a-7b6c5d4e3f2a";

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

function pair(userId = USER) {
  const made = madeUpAccountKey(userId);
  return { made, app: openAccountKey(userId, wrapAccountKey(made)) };
}

describe("the tests' copy of the sealed format", () => {
  it("wraps a made-up account key that the app opens with the run's main key, for that account only", () => {
    const made = madeUpAccountKey(USER);
    const wrapped = wrapAccountKey(made);
    expect(wrapped.kekId).toBe("k0");
    expect(wrapped.wrapped).toHaveLength(61);
    expect(() => openAccountKey(USER, wrapped)).not.toThrow();
    expect(() => openAccountKey(OTHER_USER, wrapped)).toThrow();
  });

  it("unwraps the key of a row that the app made, for that account only", () => {
    const candidate = newWrappedCandidate(USER);
    const app = openAccountKey(USER, candidate);
    const opened = unwrapAccountKey(USER, candidate);
    expect(openText(app, "items.user_note", ITEM, sealContent(opened, "items.user_note", ITEM, "a note"))).toBe("a note");
    expect(() => unwrapAccountKey(OTHER_USER, candidate)).toThrow();
  });

  it.each(TEXT_FIELDS)("seals %s as the codec opens it, and opens what the codec seals", (field) => {
    const { made, app } = pair();
    const text = `A made-up value, 😀 and ẞ, for ${field}`;
    expect(openText(app, field, ITEM, sealContent(made, field, ITEM, text))).toBe(text);
    const sealed = sealedFromDatabase(sealText(app, field, ITEM, text));
    expect(sealed).not.toBeNull();
    expect(openContent(made, field, ITEM, sealed!).toString("utf8")).toBe(text);
  });

  it.each(LIST_FIELDS)("seals %s as a JSON list the codec opens, and opens the codec's", (field) => {
    const { made, app } = pair();
    const tags = ["one", "two words", "ünïcödé"];
    expect(openList(app, field, ITEM, sealTags(made, field, ITEM, tags))).toEqual(tags);
    const sealed = sealedFromDatabase(sealList(app, field, ITEM, tags));
    expect(JSON.parse(openContent(made, field, ITEM, sealed!).toString("utf8"))).toEqual(tags);
  });

  it("binds a value to its field, its item and its account, as the codec does", () => {
    const { made, app } = pair();
    const sealed = sealContent(made, "items.user_note", ITEM, "bound");
    expect(() => openText(app, "item_content.summary", ITEM, sealed)).toThrow(SealedValueError);
    expect(() => openText(app, "items.user_note", OTHER_ITEM, sealed)).toThrow(SealedValueError);
    const other = pair(OTHER_USER);
    expect(() => openText(other.app, "items.user_note", ITEM, sealContent(made, "items.user_note", ITEM, "bound"))).toThrow(SealedValueError);
  });

  it.each<[SearchField, string]>([
    ["link", "l"],
    ["note", "n"],
    ["title", "t"],
    ["about", "a"],
    ["text", "x"],
  ])("makes a word's fingerprint in the field %s as the app does, from the letter %s", (field, letter) => {
    const { made, app } = pair();
    for (const stem of ["hotel", "කිරිබත්", "ẞ😀", "a:b", ""]) expect(app.fingerprint(field, stem), stem).toBe(fingerprintOf(made, letter, stem));
  });

  it("makes fingerprints that fit an int4, differ by field and by account, and refuse any other field", () => {
    const { app } = pair();
    const fields: SearchField[] = ["link", "note", "title", "about", "text"];
    const all = [app, pair(OTHER_USER).app, pair().app].flatMap((key) => fields.map((field) => key.fingerprint(field, "hotel")));
    expect(new Set(all).size).toBe(15);
    for (const number of all) expect(number).toBe(number | 0);
    for (const field of ["", "l", "body", "constructor"]) expect(() => app.fingerprint(field as SearchField, "hotel")).toThrow(RangeError);
  });

  it.each([1536, 64, 100, 3, 1])("scrambles a vector of %i numbers exactly as the app does", (length) => {
    const { made, app } = pair();
    const vector = Array.from({ length }, (_, k) => Math.sin(k + 1));
    const ours = scrambleVector(made, vector);
    const theirs = app.scramble(vector);
    expect(ours).toHaveLength(theirs.length);
    ours.forEach((value, k) => expect(value).toBeCloseTo(theirs[k], 12));
    // Another account's copy is another rotation (a short one could match by chance).
    if (length >= 64) expect(scrambleVector(madeUpAccountKey(OTHER_USER), vector)).not.toEqual(ours);
  });

  it("writes bytes in the form the database API takes", () => {
    expect(asBytea(Buffer.from([0x01, 0xab, 0x00]))).toBe("\\x01ab00");
    expect(sealedFromDatabase(asBytea(Buffer.from([0x01, 0xab, 0x00])))).toEqual(Buffer.from([0x01, 0xab, 0x00]));
  });
});
