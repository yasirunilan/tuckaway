import { describe, expect, it } from "vitest";

import { checkAad, CONTENT_FIELDS, contentAad, isContentField, KEK_ID, wrapAad, type ContentField } from "./fields";

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";

describe("what a sealed value is bound to (USE-134)", () => {
  it("writes each binding in its fixed form", () => {
    expect(wrapAad("k1", USER).toString()).toBe(`tuckaway:1:account-key:k1:${USER}`);
    expect(checkAad("k12").toString()).toBe("tuckaway:1:content-key-check:k12");
    expect(contentAad("items.user_note", USER, ITEM).toString()).toBe(`tuckaway:1:items.user_note:${USER}:${ITEM}`);
  });

  it("closes the list of fields to the places content is stored", () => {
    expect([...CONTENT_FIELDS]).toEqual([
      "items.source_url",
      "items.final_url",
      "items.user_note",
      "items.shared_title",
      "item_content.title",
      "item_content.summary",
      "item_content.item_type",
      "item_content.tags",
      "item_content.extracted_text",
      "item_content.owner_title",
      "item_content.owner_tags_added",
      "item_content.owner_tags_removed",
      "storage.items",
      "storage.items.small",
    ]);
    // No field holds the separator, so no two bindings can read the same.
    for (const field of CONTENT_FIELDS) expect(field).not.toContain(":");
    expect(isContentField("items.user_note")).toBe(true);
    expect(isContentField("items.status")).toBe(false);
  });

  it.each([
    ["a field that is not on the list", () => contentAad("items.status" as ContentField, USER, ITEM)],
    ["a field with the separator in it", () => contentAad("items.user_note:x" as ContentField, USER, ITEM)],
    ["a user id in capitals", () => contentAad("items.user_note", ITEM.toUpperCase(), USER)],
    ["an item id with braces", () => contentAad("items.user_note", USER, `{${ITEM}}`)],
    ["an item id with the separator in it", () => contentAad("items.user_note", USER, `${ITEM}:x`)],
    ["an empty item id", () => contentAad("items.user_note", USER, "")],
    ["a key id that is not k and digits", () => wrapAad("K1", USER)],
    ["a key id of four digits", () => checkAad("k1234")],
    ["a key id with a leading zero, in a wrapped key's binding", () => wrapAad("k01", USER)],
    ["a key id with a leading zero, in the check value's binding", () => checkAad("k01")],
    ["zero written twice", () => checkAad("k00")],
    ["a user id that is not one", () => wrapAad("k1", "me")],
  ])("refuses %s, naming no value", (_name, build) => {
    expect(build).toThrow(new RangeError("A key id, field or id is not in its fixed form."));
  });
});

// One written form for a main key's id (USE-153, decision 124): changing the
// main key (USE-142) picks the key that opens a row by its id, as text.
describe("a main key's id", () => {
  it.each(["k0", "k1", "k9", "k10", "k999"])("takes %s", (id) => {
    expect(KEK_ID.test(id)).toBe(true);
    expect(checkAad(id).toString()).toBe(`tuckaway:1:content-key-check:${id}`);
  });

  it.each(["k", "k00", "k01", "k001", "k010", "k1000", "K1", " k1", "k1 ", "k1\n", "k-1", "k+1", "k1.5", "k٣"])("refuses %j", (id) => {
    expect(KEK_ID.test(id)).toBe(false);
  });
});
