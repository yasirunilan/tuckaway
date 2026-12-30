import { createHash, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { openAccountKey, type AccountKey } from "@/lib/crypto";
import { headWords, ownWords, textWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { admin, anon, blockedBy, createAccount, createUserWithData, deleteUser, keyOf, parkQueuedJobs, PNG, sealedContent, sealedItem, signInWithCode, withImageReadKey, type TestUser } from "./helpers";
import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { foundByWords } from "./opened";
import { SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { storeSealedImage } from "./sealed-files";

// Deleting an item (USE-45): the database function `delete_item`, called the
// way the app calls it (the owner's own session through the database API),
// and the route in front of it, with real session cookies. The service key is
// never in reach of the route here.
//
// A is the owner. B is the other account: the attacker in the cross-account
// tests. Every cross-account test also deletes something of A's for real
// first or afterwards, so it cannot pass on an empty database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
// A capture would start a worker run after its reply; these tests run none.
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Deleting must work with no service key in reach (rule 2). If a module on
// this path asked for one, these tests would fail here rather than pass.
delete process.env.SUPABASE_SECRET_KEY;

const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { loadItemPage } = await import("@/lib/items/deps");

// The database's owner, for what neither signed-in users nor the service role may read.
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("delete-alice"), createUserWithData("delete-bob")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
}, 60_000);

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type AskOptions = { headers?: Record<string, string>; query?: string; body?: string };

/** One DELETE the way the item page sends it, for `user`'s session. */
function ask(user: SessionUser | null, id: string, options: AskOptions = {}): Promise<Response> {
  const request = new Request(`http://localhost:3000/api/items/${encodeURIComponent(id)}${options.query ?? ""}`, {
    method: "DELETE",
    headers: { ...PAGE_HEADERS, "content-type": "application/json", ...(user ? { "x-tuckaway-account": user.id } : {}), ...options.headers },
    body: options.body ?? "{}",
  });
  return withJar(user?.jar, () => deleteRoute(request, { params: Promise.resolve({ id }) }));
}

/** Status, body and every header but the date: all a caller could tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].filter(([name]) => name !== "date").sort() };
}

/** Every row and file a user owns, as text, to prove that nothing of theirs changed. */
async function snapshot(user: TestUser): Promise<string> {
  const rows = {
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    item_content: await sql`select * from public.item_content where user_id = ${user.id} order by item_id`,
    item_embeddings: await sql`select item_id, user_id, model, dimensions from public.item_embeddings where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
    image_cleanups: await sql`select * from public.image_cleanups where user_id = ${user.id} order by item_id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    capture_tokens: await sql`select * from public.capture_tokens where user_id = ${user.id} order by id`,
    item_deletions: await sql`select * from public.item_deletions where user_id = ${user.id} order by item_id`,
    queue_served: await sql`select * from public.queue_served where user_id = ${user.id}`,
    imports: await sql`select * from public.imports where user_id = ${user.id} order by id`,
    files: await sql`select name from storage.objects where bucket_id = 'items' and name like ${`${user.id}/%`} order by name`,
  };
  return JSON.stringify(rows);
}

/** What must not change when an item is deleted: the account's counters, its imports and its tokens. */
async function untouched(user: TestUser): Promise<string> {
  const rows = {
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    queue_served: await sql`select * from public.queue_served where user_id = ${user.id}`,
    imports: await sql`select * from public.imports where user_id = ${user.id} order by id`,
    capture_tokens: await sql`select * from public.capture_tokens where user_id = ${user.id} order by id`,
  };
  return JSON.stringify(rows);
}

/** Everything of one item, wherever it could be left. */
async function traces(itemId: string, filePath?: string | null) {
  const [row] = await sql`
    select (select count(*)::int from public.items where id = ${itemId}) as items,
           (select count(*)::int from public.item_content where item_id = ${itemId}) as content,
           (select count(*)::int from public.item_embeddings where item_id = ${itemId}) as vectors,
           (select count(*)::int from public.jobs where item_id = ${itemId}) as jobs,
           (select count(*)::int from public.image_cleanups where item_id = ${itemId}) as cleanups,
           (select count(*)::int from storage.objects where bucket_id = 'items' and name = ${filePath ?? ""}) as files,
           (select count(*)::int from public.item_deletions where item_id = ${itemId}) as tombstones`;
  return row as { items: number; content: number; vectors: number; jobs: number; cleanups: number; files: number; tombstones: number };
}

const GONE = { items: 0, content: 0, vectors: 0, jobs: 0, cleanups: 0, files: 0, tombstones: 1 };

/** The account's key as the app opens it: the one it has, or a made-up one stored for it. */
async function appKeyOf(userId: string): Promise<AccountKey> {
  await keyOf(userId);
  const [row] = await sql<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${userId}`;
  return openAccountKey(userId, { kekId: row.kek_id, wrapped: row.wrapped });
}

/**
 * A note of `user`'s, saved "don't analyze" (no job is queued), then set as
 * a test needs. Sealed, with its words as fingerprints, as the app saves it
 * (USE-143).
 */
async function note(user: TestUser, change: Record<string, unknown> = {}, words = `note ${randomUUID()}`): Promise<string> {
  const id = randomUUID();
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind: "note", user_note: words, skip_ai: true }));
  if (inserted.error) throw new Error(`note: ${inserted.error.message}`);
  // As the database's owner: no API role writes an item's words.
  await sql`update public.items set own_words = ${ownWords(await appKeyOf(user.id), { note: words, sourceUrl: null, finalUrl: null })}::int4[], words_version = ${TOKENIZER_VERSION} where id = ${id}`;
  if (Object.keys(change).length > 0) {
    const changed = await admin.from("items").update(change).eq("id", id).eq("user_id", user.id);
    if (changed.error) throw new Error(`note: ${changed.error.message}`);
  }
  return id;
}

/** Description, its words and vector, as a worker leaves them: sealed, the words as fingerprints. */
async function describe_(user: TestUser, itemId: string, title: string) {
  const key = await appKeyOf(user.id);
  const text = `${title} text`;
  const content = await admin.from("item_content").insert(await sealedContent({ item_id: itemId, user_id: user.id, title, summary: "s", tags: ["t"], extracted_text: text }));
  if (content.error) throw new Error(`content: ${content.error.message}`);
  await sql`update public.item_content set head_words = ${headWords(key, { title, summary: "s", tags: ["t"] })}::int4[], text_words = ${textWords(key, text)}::int4[], words_version = ${TOKENIZER_VERSION} where item_id = ${itemId}`;
  const vector = await admin.from("item_embeddings").insert({ item_id: itemId, user_id: user.id, model: "fake/embed", dimensions: 3, embedding: "[0.1,0.2,0.3]" });
  if (vector.error) throw new Error(`vector: ${vector.error.message}`);
}

/** An image of `user`'s with its file in storage. */
async function image(user: TestUser): Promise<{ id: string; path: string }> {
  const id = randomUUID();
  const path = `${user.id}/${id}.png`;
  await storeSealedImage(admin, path, user.id, id, PNG);
  const inserted = await admin.from("items").insert({ id, user_id: user.id, kind: "image", file_path: path, skip_ai: true });
  if (inserted.error) throw new Error(`image: ${inserted.error.message}`);
  return { id, path };
}

/** What the app's search finds for `user` by these words. */
async function searchFor(user: TestUser, words: string): Promise<string[]> {
  return (await foundByWords(user, words)).map((item) => item.id);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A capture token of `user`'s, made at runtime. Only its hash is stored. */
async function tokenFor(user: TestUser): Promise<string> {
  const secret = `test-${randomUUID()}`;
  const made = await admin.from("capture_tokens").insert({ user_id: user.id, token_hash: sha256(secret), label: "delete test" });
  if (made.error) throw new Error(`token: ${made.error.message}`);
  return sha256(secret);
}

function captureNote(user: SessionUser, id: string, extra: Record<string, unknown> = {}): Promise<Response> {
  return withJar(user.jar, () =>
    captureRoute(
      new Request("http://localhost:3000/api/capture", {
        method: "POST",
        headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id },
        body: JSON.stringify({ kind: "note", note: "back again?", id, ...extra }),
      }),
    ),
  );
}

// ---------------------------------------------------------------------------

describe("the owner deletes an item through the app", () => {
  it.each([
    ["a pending note", { status: "pending", skip_ai: false }],
    ["a ready note", { status: "ready" }],
    ["a note marked don't analyze", {}],
  ])("%s: everything of it goes, and the account's counters, imports and tokens stay", async (_name, change) => {
    const words = `delete-${randomUUID().slice(0, 8)}`;
    const id = await note(a, change, words);
    if ((change as { status?: string }).status === "pending") {
      const job = await admin.from("jobs").insert({ user_id: a.id, item_id: id, kind: "enrich", run_after: new Date(Date.now() + 365 * 86_400_000).toISOString() });
      expect(job.error).toBeNull();
    }
    await describe_(a, id, words);
    expect(await searchFor(a, words)).toContain(id);
    const counters = await untouched(a);
    const bob = await snapshot(b);

    const response = await ask(a, id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ result: "deleted", owner: a.id });

    expect(await traces(id)).toEqual(GONE);
    expect(await searchFor(a, words)).not.toContain(id);
    expect(await untouched(a)).toBe(counters);
    expect(await snapshot(b)).toBe(bob);
  });

  it("a failed item with its retry history: every job goes with it", async () => {
    const id = await note(a, { status: "failed", skip_ai: false });
    for (const error of ["ai_error", "timeout", "ai_error"]) {
      const job = await admin.from("jobs").insert({ user_id: a.id, item_id: id, kind: "enrich", status: "failed", attempts: 5, last_error: error });
      expect(job.error).toBeNull();
    }
    expect((await traces(id)).jobs).toBe(3);
    expect((await ask(a, id)).status).toBe(200);
    expect(await traces(id)).toEqual(GONE);
  });

  it("an image: its file is removed from storage, then the item, and its clean-up row with it (USE-58)", async () => {
    const { id, path } = await image(a);
    await describe_(a, id, "picture");
    expect(await traces(id, path)).toMatchObject({ files: 1, cleanups: 1 });
    expect((await ask(a, id)).status).toBe(200);
    expect(await traces(id, path)).toEqual(GONE);
  });

  it("an image whose file is already missing can still be deleted", async () => {
    const { id, path } = await image(a);
    expect((await admin.storage.from("items").remove([path])).error).toBeNull();
    expect((await traces(id, path)).files).toBe(0);
    expect((await ask(a, id)).status).toBe(200);
    expect(await traces(id, path)).toEqual(GONE);
  });

  it("an image left without its file, by a delete whose storage call finished after the 500: the page shows no picture, and deleting again finishes it", async () => {
    const { id, path } = await image(a);
    // The half-finished state: storage removed the file late, the row stayed.
    expect((await admin.storage.from("items").remove([path])).error).toBeNull();
    // The item page loads it with its picture's address; the picture itself is
    // "not found", which the page shows as the existing "Couldn't show this
    // image." state, not a missing page.
    const loaded = await withJar(a.jar, () => loadItemPage(id));
    expect(loaded.result).toMatchObject({ id, kind: "image", image: { url: `/api/items/${id}/image` } });
    // The image route reads the file with the service key since USE-133 (CLAUDE.md
    // rule 2), so the key is in reach for this one request only; deleting is not.
    const picture = await withImageReadKey(() =>
      withJar(a.jar, () =>
        imageRoute(new Request(`http://localhost:3000/api/items/${id}/image`, { headers: { ...PAGE_HEADERS, "sec-fetch-dest": "image" } }), { params: Promise.resolve({ id }) }),
      ),
    );
    expect(picture.status).toBe(404);
    expect((await ask(a, id)).status).toBe(200);
    expect(await traces(id, path)).toEqual(GONE);
  });

  it("a deleted item is not found afterwards, by the route and by the item's own read", async () => {
    const id = await note(a);
    expect((await ask(a, id)).status).toBe(200);
    const again = await whole(await ask(a, id));
    expect(again.status).toBe(404);
    expect(JSON.parse(again.body)).toEqual(NOT_FOUND);
    expect((await a.client.from("items").select("id").eq("id", id)).data).toEqual([]);
  });

  it("an imported image leaves its import, and the import's counts drop", async () => {
    const importId = randomUUID();
    expect((await a.client.from("imports").insert({ id: importId })).error).toBeNull();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const inserted = await a.client.from("items").insert(ids.map((id) => ({ id, kind: "image", file_path: `${a.id}/${id}.png`, import_id: importId })));
    expect(inserted.error).toBeNull();
    await parkQueuedJobs(a);
    const before = (await a.client.rpc("check_import", { p_import_id: importId })).data[0];
    expect(before).toMatchObject({ pending: 3 });
    const counters = await untouched(a);

    expect((await ask(a, ids[0])).status).toBe(200);
    // The import row, the day's counts and the tokens are as they were.
    expect(await untouched(a)).toBe(counters);
    // The server counts live items. (A check counts itself in usage, so it comes after.)
    expect((await a.client.rpc("check_import", { p_import_id: importId })).data[0]).toMatchObject({ pending: 2 });
    for (const id of ids.slice(1)) expect((await ask(a, id)).status).toBe(200);
    await sql`delete from public.imports where id = ${importId}`;
  });

  it("the tombstone holds the id, the owner and when, nothing else, and its owner can read it", async () => {
    const id = await note(a);
    expect((await ask(a, id)).status).toBe(200);
    const [row] = await sql`select * from public.item_deletions where item_id = ${id}`;
    expect(Object.keys(row).sort()).toEqual(["deleted_at", "item_id", "user_id"]);
    expect(row.user_id).toBe(a.id);
    const own = await a.client.from("item_deletions").select("item_id, user_id, deleted_at").eq("item_id", id);
    expect(own.data).toEqual([{ item_id: id, user_id: a.id, deleted_at: expect.any(String) }]);
  });
});

