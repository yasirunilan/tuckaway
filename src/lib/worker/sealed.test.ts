import { describe, expect, it } from "vitest";

import { openAccountKey, sealedFromDatabase } from "@/lib/crypto";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { asBytea, fingerprintOf, madeUpAccountKey, openContent, sealContent, sealTags, wrapAccountKey } from "../../../tests/sealed";
import { EnrichError } from "./errors";
import { openItem, openOwnerValues, sealDescription, shownWords } from "./sealed";

// What a description is stored as (USE-137), checked against the tests' own
// copy of the sealed format and the fingerprints (tests/sealed.ts).

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "33333333-3333-4333-8333-333333333333";
const account = madeUpAccountKey(USER);
const key = openAccountKey(USER, wrapAccountKey(account));
const other = madeUpAccountKey(USER);

const content = (change: Partial<Parameters<typeof sealDescription>[1]> = {}): Parameters<typeof sealDescription>[1] => ({
  key,
  item: { userNote: "lantern", sourceUrl: "https://saved.example/orchard" },
  title: "Harbour",
  summary: "A quiet walk",
  itemType: "article",
  tags: ["travel"],
  extractedText: "The page text",
  model: "test/describe",
  finalUrl: "https://landed.example/meadow",
  ...change,
});

const opened = (field: string, sealed: string | null) => (sealed === null ? null : openContent(account, field, ITEM, sealedFromDatabase(sealed)!).toString("utf8"));
const word = (letter: string, stem: string, owner = account) => fingerprintOf(owner, letter, stem);

describe("sealDescription", () => {
  it("seals each field for its own column and the item, and names the model", () => {
    const sealed = sealDescription(ITEM, content());
    expect({
      title: opened("item_content.title", sealed.p_title_sealed),
      summary: opened("item_content.summary", sealed.p_summary_sealed),
      type: opened("item_content.item_type", sealed.p_item_type_sealed),
      tags: opened("item_content.tags", sealed.p_tags_sealed),
      text: opened("item_content.extracted_text", sealed.p_extracted_text_sealed),
      finalUrl: opened("items.final_url", sealed.p_final_url_sealed),
    }).toEqual({ title: "Harbour", summary: "A quiet walk", type: "article", tags: '["travel"]', text: "The page text", finalUrl: "https://landed.example/meadow" });
    expect(sealed).toMatchObject({ p_model: "test/describe", p_words_version: TOKENIZER_VERSION });
    expect(JSON.stringify(sealed)).not.toMatch(/harbour|quiet|article|travel|page text|landed|lantern|orchard/i);
  });

  it("stores nothing for a summary, text or final address there is none of, and no tags as a sealed list of none", () => {
    const sealed = sealDescription(ITEM, content({ summary: null, extractedText: null, finalUrl: null, tags: [] }));
    expect(sealed).toMatchObject({ p_summary_sealed: null, p_extracted_text_sealed: null, p_final_url_sealed: null, p_text_words: [] });
    expect(opened("item_content.tags", sealed.p_tags_sealed)).toBe("[]");
  });

  it("makes the words of the note, of both addresses and of the text, with the account's own key", () => {
    const sealed = sealDescription(ITEM, content());
    for (const number of [word("n", "lantern"), word("l", "orchard"), word("l", "meadow")]) expect(sealed.p_own_words).toContain(number);
    expect(sealed.p_text_words).toContain(word("x", "page"));
    expect(sealed.p_own_words).not.toContain(word("n", "lantern", other));
    // An image with no note and no address has words of its own all the same: none.
    expect(sealDescription(ITEM, content({ item: { userNote: null, sourceUrl: null }, finalUrl: null })).p_own_words).toEqual([]);
  });
});

