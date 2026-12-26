import "server-only";

// What each sealed value is bound to: its "associated data" (USE-134). A value
// opens only with exactly the associated data it was sealed with, so a value
// copied into another row, column or account does not open. Every part has a
// fixed form, and the parts are joined with a colon that no part contains, so
// two different bindings can never give the same text:
//
//   an account key, wrapped:  tuckaway:1:account-key:<key id>:<user id>
//   the check value:          tuckaway:1:content-key-check:<key id>
//   content:                  tuckaway:1:<field>:<user id>:<item id>
//
// The ids are lowercase canonical UUIDs, as Postgres writes them, checked
// before use.

const PREFIX = "tuckaway:1";

/**
 * A main key's id, as pattern text for the formats built from it
 * (./main-key.ts): `k0`, or `k1` to `k999` with no leading zero (USE-153,
 * decision 124). One written form, so `k01` can never name a key that reads
 * as `k1`, and production refuses every spelling of a made-up key. The
 * owner's script and the check on `account_keys` hold the same form.
 */
export const KEK_ID_PATTERN = "k(?:0|[1-9][0-9]{0,2})";
/** A main key's id, whole. `k0` is for made-up keys only. */
export const KEK_ID = new RegExp(`^${KEK_ID_PATTERN}$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Every place content is stored, as `<table>.<column>`, the stored image as
 * `storage.items` (its bucket), and its small copy for the home list as
 * `storage.items.small` (USE-115). Closed: a value can be sealed for these
 * and nothing else. The parts that encrypt content (USE-137 to USE-140) use
 * these names; adding one is a change to this list. The names are the
 * readable columns' that USE-143 dropped: each is stored in `<column>_sealed`
 * now, but every stored value is bound to its name, so none is ever renamed.
 */
export const CONTENT_FIELDS = [
  "items.source_url",
  "items.final_url",
  "items.user_note",
  // USE-209: the title a sharing app sent with a link, in
  // `shared_title_sealed`. It never had a readable column.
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
] as const;
export type ContentField = (typeof CONTENT_FIELDS)[number];

/**
 * The fields a word can be found in (USE-138), each with the letter its words
 * are fingerprinted under. Closed, as CONTENT_FIELDS is.
 */
const SEARCH_LETTERS = { link: "l", note: "n", title: "t", about: "a", text: "x" } as const;
export type SearchField = keyof typeof SEARCH_LETTERS;

/** What a word fingerprint is made from: the field's letter and the stem, `n:hotel`. */
export function searchTerm(field: SearchField, stem: string): string {
  if (!Object.hasOwn(SEARCH_LETTERS, field)) throw new RangeError("A search field is not on the list.");
  return `${SEARCH_LETTERS[field]}:${stem}`;
}

/** The fixed text the check value holds (README, "The content key"). */
export const CHECK_PLAINTEXT = "tuckaway content key check 1";

export function isContentField(value: unknown): value is ContentField {
  return typeof value === "string" && (CONTENT_FIELDS as readonly string[]).includes(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function parts(...values: [ok: boolean, text: string][]): Buffer {
  // A wrong part is a fault in the caller. The message names no value.
  if (!values.every(([ok]) => ok)) throw new RangeError("A key id, field or id is not in its fixed form.");
  return Buffer.from([PREFIX, ...values.map(([, text]) => text)].join(":"), "utf8");
}

export function wrapAad(kekId: string, userId: string): Buffer {
  return parts([true, "account-key"], [KEK_ID.test(kekId), kekId], [isUuid(userId), userId]);
}

export function checkAad(kekId: string): Buffer {
  return parts([true, "content-key-check"], [KEK_ID.test(kekId), kekId]);
}

export function contentAad(field: ContentField, userId: string, itemId: string): Buffer {
  return parts([isContentField(field), field], [isUuid(userId), userId], [isUuid(itemId), itemId]);
}