// ---------------------------------------------------------------------------

describe("delete_item through the database API", () => {
  it("deletes the owner's item and answers deleted, then not_found", async () => {
    const id = await note(a);
    expect(await a.client.rpc("delete_item", { p_item_id: id })).toMatchObject({ data: "deleted", error: null });
    expect(await a.client.rpc("delete_item", { p_item_id: id })).toMatchObject({ data: "not_found", error: null });
    expect(await traces(id)).toEqual(GONE);
  });

  it("refuses to delete an item whose file is still in storage: file_present, and nothing changes", async () => {
    const { id, path } = await image(a);
    const before = await snapshot(a);
    expect(await a.client.rpc("delete_item", { p_item_id: id })).toMatchObject({ data: "file_present", error: null });
    expect(await snapshot(a)).toBe(before);
    // As the app does it: the file, then the item.
    expect((await a.client.storage.from("items").remove([path])).data).toHaveLength(1);
    expect((await a.client.rpc("delete_item", { p_item_id: id })).data).toBe("deleted");
    expect(await traces(id, path)).toEqual(GONE);
  });

  it("answers not_found for a null id and an unknown one", async () => {
    expect((await a.client.rpc("delete_item", { p_item_id: null })).data).toBe("not_found");
    expect((await a.client.rpc("delete_item", { p_item_id: UNKNOWN })).data).toBe("not_found");
  });
});

