import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { asBytea } from "../sealed";
import { admin, createAccount, deleteAccount, signInWithCode } from "./helpers";
import { tokenSaveArgs } from "./queue-helpers";
import { SEARCH_FUNCTIONS, wordArgs } from "./search-both";

// The sealed twins of the content columns (USE-136, decision 125): each
// refuses anything not shaped like a sealed value of its size, each pair
// refuses both forms at once, and a link's address and a note's text may be
// in either form. Values are bytes of the right shape only: what they hold is
// never opened here. Through the service role on items, which has table-level
// insert, and as the database owner on item_content, which no API role may
// write these columns of. Accounts are made up.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const CHECK_VIOLATION = "23514";

/** Each sealed column and the most bytes it holds. */
const ITEM_COLUMNS = { source_url: 8221, final_url: 2077, user_note: 40029 } as const;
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
  await sql`insert into public.items (id, user_id, kind, user_note, skip_ai) values (${id}, ${userId}, 'note', 'n', true)`;
  try {
    await sql`insert into public.item_content ${sql({ item_id: id, user_id: userId, tags: [], ...columns })}`;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

const NOTE = { kind: "note", user_note: "n" };
const LINK = { kind: "link", source_url: "https://example.com/" };

describe("each sealed column on items holds only a sealed value of its size", () => {
  for (const [column, most] of Object.entries(ITEM_COLUMNS)) {
    // A final address is a link's alone; the others go on a note's twin, or a link's address.
    const base = column === "user_note" ? LINK : column === "final_url" ? LINK : NOTE;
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

  it.each(Object.keys(ITEM_COLUMNS))("refuses both forms of %s at once", async (column) => {
    const base = column === "source_url" ? NOTE : LINK;
    const readable = column === "user_note" ? "a note" : "https://example.com/both";
    expect(await insertItem({ ...base, [column]: readable, [`${column}_sealed`]: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
  });

  it("refuses a sealed final address on a note, as it refuses a readable one", async () => {
    expect(await insertItem({ ...NOTE, final_url_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
  });

  it("takes a note whose text is sealed only, and a link whose address is sealed only", async () => {
    expect(await insertItem({ kind: "note", user_note_sealed: asBytea(shaped(40)) })).toBeNull();
    expect(await insertItem({ kind: "link", source_url_sealed: asBytea(shaped(40)) })).toBeNull();
  });

  it("refuses a link or a note with its payload in neither form", async () => {
    expect(await insertItem({ kind: "note" })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "link", user_note: "a note is not a link's payload" })).toBe(CHECK_VIOLATION);
    expect(await insertItem({ kind: "link", final_url_sealed: asBytea(shaped(40)) })).toBe(CHECK_VIOLATION);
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

  it.each([
    ["title", "a title"],
    ["summary", "a summary"],
    ["item_type", "article"],
    ["extracted_text", "a text"],
    ["owner_title", "my title"],
    ["owner_tags_added", ["mine"]],
    ["owner_tags_removed", ["theirs"]],
    ["tags", ["one"]],
  ] as const)("refuses both forms of %s at once", async (column, readable) => {
    expect(await insertContent({ [column]: readable, [`${column}_sealed`]: shaped(40) })).toBe(CHECK_VIOLATION);
  });

  it("takes sealed tags beside no readable tags, the column's default", async () => {
    expect(await insertContent({ tags_sealed: shaped(40) })).toBeNull();
  });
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
      expect(await insert({ kind: "note", user_note: "readable until USE-143" })).toBeNull();

      const refused: [string, Record<string, unknown>, string][] = [
        ["readable text as a sealed note", { kind: "note", user_note_sealed: "a note that anyone can read", ...words }, CHECK_VIOLATION],
        ["readable text as a sealed link", { kind: "link", source_url_sealed: "https://example.com/", ...words }, CHECK_VIOLATION],
        ["a sealed note too large", { kind: "note", user_note_sealed: asBytea(shaped(40030)), ...words }, CHECK_VIOLATION],
        ["too many words", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: Array.from({ length: 8193 }, (_, n) => n), words_version: 1 }, CHECK_VIOLATION],
        ["a null among the words", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: [1, null], words_version: 1 }, CHECK_VIOLATION],
        ["words with no version", { kind: "note", user_note_sealed: asBytea(shaped(40)), own_words: [1] }, CHECK_VIOLATION],
        ["a version with no words", { kind: "note", user_note_sealed: asBytea(shaped(40)), words_version: 1 }, CHECK_VIOLATION],
        ["a final link, the worker's", { kind: "link", source_url_sealed: asBytea(shaped(40)), final_url_sealed: asBytea(shaped(40)), ...words }, "42501"],
        ["another account as the owner", { kind: "note", user_note_sealed: asBytea(shaped(40)), ...words, user_id: userId }, "42501"],
      ];
      for (const [name, columns, code] of refused) expect(await insert(columns), name).toBe(code);

      const { data: own } = await client.from("items").select("id").not("user_note_sealed", "is", null);
      expect(own).toHaveLength(2);
      for (const change of [{ user_note_sealed: asBytea(shaped(40)) }, { source_url_sealed: asBytea(shaped(40)) }, { own_words: [9] }, { words_version: 2 }]) {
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
    await sql`insert into public.items (id, user_id, kind, user_note, skip_ai) values (${id}, ${userId}, 'note', 'n', true)`;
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

describe("search_items during the migration window (USE-136)", () => {
  it("keeps its ten earlier columns with their meaning for a readable row, and adds the six new ones", async () => {
    const email = `sealed-columns-search-${randomUUID()}@example.com`;
    const owner = await createAccount(email);
    try {
      const client = await signInWithCode(email);
      const note = "zanzibar ".repeat(200);
      const [{ id }] = await sql<{ id: string }[]>`insert into public.items (user_id, kind, user_note, skip_ai) values (${owner}, 'note', ${note}, true) returning id`;
      await sql`insert into public.item_content (item_id, user_id, title, owner_title, tags) values (${id}, ${owner}, 'The AI title', 'My title', '{}')`;
      const { data, error } = await client.rpc("search_items", { p_query: "zanzibar", p_embedding: null, p_embedding_model: null, p_min_similarity: 0.3, p_limit: 51 });
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      const row = data[0];
      expect(Object.keys(row)).toEqual([
        "id",
        "kind",
        "status",
        "source_url",
        "user_note",
        "skip_ai",
        "created_at",
        "file_path",
        "title",
        "matched",
        "source_url_sealed",
        "user_note_sealed",
        "owner_title",
        "owner_title_sealed",
        "ai_title",
        "title_sealed",
      ]);
      // As the deployment before USE-136 reads them: the note cut to 1,200 characters, the owner's title over the AI's.
      expect(row).toMatchObject({ id, kind: "note", user_note: note.slice(0, 1200), title: "My title", matched: ["note"] });
      expect(row).toMatchObject({ source_url_sealed: null, user_note_sealed: null, owner_title: "My title", owner_title_sealed: null, ai_title: "The AI title", title_sealed: null });
    } finally {
      await deleteAccount(owner);
    }
  });

  it.each(SEARCH_FUNCTIONS)("sends a note's sealed note whole, a link's sealed note never, and nothing of another account's: %s", async (name) => {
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
      await sql`insert into public.item_content (item_id, user_id, title_sealed, tags) values (${note.id}, ${owner}, ${shaped(60)}, '{}')`;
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
      const { data, error } = await client.rpc(name, { ...wordArgs(name, ""), p_embedding: vector, p_embedding_model: "test/embed", p_min_similarity: 0.3, p_strong_similarity: null, p_limit: 51 });
      expect(error).toBeNull();
      expect(data.map((row: { id: string }) => row.id).sort()).toEqual([note.id, link.id].sort());
      const byId = Object.fromEntries(data.map((row: { id: string }) => [row.id, row]));
      expect(byId[note.id]).toMatchObject({ user_note: null, user_note_sealed: asBytea(big), title_sealed: asBytea(shaped(60)), matched: ["meaning"] });
      expect(byId[link.id]).toMatchObject({ source_url: null, source_url_sealed: asBytea(shaped(50)), user_note_sealed: null });
      // A sealed value has no words to be found by: nothing readable to match.
      const words = await client.rpc(name, { ...wordArgs(name, "ab"), p_embedding: null, p_embedding_model: null, p_min_similarity: 0.3, p_strong_similarity: null, p_limit: 51 });
      expect(words).toMatchObject({ error: null, data: [] });
    } finally {
      await deleteAccount(owner);
      await deleteAccount(other);
    }
  });
});
