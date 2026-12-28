import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { openAccountKey } from "@/lib/crypto";
import { queryWords } from "@/lib/search/fingerprints";

import { asBytea, madeUpAccountKey, wrapAccountKey } from "../sealed";
import { admin, createAccount, deleteAccount, signInWithCode } from "./helpers";
import { tokenSaveArgs } from "./queue-helpers";

// The sealed content columns (USE-136, decision 125), the only form since
// USE-143: each refuses anything not shaped like a sealed value of its size,
// and a link's address and a note's text must be there sealed. Values are
// bytes of the right shape only: what they hold is never opened here.
// Through the service role on items, which has table-level insert, and as the
// database owner on item_content, which no API role may write these columns
// of. Accounts are made up. tests/db/readable-gone.test.ts covers the
// dropped readable columns.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const CHECK_VIOLATION = "23514";

/** Each sealed column and the most bytes it holds. */
const ITEM_COLUMNS = { source_url: 8221, final_url: 2077, user_note: 40029, shared_title: 829 } as const;
const CONTENT_COLUMNS = { title: 2029, summary: 16029, item_type: 229, tags: 4890, extracted_text: 800029, owner_title: 829, owner_tags_added: 1690, owner_tags_removed: 9750 } as const;

/** Bytes shaped like a sealed value: the format's first byte, then anything, `length` in all. */
const shaped = (length: number, first = 0x01) => Buffer.concat([Buffer.of(first), Buffer.alloc(length - 1, 0xab)]);

let userId: string;

beforeAll(async () => {
  userId = await createAccount(`sealed-columns-${randomUUID()}@example.com`);
});

afterAll(async () => {
  await deleteAccount(userId);
  await sql.end();
});

/** An insert through the service role, with bytea values in the database API's hex form. Saved "don't analyze", so no job is queued. */
async function insertItem(columns: Record<string, unknown>): Promise<string | null> {
  const { error } = await admin.from("items").insert({ id: randomUUID(), user_id: userId, skip_ai: true, ...columns });
  return error ? (error.code ?? "unknown") : null;
}