// ---------------------------------------------------------------------------

describe("another account", () => {
  it("cannot delete A's items through the database API, and learns nothing: not_found, as for an unknown id", async () => {
    const before = await snapshot(a);
    for (const id of [a.itemId, a.imageItemId]) {
      expect(await b.client.rpc("delete_item", { p_item_id: id })).toMatchObject({ data: "not_found", error: null });
    }
    expect(await b.client.rpc("delete_item", { p_item_id: UNKNOWN })).toMatchObject({ data: "not_found", error: null });
    // A user cannot be named: there is no such parameter.
    for (const extra of [{ user_id: a.id }, { p_user_id: a.id }]) {
      const named = await b.client.rpc("delete_item", { p_item_id: a.itemId, ...extra });
      expect(named.data).toBeNull();
      expect(named.error).not.toBeNull();
    }
    expect(await snapshot(a)).toBe(before);
    // The same call deletes B's own item, so the refusals above are about ownership.
    const own = await note(b);
    expect((await b.client.rpc("delete_item", { p_item_id: own })).data).toBe("deleted");
  });

  it("gets one reply through the route for A's id, an unknown id, an already deleted id and a malformed id", async () => {
    const before = await snapshot(a);
    const gone = await note(b);
    expect((await ask(b, gone)).status).toBe(200);
    const replies = [];
    for (const id of [a.itemId, a.imageItemId, UNKNOWN, gone, "not-a-uuid", a.itemId.toUpperCase()]) replies.push(await whole(await ask(b, id)));
    for (const reply of replies) expect(reply).toEqual(replies[0]);
    expect(replies[0].status).toBe(404);
    expect(JSON.parse(replies[0].body)).toEqual(NOT_FOUND);
    expect(replies[0].body).not.toContain(a.id);
    expect(await snapshot(a)).toBe(before);
  });

  it("is refused before anything is read with A's account header, a query parameter, or body fields, and A's item stays", async () => {
    const before = await snapshot(a);
    // B's page claiming to be A's: the account check answers, the same for A and for any other id.
    const asA = await whole(await ask(b, a.itemId, { headers: { "x-tuckaway-account": a.id } }));
    const asNobody = await whole(await ask(b, a.itemId, { headers: { "x-tuckaway-account": UNKNOWN } }));
    expect(asA.status).toBe(409);
    expect(asA).toEqual(asNobody);
    for (const query of [`?user_id=${a.id}`, `?id=${a.itemId}`]) expect((await ask(b, a.itemId, { query })).status).toBe(400);
    for (const body of [JSON.stringify({ user_id: a.id }), JSON.stringify({ p_user_id: a.id }), JSON.stringify({ id: a.itemId })]) {
      expect((await ask(b, a.itemId, { body })).status).toBe(400);
    }
    expect(await snapshot(a)).toBe(before);
  });

  it("has no direct delete on items or on tombstones, and cannot read A's tombstones", async () => {
    const tomb = await note(a);
    expect((await ask(a, tomb)).status).toBe(200);
    const before = await snapshot(a);
    const items = await b.client.from("items").delete().eq("id", a.itemId).select("id");
    expect(items.error?.code).toBe("42501");
    const tombs = await b.client.from("item_deletions").delete().eq("item_id", tomb).select("item_id");
    expect(tombs.error?.code).toBe("42501");
    const planted = await b.client.from("item_deletions").insert({ item_id: randomUUID(), user_id: b.id });
    expect(planted.error?.code).toBe("42501");
    expect((await b.client.from("item_deletions").select("item_id").eq("item_id", tomb)).data).toEqual([]);
    expect(await snapshot(a)).toBe(before);
    // A reads the same row: the empty answer above is row-level security.
    expect((await a.client.from("item_deletions").select("item_id").eq("item_id", tomb)).data).toEqual([{ item_id: tomb }]);
  });

  it("cannot remove A's file from storage", async () => {
    const before = await snapshot(a);
    const removed = await b.client.storage.from("items").remove([a.filePath]);
    expect(removed.data ?? []).toEqual([]);
    expect(await snapshot(a)).toBe(before);
    expect((await traces(a.imageItemId, a.filePath)).files).toBe(1);
  });
});

