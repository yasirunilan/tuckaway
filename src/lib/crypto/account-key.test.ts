import { createSecretKey, randomBytes } from "node:crypto";
import { inspect } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { madeUpContentKey } from "../../../scripts/content-key.mjs";
import { mainKeySettings, withMainKey } from "../../../tests/content-key-env";
import { AccountKey, bytesForDatabase, keyRowFromDatabase, newWrappedCandidate, openAccountKey, requireMainKey, type WrappedKey } from "./account-key";
import { EnvelopeError, seal } from "./envelope";
import { AccountKeyError, ContentKeyError } from "./errors";
import { wrapAad } from "./fields";

// Each account's own key (USE-134), under the run's made-up main key
// (tests/content-key-setup.ts).

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const OTHER_ITEM = "4a3d2b65-0c2f-4d8b-9e3a-7b6c5d4e3f2a";

const keyOf = (user: string) => openAccountKey(user, newWrappedCandidate(user));

/**
 * A row that opens under the run's made-up main key, as a wrapped key does,
 * but holds `length` random bytes. Sealed here from the settings, so this
 * file does not load the main key's reader.
 */
function sealedRow(userId: string, length: number): WrappedKey {
  const main = createSecretKey(Buffer.from(mainKeySettings().key!.slice(3), "base64url"));
  return { kekId: "k0", wrapped: seal(main, randomBytes(length), wrapAad("k0", userId)) };
}

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

describe("a new key for an account", () => {
  it("comes only wrapped: the main key's id and 61 bytes, version 1 first, and no key to use", () => {
    const candidate = newWrappedCandidate(A);
    expect(Object.keys(candidate).sort()).toEqual(["kekId", "wrapped"]);
    expect(candidate.kekId).toBe("k0");
    expect(candidate.wrapped.length).toBe(61);
    expect(candidate.wrapped[0]).toBe(1);
  });

  it("is a new key each time", () => {
    const first = keyOf(A);
    const sealed = first.seal("items.user_note", ITEM, "x");
    expect(() => keyOf(A).open("items.user_note", ITEM, sealed)).toThrow(EnvelopeError);
  });

  it("is not made under a main key that cannot be used", async () => {
    await withMainKey({}, () => {
      expect(() => newWrappedCandidate(A)).toThrow(new ContentKeyError("missing"));
      expect(() => requireMainKey()).toThrow(new ContentKeyError("missing"));
    });
  });
});

describe("opening a stored key", () => {
  it("gives the account's key, which opens what it sealed", () => {
    const stored = newWrappedCandidate(A);
    const sealed = openAccountKey(A, stored).seal("items.source_url", ITEM, "https://example.com/");
    expect(openAccountKey(A, stored).open("items.source_url", ITEM, sealed).toString()).toBe("https://example.com/");
  });

  it("fails for another account's id: the wrap is bound to the account", () => {
    expect(() => openAccountKey(B, newWrappedCandidate(A))).toThrow(new AccountKeyError("unwrap_failed"));
  });

  it("fails for another main key id, and when the id in the row was changed", () => {
    const stored = newWrappedCandidate(A);
    expect(() => openAccountKey(A, { ...stored, kekId: "k1" })).toThrow(new AccountKeyError("other_main_key"));
  });

  it("fails under another main key of the same id", async () => {
    const stored = newWrappedCandidate(A);
    const other = madeUpContentKey();
    await withMainKey({ key: other.key, check: other.check }, () => {
      expect(() => openAccountKey(A, stored)).toThrow(new AccountKeyError("unwrap_failed"));
    });
  });

  it.each([
    ["a changed byte", (bytes: Buffer) => (bytes[40] ^= 1)],
    ["a changed version byte", (bytes: Buffer) => (bytes[0] = 2)],
  ])("fails with %s", (_name, change) => {
    const stored = newWrappedCandidate(A);
    change(stored.wrapped);
    expect(() => openAccountKey(A, stored)).toThrow(new AccountKeyError("unwrap_failed"));
  });

  it("fails when the main key cannot be used, before the row is looked at", async () => {
    const stored = newWrappedCandidate(A);
    // Another key with the check value that is set: the check catches it.
    await withMainKey({ ...mainKeySettings(), key: madeUpContentKey().key }, () => {
      expect(() => openAccountKey(A, stored)).toThrow(new ContentKeyError("check_failed"));
    });
  });

  // Rows that open with the main key and the account's id, so only the
  // length of what they hold is wrong.
  it.each([31, 33])("fails for a row that opens to %i bytes: only a 32-byte key is used", (length) => {
    expect(() => openAccountKey(A, sealedRow(A, length))).toThrow(new AccountKeyError("unwrap_failed"));
  });

  it("opens a row made the same way with 32 bytes, so the two above fail on their length", () => {
    expect(openAccountKey(A, sealedRow(A, 32)).userId).toBe(A);
  });

  // A fault in the caller, not a row that does not open: the binding refuses
  // the id before anything is opened.
  it.each([
    ["a word", "me"],
    // ITEM stands in for an account here: an id with letters in it.
    ["a user id in capitals", ITEM.toUpperCase()],
    ["an empty id", ""],
  ])("throws RangeError for %s as the user id", (_name, userId) => {
    expect(() => openAccountKey(userId, newWrappedCandidate(ITEM))).toThrow(new RangeError("A key id, field or id is not in its fixed form."));
  });
});