/** A content row for a new note of the user's, written as the database owner. */
async function insertContent(columns: Record<string, unknown>): Promise<string | null> {
  const id = randomUUID();
  await sql`insert into public.items (id, user_id, kind, user_note_sealed, skip_ai) values (${id}, ${userId}, 'note', ${shaped(40)}, true)`;
  try {
    await sql`insert into public.item_content ${sql({ item_id: id, user_id: userId, ...columns })}`;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

const NOTE = { kind: "note", user_note_sealed: asBytea(shaped(40)) };
const LINK = { kind: "link", source_url_sealed: asBytea(shaped(40)) };

describe("each sealed column on items holds only a sealed value of its size", () => {
  for (const [column, most] of Object.entries(ITEM_COLUMNS)) {
    // A final address and a shared title are a link's alone (USE-209); a link's address goes on a link, and a note on a note.
    const base = column === "source_url" || column === "final_url" || column === "shared_title" ? LINK : NOTE;
    const sealed = `${column}_sealed`;

    it(`takes a value of 29 bytes and of ${most} bytes: ${sealed}`, async () => {
      expect(await insertItem({ ...base, [sealed]: asBytea(shaped(29)) })).toBeNull();
      expect(await insertItem({ ...base, [sealed]: asBytea(shaped(most)) })).toBeNull();
    });

    it.each([
      ["plain text, as a JSON string becomes", () => "a plain value"],
      ["28 bytes", () => asBytea(shaped(28))],
      ["a first byte of 2", () => asBytea(shaped(100, 0x02))],
      [`${most + 1} bytes`, () => asBytea(shaped(most + 1))],
      ["nothing", () => "\\x"],
    ])(`refuses %s: ${sealed}`, async (_what, value) => {
      expect(await insertItem({ ...base, [sealed]: value() })).toBe(CHECK_VIOLATION);
    });
  }

  it("refuses a sealed final address on a note", async () => {
    expect(await insertItem({ ...NOTE, final_url_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
  });

  it("refuses a shared title on a note or an image, and takes it on a link (USE-209)", async () => {
    expect(await insertItem({ ...NOTE, shared_title_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
    const id = randomUUID();
    expect(await insertItem({ kind: "image", file_path: `${userId}/${id}.png`, shared_title_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ ...LINK, shared_title_sealed: asBytea(shaped(40)) })).toBeNull();
  });

  it("takes a note whose text is sealed only, and a link whose address is sealed only", async () => {
    expect(await insertItem({ kind: "note", user_note_sealed: asBytea(shaped(40)) })).toBeNull();
    expect(await insertItem({ kind: "link", source_url_sealed: asBytea(shaped(40)) })).toBeNull();
  });

  it("refuses a link or a note with no sealed payload (USE-143: the check names the sealed columns only)", async () => {
    expect(await insertItem({ kind: "note" })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "link" })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "link", user_note_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "link", final_url_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "note", source_url_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
  });
});

describe("each sealed column on item_content holds only a sealed value of its size", () => {
  for (const [column, most] of Object.entries(CONTENT_COLUMNS)) {
    const sealed = `${column}_sealed`;

    it(`takes a value of 29 bytes and of ${most} bytes: ${sealed}`, async () => {
      expect(await insertContent({ [sealed]: shaped(29) })).toBeNull();
      expect(await insertContent({ [sealed]: shaped(most) })).toBeNull();
    });

    it.each([
      ["plain text", () => Buffer.from("a plain value", "utf8")],
      ["28 bytes", () => shaped(28)],
      ["a first byte of 2", () => shaped(100, 0x02)],
      [`${most + 1} bytes`, () => shaped(most + 1)],
      ["nothing", () => Buffer.alloc(0)],
    ])(`refuses %s: ${sealed}`, async (_what, value) => {
      expect(await insertContent({ [sealed]: value() })).toBe(CHECK_VIOLATION);
    });
  }

});

describe("who may write a sealed column", () => {
  // USE-137: what the app's own saves send, with the session's own client.
  it("a signed-in user only the sealed link and note of a new item of their own, with its words, and nothing after", async () => {
    const email = `sealed-columns-user-${randomUUID()}@example.com`;
    const owner = await createAccount(email);
    try {
      const client = await signInWithCode(email);
      const words = { own_words: [5, -7], words_version: 1 };
      const insert = (columns: Record<string, unknown>) => client.from("items").insert({ id: randomUUID(), skip_ai: true, ...columns }).then(({ error }) => error?.code ?? null);
      // Without these, the refusals below would also pass if nothing could be saved.
      expect(await insert({ kind: "note", user_note_sealed: asBytea(shaped(40)), ...words })).toBeNull();
      expect(await insert({ kind: "link", source_url_sealed: asBytea(shaped(40)), user_note_sealed: asBytea(shaped(40)), ...words })).toBeNull();
      // USE-209: a link's shared title, sealed, chosen when it is saved.
      expect(await insert({ kind: "link", source_url_sealed: asBytea(shaped(40)), shared_title_sealed: asBytea(shaped(40)), ...words })).toBeNull();
      // No readable column is left to name (USE-143, tests/db/readable-gone.test.ts).
      expect(await insert({ kind: "note", user_note: "readable", ...words })).toBe("PGRST204");

      const refused: [string, Record<string, unknown>, string][] = [
        ["readable text as a sealed note", { kind: "note", user_note_sealed: "a note that anyone can read", ...words }, CHECK_VIOLATION],
        ["readable text as a sealed link", { kind: "link", source_url_sealed: "https://example.com/", ...words }, CHECK_VIOLATION],
        ["a sealed note too large", { kind: "note", user_note_sealed: asBytea(shaped(40030)), ...words }, CHECK_VIOLATION],
        ["too many words", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: Array.from({ length: 8193 }, (_, n) => n), words_version: 1 }, CHECK_VIOLATION],
        ["a null among the words", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: [1, null], words_version: 1 }, CHECK_VIOLATION],
        ["words with no version", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: [1] }, CHECK_VIOLATION],
        ["a version with no words", { kind: "note", user_note_sealed: asBytea(shaped(40)), words_version: 1 }, CHECK_VIOLATION],
        ["a final link, the worker's", { kind: "link", source_url_sealed: asBytea(shaped(40)), final_url_sealed: asBytea(shaped(40)), ...words }, "42501"],
        ["readable text as a shared title", { kind: "link", source_url_sealed: asBytea(shaped(40)), shared_title_sealed: "A readable title", ...words }, CHECK_VIOLATION],
        ["a shared title too large", { kind: "link", source_url_sealed: asBytea(shaped(40)), shared_title_sealed: asBytea(shaped(830)), ...words }, CHECK_VIOLATION],
        ["a shared title on a note", { kind: "note", user_note_sealed: asBytea(shaped(40)), shared_title_sealed: asBytea(shaped(40)), ...words }, CHECK_VIOLATION],
        ["another account as the owner", { kind: "note", user_note_sealed: asBytea(shaped(40)), ...words, user_id: userId }, "42501"],
      ];
      for (const [name, columns, code] of refused) expect(await insert(columns), name).toBe(code);

      const { data: own } = await client.from("items").select("id").not("user_note_sealed", "is", null);
      expect(own).toHaveLength(2);
      for (const change of [{ user_note_sealed: asBytea(shaped(40)) }, { source_url_sealed: asBytea(shaped(40)) }, { shared_title_sealed: asBytea(shaped(40)) }, { shared_title_sealed: null }, { own_words: [9] }, { words_version: 2 }]) {
        const { error } = await client.from("items").update(change).eq("id", own![0].id);
        expect(error?.code, Object.keys(change)[0]).toBe("42501");
      }
      // Saving with a token is the service role's alone (tests/db/tokens.test.ts).
      expect((await client.rpc("capture_with_token", tokenSaveArgs("a".repeat(64)))).error?.code).toBe("42501");
    } finally {
      await deleteAccount(owner);
    }
  });

  it("the service role the AI's five on item_content, sealed, and none of the owner's", async () => {
    const id = randomUUID();
    await sql`insert into public.items (id, user_id, kind, user_note_sealed, skip_ai) values (${id}, ${userId}, 'note', ${shaped(40)}, true)`;
    for (const column of Object.keys(CONTENT_COLUMNS)) {
      const ai = !column.startsWith("owner_");
      const insert = (value: string) => admin.from("item_content").insert({ item_id: id, user_id: userId, [`${column}_sealed`]: value });
      // The AI's, sealed, for the worker (USE-137). Readable text in one is
      // refused, with this key too, and an owner's column whatever it holds.
      expect((await insert("a text that anyone can read")).error?.code, column).toBe(ai ? CHECK_VIOLATION : "42501");
      expect((await insert(asBytea(shaped(40)))).error?.code, column).toBe(ai ? undefined : "42501");
      await sql`delete from public.item_content where item_id = ${id}`;
    }
  });
});

describe("search_sealed_items (USE-136, USE-143)", () => {
  /** Query fingerprints made with a made-up key: nothing stored here has words, so whose key it is does not matter. */
  const wordArgs = (userId: string, query: string) => {
    const { title, about, text, note, link } = queryWords(openAccountKey(userId, wrapAccountKey(madeUpAccountKey(userId))), query);
    return { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link };
  };

  it("sends a note's sealed note whole, a link's sealed note never, no readable column, and nothing of another account's", async () => {
    const email = `sealed-columns-sealed-${randomUUID()}@example.com`;
    const owner = await createAccount(email);
    const other = await createAccount(`sealed-columns-other-${randomUUID()}@example.com`);
    try {
      const client = await signInWithCode(email);
      const big = shaped(40029);
      const vector = [0.5, 0.5, 0.5];
      const embed = (itemId: string, userId: string) =>
        sql`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding) values (${itemId}, ${userId}, 'test/embed', 3, ${`[${vector.join(",")}]`}::extensions.vector)`;
      const [note] = await sql<{ id: string }[]>`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${owner}, 'note', ${big}, true) returning id`;
      await sql`insert into public.item_content (item_id, user_id, title_sealed) values (${note.id}, ${owner}, ${shaped(60)})`;
      const [link] = await sql<{ id: string }[]>`insert into public.items (user_id, kind, source_url_sealed, user_note_sealed, skip_ai) values (${owner}, 'link', ${shaped(50)}, ${shaped(40)}, true) returning id`;
      // The other account's note: as close in meaning, and sealed too.
      const [theirs] = await sql<{ id: string }[]>`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${other}, 'note', ${shaped(45)}, true) returning id`;
      for (const [itemId, userId] of [
        [note.id, owner],
        [link.id, owner],
        [theirs.id, other],
      ]) {
        await embed(itemId, userId);
      }
      const { data, error } = await client.rpc("search_sealed_items", { ...wordArgs(owner, ""), p_embedding: vector, p_embedding_model: "test/embed", p_min_similarity: 0.3, p_strong_similarity: null, p_limit: 51 });
      expect(error).toBeNull();
      expect(data.map((row: { id: string }) => row.id).sort()).toEqual([note.id, link.id].sort());
      const byId = Object.fromEntries(data.map((row: { id: string }) => [row.id, row]));
      expect(byId[note.id]).toMatchObject({ user_note_sealed: asBytea(big), title_sealed: asBytea(shaped(60)), matched: ["meaning"] });
      expect(byId[link.id]).toMatchObject({ source_url_sealed: asBytea(shaped(50)), user_note_sealed: null });
      // small_file_path (USE-115): the small copy's name, derived from the ids, never content.
      // USE-209: why a link couldn't be read and the title its sharing app sent, so the app opens that title only when it shows it.
      expect(Object.keys(byId[note.id])).toEqual([
        "id",
        "kind",
        "status",
        "skip_ai",
        "created_at",
        "file_path",
        "small_file_path",
        "matched",
        "source_url_sealed",
        "user_note_sealed",
        "owner_title_sealed",
        "title_sealed",
        "read_failure",
        "shared_title_sealed",
      ]);
      expect(byId[link.id]).toMatchObject({ read_failure: null, shared_title_sealed: null });
      // A sealed value has no words to be found by: nothing readable to match.
      const words = await client.rpc("search_sealed_items", { ...wordArgs(owner, "ab"), p_embedding: null, p_embedding_model: null, p_min_similarity: 0.3, p_strong_similarity: null, p_limit: 51 });
      expect(words).toMatchObject({ error: null, data: [] });
    } finally {
      await deleteAccount(owner);
      await deleteAccount(other);
    }
  });
});