describe("openItem", () => {
  const item = { id: ITEM, userId: USER, kind: "link" as const, sourceUrl: null, filePath: null, userNote: null, skipAi: false };
  const sealed = (field: string, value: string, owner = account, id = ITEM) => asBytea(sealContent(owner, field, id, value));

  it("opens a sealed link and note, each for its own field and the item", async () => {
    const opened = await openItem(key, { ...item, sourceUrlSealed: sealed("items.source_url", "https://saved.example/"), userNoteSealed: sealed("items.user_note", "lantern") });
    expect(opened).toMatchObject({ sourceUrl: "https://saved.example/", userNote: "lantern" });
  });

  it("never passes on a readable link or note, and passes on one with neither as it is (USE-143)", async () => {
    expect(await openItem(key, { ...item, sourceUrl: "https://saved.example/", userNote: "lantern" })).toMatchObject({ sourceUrl: null, userNote: null });
    expect(await openItem(key, { ...item, kind: "image", filePath: `${USER}/${ITEM}.png` })).toMatchObject({ sourceUrl: null, userNote: null, filePath: `${USER}/${ITEM}.png` });
  });

  it.each([
    ["another account's key", { userNoteSealed: sealed("items.user_note", "x", other) }],
    ["another item's", { sourceUrlSealed: sealed("items.source_url", "https://saved.example/", account, "44444444-4444-4444-8444-444444444444") }],
    ["a note sealed as the link", { sourceUrlSealed: sealed("items.user_note", "https://saved.example/") }],
    ["bytes that are not the database's form", { userNoteSealed: "lantern" }],
  ])("fails the job for good, as unreadable, for %s", async (_name, change) => {
    const failure = await openItem(key, { ...item, ...change }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EnrichError);
    expect(failure).toMatchObject({ code: "unreadable", retryable: false });
    expect((failure as EnrichError).release).toBeUndefined();
  });
});

describe("shownWords", () => {
  const none = { title: null, tagsAdded: null, tagsRemoved: null };
  const all = { title: word("t", "harbour"), summary: word("a", "quiet"), tag: word("a", "travel") };

  it("are the description's when the owner changed nothing", () => {
    const words = shownWords(content(), none);
    for (const number of Object.values(all)) expect(words).toContain(number);
  });

  it("are the owner's title's in place of the description's, with the tags as shown", () => {
    const words = shownWords(content(), { title: "Cottage", tagsAdded: ["garden"], tagsRemoved: ["travel"] });
    for (const number of [word("t", "cottag"), word("a", "garden"), all.summary]) expect(words).toContain(number);
    for (const number of [all.title, all.tag]) expect(words).not.toContain(number);
  });
});

describe("openOwnerValues", () => {
  const row = {
    owner_title_sealed: asBytea(sealContent(account, "item_content.owner_title", ITEM, "Mine")),
    owner_tags_added_sealed: asBytea(sealTags(account, "item_content.owner_tags_added", ITEM, ["a"])),
    owner_tags_removed_sealed: asBytea(sealTags(account, "item_content.owner_tags_removed", ITEM, ["x"])),
  };

  it("opens all three", () => {
    expect(openOwnerValues(key, ITEM, row)).toEqual({ title: "Mine", tagsAdded: ["a"], tagsRemoved: ["x"] });
  });

  it("gives nothing for no row, and for values the owner never set", () => {
    const none = { title: null, tagsAdded: null, tagsRemoved: null };
    expect(openOwnerValues(key, ITEM, null)).toEqual(none);
    expect(openOwnerValues(key, ITEM, { owner_title_sealed: null, owner_tags_added_sealed: null, owner_tags_removed_sealed: null })).toEqual(none);
  });

  it("counts a value that won't open as not set, and still opens the others", () => {
    const anothers = { ...row, owner_title_sealed: asBytea(sealContent(other, "item_content.owner_title", ITEM, "Theirs")) };
    expect(openOwnerValues(key, ITEM, anothers)).toEqual({ title: null, tagsAdded: ["a"], tagsRemoved: ["x"] });
    const misplaced = { ...row, owner_tags_added_sealed: row.owner_tags_removed_sealed };
    expect(openOwnerValues(key, ITEM, misplaced)).toEqual({ title: "Mine", tagsAdded: null, tagsRemoved: ["x"] });
  });
});