describe("callers who are not the owner's session", () => {
  it("a signed-out visitor and the service role cannot run delete_item", async () => {
    const before = await snapshot(a);
    expect((await anon.rpc("delete_item", { p_item_id: a.itemId })).error?.code).toBe("42501");
    expect((await admin.rpc("delete_item", { p_item_id: a.itemId })).error?.code).toBe("42501");
    expect(await snapshot(a)).toBe(before);
  });

  it("a signed-out request to the route is 401 and changes nothing", async () => {
    const before = await snapshot(a);
    expect((await ask(null, a.itemId)).status).toBe(401);
    expect(await snapshot(a)).toBe(before);
  });

  it("the owner's own direct delete on items is refused: delete_item is the only way", async () => {
    const id = await note(a);
    const direct = await a.client.from("items").delete().eq("id", id).select("id");
    expect(direct.error?.code).toBe("42501");
    expect((await traces(id)).items).toBe(1);
    expect((await ask(a, id)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------

describe("a deleted id cannot be saved again", () => {
  it("by a session capture, a token capture, an import, or another account: 409 or conflict, and nothing is written", async () => {
    const id = await note(a);
    expect((await ask(a, id)).status).toBe(200);
    const beforeA = await snapshot(a);
    const beforeB = await snapshot(b);

    const again = await captureNote(a, id);
    expect(again.status).toBe(409);
    const byOther = await captureNote(b, id);
    expect(byOther.status).toBe(409);
    // The same answer as an id that another account holds: nothing new is learnt.
    const taken = await captureNote(b, a.itemId);
    expect({ status: byOther.status, body: await byOther.json() }).toEqual({ status: taken.status, body: await taken.json() });

    const importId = randomUUID();
    expect((await a.client.from("imports").insert({ id: importId })).error).toBeNull();
    const imported = await a.client.from("items").insert({ id, kind: "image", file_path: `${a.id}/${id}.png`, import_id: importId });
    expect(imported.error?.code).toBe("23505");
    await sql`delete from public.imports where id = ${importId}`;

    const hash = await tokenFor(a);
    const viaToken = await admin.rpc("capture_with_token", tokenSaveArgs(hash, { p_id: id }));
    expect(viaToken).toMatchObject({ data: "conflict", error: null });
    await sql`delete from public.capture_tokens where token_hash = ${hash}`;

    expect(await traces(id)).toEqual(GONE);
    expect(await snapshot(a)).toBe(beforeA);
    expect(await snapshot(b)).toBe(beforeB);
    // A fresh id still saves, so the refusals above are about the deleted id.
    const fresh = await captureNote(a, randomUUID());
    expect(fresh.status).toBe(201);
    await parkQueuedJobs(a);
  });

  it("an insert that waits on a delete still in progress fails once the delete commits", async () => {
    const id = await note(a);
    const first = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    const second = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    try {
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => (commit = resolve));
      let held!: (pid: number) => void;
      const ready = new Promise<number>((resolve) => (held = resolve));
      const [{ pid: waiter }] = await second`select pg_backend_pid() as pid`;
      const deleting = first.begin(async (tx) => {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        // The owner's session, as the database API sets it.
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: a.id, role: "authenticated" })}, true)`;
        const [row] = await tx`select public.delete_item(${id}) as answer`;
        held(pid);
        await gate;
        return row.answer;
      });
      const holder = await ready;
      const inserting = second`insert into public.items (id, user_id, kind, user_note_sealed) values (${id}, ${a.id}, 'note', ${SEALED_SHAPE})`.then(
        () => "inserted",
        (error: { code?: string }) => `error:${error.code}`,
      );
      // The insert is waiting on the id now.
      await blockedBy(sql, waiter, holder, inserting, { what: "the insert" }).finally(commit);
      expect(await deleting).toBe("deleted");
      expect(await inserting).toBe("error:23505");
      expect(await traces(id)).toEqual(GONE);
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  });
});

describe("deleting an account", () => {
  it("still works with deleted items, and leaves no tombstones", async () => {
    const email = `delete-account-${randomUUID()}@example.test`;
    const userId = await createAccount(email);
    const client = await signInWithCode(email);
    const id = randomUUID();
    expect((await client.from("items").insert({ id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true })).error).toBeNull();
    expect((await client.rpc("delete_item", { p_item_id: id })).data).toBe("deleted");
    const [{ n: before }] = await sql`select count(*)::int as n from public.item_deletions where user_id = ${userId}`;
    expect(before).toBe(1);
    expect((await admin.auth.admin.deleteUser(userId)).error).toBeNull();
    const [{ n: after }] = await sql`select count(*)::int as n from public.item_deletions where user_id = ${userId}`;
    expect(after).toBe(0);
  });
});
