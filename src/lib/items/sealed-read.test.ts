import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bytesForDatabase, newWrappedCandidate, openAccountKey, sealList, sealText, type AccountKey } from "@/lib/crypto";
import { KeyStoreError } from "@/lib/keys/session";

import { withMainKey } from "../../../tests/content-key-env";
import { isUnreadable, openFields, readKeyOnce, type KeyAnswer, type ReadKey } from "./sealed-read";

// The read rule (USE-136, decision 128), with made-up keys under the run's
// made-up main key.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const OTHER_ITEM = "4a3d2b65-0c2f-4d8b-9e3a-7b6c5d4e3f2a";

const stored = newWrappedCandidate(USER);
const key: AccountKey = openAccountKey(USER, stored);

/** A key reader that counts its calls and gives `answer`. */
function counted(answer: KeyAnswer | Error = key): { read: ReadKey; calls: () => number } {
  let calls = 0;
  return {
    read: async () => {
      calls += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    calls: () => calls,
  };
}

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

describe("openFields", () => {
  it("never asks for the key when no field is sealed, and gives every field as absent", async () => {
    const { read, calls } = counted();
    const lines: string[] = [];
    const opened = await openFields(
      ITEM,
      {
        note: { field: "items.user_note", sealed: null },
        title: { field: "item_content.title", sealed: undefined },
        tags: { field: "item_content.tags", sealed: null },
        added: { field: "item_content.owner_tags_added", sealed: undefined },
      },
      read,
      (line) => lines.push(line),
    );
    expect(opened).toEqual({ note: null, title: null, tags: null, added: null });
    expect(calls()).toBe(0);
    expect(lines).toEqual([]);
  });

  it("opens each sealed field with its own field name, the row's item id and the key's account, beside absent ones", async () => {
    const { read, calls } = counted();
    const lines: string[] = [];
    const opened = await openFields(
      ITEM,
      {
        note: { field: "items.user_note", sealed: sealText(key, "items.user_note", ITEM, "sealed note") },
        title: { field: "item_content.title", sealed: null },
        tags: { field: "item_content.tags", sealed: sealList(key, "item_content.tags", ITEM, ["x", "y"]) },
      },
      read,
      (line) => lines.push(line),
    );
    expect(opened).toEqual({ note: "sealed note", title: null, tags: ["x", "y"] });
    expect(calls()).toBe(1);
    expect(lines).toEqual([]);
  });

  it("ignores a readable value a caller still passes beside a field, sealed or not (USE-143)", async () => {
    // As a row of search_sealed_items carried them before USE-143's push. The
    // type no longer has the key, so it is passed the way a stray one would be.
    const stray = (sealed: string | null) => ({ field: "items.user_note" as const, readable: "readable value", sealed }) as unknown as { field: "items.user_note"; sealed: string | null };
    const { read, calls } = counted();
    const alone = await openFields(ITEM, { note: stray(null) }, read, () => {});
    expect(alone).toEqual({ note: null });
    expect(calls()).toBe(0);
    const beside = await openFields(ITEM, { note: stray(null), title: { field: "item_content.title", sealed: sealText(key, "item_content.title", ITEM, "sealed title") } }, read, () => {});
    expect(beside).toEqual({ note: null, title: "sealed title" });
    expect(JSON.stringify([alone, beside])).not.toContain("readable value");
  });

  it("takes the sealed value whenever it is set, and never falls back to a readable value when it won't open", async () => {
    // The database holds no readable value; a row made up here does.
    const both = (sealed: string) => ({ note: { field: "items.user_note" as const, readable: "readable twin", sealed } });
    expect(await openFields(ITEM, both(sealText(key, "items.user_note", ITEM, "sealed")), counted().read, () => {})).toEqual({ note: "sealed" });
    const lines: string[] = [];
    const failed = await openFields(ITEM, both(sealText(key, "items.user_note", OTHER_ITEM, "another item's")), counted().read, (line) => lines.push(line));
    expect(failed).toEqual({ unreadable: "unreadable" });
    expect(JSON.stringify(failed)).not.toContain("readable twin");
    expect(lines).toEqual([JSON.stringify({ source: "content", event: "unreadable", itemId: ITEM, code: "unreadable" })]);
  });

  it.each([
    ["sealed for another item", () => sealText(key, "items.user_note", OTHER_ITEM, "x")],
    ["sealed for another field", () => sealText(key, "item_content.summary", ITEM, "x")],
    ["sealed for another account", () => sealText(openAccountKey(OTHER, newWrappedCandidate(OTHER)), "items.user_note", ITEM, "x")],
    ["sealed with another key of the same account", () => sealText(openAccountKey(USER, newWrappedCandidate(USER)), "items.user_note", ITEM, "x")],
    ["one byte changed", () => sealText(key, "items.user_note", ITEM, "x").replace(/..$/, (pair) => (pair === "00" ? "01" : "00"))],
    ["not in the database's hex form", () => "\\x01AB"],
    ["text, not bytes", () => "a plain note"],
    ["not UTF-8", () => bytesForDatabase(key.seal("items.user_note", ITEM, Buffer.from([0xff])))],
  ])("makes the item unreadable when a field is %s, whatever the other fields hold", async (_what, value) => {
    const lines: string[] = [];
    const result = await openFields(
      ITEM,
      { title: { field: "item_content.title", readable: "a fine title", sealed: null }, note: { field: "items.user_note", readable: null, sealed: value() } },
      counted().read,
      (line) => lines.push(line),
    );
    expect(result).toEqual({ unreadable: "unreadable" });
    expect(lines).toHaveLength(1);
  });

  it("makes the item unreadable when a list does not parse", async () => {
    const sealed = bytesForDatabase(key.seal("item_content.tags", ITEM, Buffer.from('["a",2]')));
    expect(await openFields(ITEM, { tags: { field: "item_content.tags", readable: [], sealed } }, counted().read, () => {})).toEqual({ unreadable: "unreadable" });
  });

  it.each(["account_key", "content_key"] as const)("answers %s, with its line, when the key can't be had", async (code) => {
    const lines: string[] = [];
    const result = await openFields(ITEM, { note: { field: "items.user_note", readable: null, sealed: sealText(key, "items.user_note", ITEM, "x") } }, counted(code).read, (line) => lines.push(line));
    expect(result).toEqual({ unreadable: code });
    expect(lines).toEqual([JSON.stringify({ source: "content", event: "unreadable", itemId: ITEM, code })]);
  });

  it("throws a key that cannot be read, never the fixed state, and writes no line", async () => {
    const lines: string[] = [];
    const failing = counted(new KeyStoreError("read"));
    await expect(
      openFields(ITEM, { note: { field: "items.user_note", readable: null, sealed: sealText(key, "items.user_note", ITEM, "x") } }, failing.read, (line) => lines.push(line)),
    ).rejects.toBeInstanceOf(KeyStoreError);
    expect(lines).toEqual([]);
  });

  it("tells the fixed state apart from opened fields", () => {
    expect(isUnreadable({ unreadable: "unreadable" })).toBe(true);
    expect(isUnreadable({ note: "x" })).toBe(false);
  });
});

/** The session's own client, answering the key read with `answer`. */
function fakeClient(answer: { data: unknown; error: unknown }): { supabase: SupabaseClient; reads: () => number; tables: string[] } {
  let reads = 0;
  const tables: string[] = [];
  const query = {
    select: () => query,
    eq: () => query,
    abortSignal: () => query,
    maybeSingle: async () => {
      reads += 1;
      return answer;
    },
  };
  const supabase = {
    from: (table: string) => (tables.push(table), query),
    rpc: () => {
      throw new Error("a read must never make a key");
    },
  } as unknown as SupabaseClient;
  return { supabase, reads: () => reads, tables };
}

describe("readKeyOnce", () => {
  it("reads the account's own key once per request, however often it is asked, and opens it", async () => {
    const { supabase, reads, tables } = fakeClient({ data: { kek_id: stored.kekId, wrapped: bytesForDatabase(stored.wrapped) }, error: null });
    const read = readKeyOnce(supabase, USER);
    const [first, second] = await Promise.all([read(), read()]);
    expect(await read()).toBe(first);
    expect(second).toBe(first);
    expect(typeof first).toBe("object");
    const sealed = sealText(key, "items.user_note", ITEM, "x");
    expect(await openFields(ITEM, { note: { field: "items.user_note", readable: null, sealed } }, read, () => {})).toEqual({ note: "x" });
    expect(reads()).toBe(1);
    expect(tables).toEqual(["account_keys"]);
  });

  it("asks nothing until it is called", () => {
    const { supabase, reads } = fakeClient({ data: null, error: null });
    readKeyOnce(supabase, USER);
    expect(reads()).toBe(0);
  });

  it("answers account_key for an account with no key, and makes none", async () => {
    const { supabase } = fakeClient({ data: null, error: null });
    expect(await readKeyOnce(supabase, USER)()).toBe("account_key");
  });

  it("answers account_key for a key row that does not open: another account's, or not a key", async () => {
    const theirs = newWrappedCandidate(OTHER);
    expect(await readKeyOnce(fakeClient({ data: { kek_id: theirs.kekId, wrapped: bytesForDatabase(theirs.wrapped) }, error: null }).supabase, USER)()).toBe("account_key");
    expect(await readKeyOnce(fakeClient({ data: { kek_id: "k0", wrapped: "\\x01" }, error: null }).supabase, USER)()).toBe("account_key");
  });

  it("answers content_key when the main key is refused, before the database is asked", async () => {
    const { supabase, reads } = fakeClient({ data: { kek_id: stored.kekId, wrapped: bytesForDatabase(stored.wrapped) }, error: null });
    await withMainKey({}, async () => {
      expect(await readKeyOnce(supabase, USER)()).toBe("content_key");
    });
    expect(reads()).toBe(0);
  });

  it("throws KeyStoreError when the key row can't be read, on every call", async () => {
    const { supabase, reads } = fakeClient({ data: null, error: { message: "row holds secret", code: "57014" } });
    const read = readKeyOnce(supabase, USER);
    await expect(read()).rejects.toBeInstanceOf(KeyStoreError);
    await expect(read()).rejects.toBeInstanceOf(KeyStoreError);
    expect(reads()).toBe(1);
  });
});
