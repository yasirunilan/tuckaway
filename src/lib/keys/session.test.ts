import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountKeyError, bytesForDatabase, ContentKeyError, newWrappedCandidate, openAccountKey, type WrappedKey } from "@/lib/crypto";

import { withMainKey } from "../../../tests/content-key-env";
import { KeyStoreError, sessionAccountKey } from "./session";

// The session's door to its own content key (USE-134), with the database
// played by a stand-in that records what it is asked.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const SENTINEL = "SENTINEL-4b19c2";

type Reply = { data: unknown; error: unknown };
type Asked = { what: string; args?: unknown };

let asked: Asked[];
let read: Reply;
let created: Reply;
let client: SupabaseClient;

const rowOf = (key: WrappedKey) => ({ kek_id: key.kekId, wrapped: bytesForDatabase(key.wrapped) });

beforeEach(() => {
  asked = [];
  read = { data: null, error: null };
  created = { data: [], error: null };
  client = {
    from(table: string) {
      return {
        select(columns: string) {
          return {
            eq(column: string, value: string) {
              asked.push({ what: `select ${table} ${columns} where ${column} = ${value}` });
              return { abortSignal: () => ({ maybeSingle: async () => read }) };
            },
          };
        },
      };
    },
    rpc(name: string, args: unknown) {
      asked.push({ what: `rpc ${name}`, args });
      return { abortSignal: async () => created };
    },
  } as unknown as SupabaseClient;
});

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

describe("a session's own content key", () => {
  it("is read from the account's own row with the session's client, and opened", async () => {
    const stored = newWrappedCandidate(USER);
    read = { data: rowOf(stored), error: null };
    const key = await sessionAccountKey(client, USER, { create: true });
    expect(asked).toEqual([{ what: `select account_keys kek_id, wrapped where user_id = ${USER}` }]);
    expect(key?.userId).toBe(USER);
    const sealed = key!.seal("items.user_note", ITEM, "x");
    expect(openAccountKey(USER, stored).open("items.user_note", ITEM, sealed).toString()).toBe("x");
  });

  it("is made for an account that has none: a new key is offered, and the one the database kept is opened", async () => {
    // Another request of the account's stored its key a moment earlier.
    const earlier = newWrappedCandidate(USER);
    created = { data: [rowOf(earlier)], error: null };
    const key = await sessionAccountKey(client, USER, { create: true });
    expect(asked.map((call) => call.what)).toEqual([`select account_keys kek_id, wrapped where user_id = ${USER}`, "rpc create_account_key"]);
    const offered = asked[1].args as { p_kek_id: string; p_wrapped: string };
    expect(Object.keys(offered).sort()).toEqual(["p_kek_id", "p_wrapped"]);
    expect(offered.p_kek_id).toBe("k0");
    expect(offered.p_wrapped).toMatch(/^\\x01[0-9a-f]{120}$/);
    expect(offered.p_wrapped).not.toBe(rowOf(earlier).wrapped);
    const sealed = key!.seal("items.user_note", ITEM, "x");
    expect(openAccountKey(USER, earlier).open("items.user_note", ITEM, sealed).toString()).toBe("x");
  });

  it("is not made, and is null, when making is not asked for", async () => {
    expect(await sessionAccountKey(client, USER, { create: false })).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("asks the database nothing when the main key cannot be used", async () => {
    read = { data: rowOf(newWrappedCandidate(USER)), error: null };
    await withMainKey({}, async () => {
      await expect(sessionAccountKey(client, USER, { create: true })).rejects.toEqual(new ContentKeyError("missing"));
    });
    expect(asked).toEqual([]);
  });

  it.each([
    ["the read", () => (read = { data: null, error: { message: SENTINEL, details: SENTINEL } }), new KeyStoreError("read")],
    ["the make", () => (created = { data: null, error: { message: SENTINEL, details: SENTINEL } }), new KeyStoreError("create")],
    ["a make that returns no row", () => (created = { data: [], error: null }), new KeyStoreError("create")],
  ])("fails with a fixed error when %s fails, with nothing from the database", async (_name, arrange, expected) => {
    arrange();
    const failure = await sessionAccountKey(client, USER, { create: true }).catch((error: unknown) => error);
    expect(failure).toEqual(expected);
    expect(String(failure)).not.toContain(SENTINEL);
  });

  it.each([
    ["a stored row that is not a key", () => ({ kek_id: "k0", wrapped: SENTINEL }), "malformed_row"],
    ["another account's key in the row", () => rowOf(newWrappedCandidate(OTHER)), "unwrap_failed"],
  ])("does not open %s", async (_name, row, code) => {
    read = { data: row(), error: null };
    await expect(sessionAccountKey(client, USER, { create: true })).rejects.toEqual(new AccountKeyError(code as "malformed_row" | "unwrap_failed"));
  });
});
