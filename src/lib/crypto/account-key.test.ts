import { createSecretKey, randomBytes } from "node:crypto";
import { inspect } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { madeUpContentKey, makeContentKey } from "../../../scripts/content-key.mjs";
import { mainKeySettings, withMainKey, wrongNextKeys } from "../../../tests/content-key-env";
import {
  AccountKey,
  bytesForDatabase,
  keyRowFromDatabase,
  mainKeyChange,
  newWrappedCandidate,
  openAccountKey,
  requireMainKey,
  RewrapError,
  rewrapAccountKey,
  type WrappedKey,
} from "./account-key";
import { EnvelopeError, open as openWith, seal } from "./envelope";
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

// Replacing the main key (USE-142, decision 141). The run's made-up main key
// (k0) stays the main key, and a made-up next key with the id k2, made here
// in memory, is set beside it.
describe("while the main key is being replaced", () => {
  const next = makeContentKey("k2");
  const withNext = <T>(run: () => T | Promise<T>) => withMainKey({ ...mainKeySettings(), nextKey: next.key, nextCheck: next.check }, run);

  it("wraps a new account key with the next main key", async () => {
    await withNext(() => {
      const candidate = newWrappedCandidate(A);
      expect(candidate.kekId).toBe("k2");
      expect(candidate.wrapped.length).toBe(61);
      expect(openAccountKey(A, candidate).userId).toBe(A);
    });
  });

  it("opens rows under either main key, by the id each row names, and refuses a third id", async () => {
    const before = newWrappedCandidate(A);
    const sealed = openAccountKey(A, before).seal("items.user_note", ITEM, "remember");
    await withNext(() => {
      const after = newWrappedCandidate(B);
      expect(openAccountKey(A, before).open("items.user_note", ITEM, sealed).toString()).toBe("remember");
      expect(openAccountKey(B, after).userId).toBe(B);
      expect(() => openAccountKey(A, { ...before, kekId: "k3" })).toThrow(new AccountKeyError("other_main_key"));
      // The row names the key: the main key's row named as the next key's does not open.
      expect(() => openAccountKey(A, { ...before, kekId: "k2" })).toThrow(new AccountKeyError("unwrap_failed"));
    });
  });

  it("says which ids change, and nothing about a key", async () => {
    expect(mainKeyChange()).toBeNull();
    await withNext(() => {
      const change = mainKeyChange();
      expect(change).toEqual({ from: "k0", to: "k2" });
      expect(Object.keys(change!).sort()).toEqual(["from", "to"]);
    });
  });

  it.each(wrongNextKeys(mainKeySettings()))("is refused with $name ($code): no key is made, opened or rewrapped", async ({ code, settings }) => {
    const stored = newWrappedCandidate(A);
    await withMainKey(settings, () => {
      expect(() => newWrappedCandidate(B)).toThrow(new ContentKeyError(code as never));
      expect(() => requireMainKey()).toThrow(ContentKeyError);
      expect(() => mainKeyChange()).toThrow(ContentKeyError);
      // The made-up next key's case runs with another main key, so the row is not under it.
      if (code !== "next_made_up_key") {
        expect(() => openAccountKey(A, stored)).toThrow(new ContentKeyError(code as never));
        expect(() => rewrapAccountKey(A, stored)).toThrow(new ContentKeyError(code as never));
      }
    });
  });
});

describe("rewrapping an account key", () => {
  const next = makeContentKey("k2");
  const withNext = <T>(run: () => T | Promise<T>) => withMainKey({ ...mainKeySettings(), nextKey: next.key, nextCheck: next.check }, run);

  it("gives the same account key under the next main key: what it sealed before still opens", async () => {
    const stored = newWrappedCandidate(A);
    const before = openAccountKey(A, stored);
    const sealed = before.seal("items.source_url", ITEM, "https://example.com/");
    const fingerprint = before.fingerprint("note", "hotel");
    const vector = before.scramble([0.25, -0.5, 1]);
    await withNext(() => {
      const moved = rewrapAccountKey(A, stored);
      expect(moved.kekId).toBe("k2");
      expect(moved.wrapped.length).toBe(61);
      expect(moved.wrapped.equals(stored.wrapped)).toBe(false);
      const after = openAccountKey(A, moved);
      expect(after.open("items.source_url", ITEM, sealed).toString()).toBe("https://example.com/");
      expect(after.fingerprint("note", "hotel")).toBe(fingerprint);
      expect(after.scramble([0.25, -0.5, 1])).toEqual(vector);
    });
  });

  it("opens under the next main key only, and for the same account only", async () => {
    const stored = newWrappedCandidate(A);
    const moved = await withNext(() => rewrapAccountKey(A, stored));
    const next2 = createSecretKey(Buffer.from(next.key.slice(3), "base64url"));
    // Sealed with the next key itself, bound to its id and A.
    expect(() => openWith(next2, moved.wrapped, wrapAad("k2", A))).not.toThrow();
    expect(() => openWith(next2, moved.wrapped, wrapAad("k2", B))).toThrow(EnvelopeError);
    await withNext(() => {
      expect(() => openAccountKey(B, moved)).toThrow(new AccountKeyError("unwrap_failed"));
      // Under the main key's id it does not open: it was not sealed with the main key.
      expect(() => openAccountKey(A, { ...moved, kekId: "k0" })).toThrow(new AccountKeyError("unwrap_failed"));
    });
    // Once the next key is gone, as before the switch, the moved row is under a key the app does not hold.
    expect(() => openAccountKey(A, moved)).toThrow(new AccountKeyError("other_main_key"));
    // After the switch, with the next key as the main key, it opens.
    await withMainKey({ key: next.key, check: next.check }, () => {
      expect(openAccountKey(A, moved).userId).toBe(A);
    });
  });

  it("is refused with no next key, for a row already under the next key, and for a row of another account", async () => {
    const stored = newWrappedCandidate(A);
    expect(() => rewrapAccountKey(A, stored)).toThrow(new RewrapError("no_next_key"));
    await withNext(() => {
      const fresh = newWrappedCandidate(B);
      expect(() => rewrapAccountKey(B, fresh)).toThrow(new RewrapError("not_under_main_key"));
      expect(() => rewrapAccountKey(B, stored)).toThrow(new AccountKeyError("unwrap_failed"));
      expect(() => rewrapAccountKey(A, { ...stored, kekId: "k3" })).toThrow(new RewrapError("not_under_main_key"));
    });
  });

  it("is refused for a row that opens to anything but 32 bytes", async () => {
    await withNext(() => {
      for (const length of [31, 33]) expect(() => rewrapAccountKey(A, sealedRow(A, length))).toThrow(new AccountKeyError("unwrap_failed"));
    });
  });

  it("puts no key, wrapped or not, into what it throws", async () => {
    const stored = newWrappedCandidate(A);
    await withNext(() => {
      for (const row of [{ ...stored, kekId: "k2" }, stored].map((r) => ({ ...r, wrapped: Buffer.from(r.wrapped) }))) {
        row.wrapped[40] ^= 1;
        try {
          rewrapAccountKey(A, row);
          throw new Error("not refused");
        } catch (error) {
          const text = `${String(error)} ${JSON.stringify(error)} ${inspect(error)}`;
          for (const secret of [next.key.slice(3), stored.wrapped.toString("hex"), stored.wrapped.toString("base64"), mainKeySettings().key!.slice(3)]) {
            expect(text).not.toContain(secret);
          }
        }
      }
    });
  });
});