describe("content sealed with an account's key", () => {
  it("opens with the same account, field and item", () => {
    const key = keyOf(A);
    expect(key.open("items.user_note", ITEM, key.seal("items.user_note", ITEM, "remember")).toString()).toBe("remember");
    expect(key.open("items.user_note", ITEM, key.seal("items.user_note", ITEM, "")).length).toBe(0);
  });

  // The three ways a value can be moved (Done when, USE-134).
  it("does not open in another row: another item", () => {
    const key = keyOf(A);
    expect(() => key.open("items.user_note", OTHER_ITEM, key.seal("items.user_note", ITEM, "remember"))).toThrow(EnvelopeError);
  });

  it("does not open in another column: another field of the same item", () => {
    const key = keyOf(A);
    expect(() => key.open("item_content.title", ITEM, key.seal("items.user_note", ITEM, "remember"))).toThrow(EnvelopeError);
  });

  it("does not open in another account: with that account's key, and A's stored key cannot become B's", () => {
    const stored = newWrappedCandidate(A);
    const sealed = openAccountKey(A, stored).seal("items.user_note", ITEM, "remember");
    expect(() => keyOf(B).open("items.user_note", ITEM, sealed)).toThrow(EnvelopeError);
    // A's wrapped key copied into B's row does not open for B: the wrap names the account.
    expect(() => openAccountKey(B, stored)).toThrow(AccountKeyError);
  });

  it("is refused for a field that is not on the list, or an id not in its form", () => {
    const key = keyOf(A);
    expect(() => key.seal("items.status" as never, ITEM, "x")).toThrow(RangeError);
    expect(() => key.seal("items.user_note", ITEM.toUpperCase(), "x")).toThrow(RangeError);
  });
});

describe("an opened key", () => {
  it('prints as "[account key]" however it is printed, and shows only its account', () => {
    const key = keyOf(A);
    expect(JSON.stringify(key)).toBe('"[account key]"');
    expect(JSON.stringify({ key })).toBe('{"key":"[account key]"}');
    expect(String(key)).toBe("[account key]");
    expect(`${key}`).toBe("[account key]");
    expect(inspect(key)).toBe("[account key]");
    expect(inspect({ key }, { depth: 5, showHidden: true })).toBe("{ key: [account key] }");
    expect(Object.keys(key)).toEqual(["userId"]);
    expect(key).toBeInstanceOf(AccountKey);
  });

  it("cannot be made except from a stored key", () => {
    // The constructor is private; the class offers no other way in.
    expect(Object.getOwnPropertyNames(AccountKey).sort()).toEqual(["length", "name", "prototype"]);
  });
});

describe("a key row from the database", () => {
  const stored = newWrappedCandidate(A);
  const hex = bytesForDatabase(stored.wrapped);

  it("is read from Postgres's hex form and written back the same way", () => {
    expect(hex).toMatch(/^\\x01[0-9a-f]{120}$/);
    expect(keyRowFromDatabase({ kek_id: "k0", wrapped: hex })).toEqual({ kekId: "k0", wrapped: stored.wrapped });
  });

  it.each([
    ["nothing", null],
    ["a list", [{ kek_id: "k0", wrapped: hex }]],
    ["no key id", { wrapped: hex }],
    ["a key id that is not one", { kek_id: "x0", wrapped: hex }],
    ["bytes without the \\x", { kek_id: "k0", wrapped: hex.slice(2) }],
    ["bytes in capitals", { kek_id: "k0", wrapped: `\\x${hex.slice(2).toUpperCase()}` }],
    ["one byte short", { kek_id: "k0", wrapped: hex.slice(0, -2) }],
    ["one byte over", { kek_id: "k0", wrapped: `${hex}00` }],
    ["another first byte", { kek_id: "k0", wrapped: `\\x02${hex.slice(4)}` }],
    ["bytes as numbers", { kek_id: "k0", wrapped: [...stored.wrapped] }],
  ])("is refused as %s", (_name, row) => {
    expect(keyRowFromDatabase(row)).toBeNull();
  });

  // The key id's one written form (USE-153, decision 124), as the table's check holds it.
  it.each(["k0", "k1", "k9", "k10", "k999"])("is read with the key id %s", (id) => {
    expect(keyRowFromDatabase({ kek_id: id, wrapped: hex })).toEqual({ kekId: id, wrapped: stored.wrapped });
  });

  it.each(["k", "k00", "k01", "k001", "k010", "k1000", "K1"])("is refused with the key id %s", (id) => {
    expect(keyRowFromDatabase({ kek_id: id, wrapped: hex })).toBeNull();
  });
});
