import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openAccountKey } from "@/lib/crypto";
import { ownWords, queryWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { sealContent, wrapAccountKey } from "../sealed";
import { admin, anon, createUserWithData, deleteUser, keyOf, parkQueuedJobs, PNG, sealedFor, type TestUser } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";

// User A is the attacker in these tests. User B is the victim.
let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("alice"), createUserWithData("bob")]);
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

const READABLE = [
  { table: "items", columns: "id, user_id", rows: 2 },
  { table: "item_content", columns: "item_id, user_id", rows: 1 },
  { table: "item_embeddings", columns: "item_id, user_id", rows: 1 },
  { table: "capture_tokens", columns: "id, user_id", rows: 1 },
  { table: "usage", columns: "user_id", rows: 1 },
] as const;

describe("a signed-in user", () => {
  // Without these, every "cannot read" test below would pass on an empty database.
  it.each(READABLE)("can read their own rows in $table", async ({ table, columns, rows }) => {
    const { data, error } = await a.client.from(table).select(columns);
    expect(error).toBeNull();
    expect(data).toHaveLength(rows);
    expect(data!.every((row) => (row as unknown as { user_id: string }).user_id === a.id)).toBe(true);
  });

  it.each(READABLE)("cannot read another user's rows in $table", async ({ table, columns }) => {
    const { data, error } = await a.client.from(table).select(columns).eq("user_id", b.id);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("cannot read another user's item by its id", async () => {
    const { data } = await a.client.from("items").select("id").eq("id", b.itemId);
    expect(data).toEqual([]);
    const content = await a.client.from("item_content").select("item_id").eq("item_id", b.itemId);
    expect(content.data).toEqual([]);
  });

  it("cannot find another user's content through search, even with that user's own fingerprints (USE-143)", async () => {
    // B's note gets its words, made with B's key, as the app stores them.
    const bKey = openAccountKey(b.id, wrapAccountKey(await keyOf(b.id)));
    const words = ownWords(bKey, { note: "bob secret note", sourceUrl: null, finalUrl: null });
    expect((await admin.from("items").update({ own_words: words, words_version: TOKENIZER_VERSION }).eq("id", b.itemId)).error).toBeNull();
    const { title, about, text, note, link } = queryWords(bKey, "secret");
    const args = { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link, p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_strong_similarity: null, p_limit: 51 };
    // Without this, the refusal below would pass if nothing could be found.
    const own = await b.client.rpc("search_sealed_items", args);
    expect(own.error).toBeNull();
    expect(own.data.map((row: { id: string }) => row.id)).toEqual([b.itemId]);
    const other = await a.client.rpc("search_sealed_items", args);
    expect(other).toMatchObject({ error: null, data: [] });
  });

  it("cannot change another user's item", async () => {
    const before = await admin.from("items").select("user_note_sealed").eq("id", b.itemId).single();
    expect(before.data?.user_note_sealed).toMatch(/^\\x01/);
    const { data } = await a.client.from("items").update({ user_note_sealed: SEALED_SHAPE }).eq("id", b.itemId).select("id");
    expect(data ?? []).toEqual([]);
    const check = await admin.from("items").select("user_note_sealed").eq("id", b.itemId).single();
    expect(check.data?.user_note_sealed).toBe(before.data?.user_note_sealed);
  });

  it("cannot delete another user's item", async () => {
    await a.client.from("items").delete().eq("id", b.itemId);
    const check = await admin.from("items").select("id").eq("id", b.itemId);
    expect(check.data).toHaveLength(1);
  });

  it("cannot create an item owned by another user", async () => {
    const id = randomUUID();
    const { error } = await a.client.from("items").insert({ id, user_id: b.id, kind: "note", user_note_sealed: await sealedFor(b.id, "items.user_note", id, "planted") });
    expect(error).not.toBeNull();
    const check = await admin.from("items").select("id").eq("id", id);
    expect(check.data).toEqual([]);
  });

  it("cannot point an item at another user's file", async () => {
    const { error } = await a.client.from("items").insert({ kind: "image", file_path: b.filePath });
    expect(error?.message).toMatch(/check constraint/);
  });

  it("cannot revoke or delete another user's capture token", async () => {
    await a.client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", b.tokenId);
    // Nobody deletes a token's row through the API, their own included (USE-398).
    for (const id of [b.tokenId, a.tokenId]) expect((await a.client.from("capture_tokens").delete().eq("id", id)).error?.code).toBe("42501");
    expect((await admin.from("capture_tokens").select("id").eq("id", a.tokenId)).data).toEqual([{ id: a.tokenId }]);
    const check = await admin.from("capture_tokens").select("revoked_at").eq("id", b.tokenId);
    expect(check.data).toEqual([{ revoked_at: null }]);
  });

  it("cannot read any capture token hash, even their own", async () => {
    const { data, error } = await a.client.from("capture_tokens").select("token_hash");
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });

  it("cannot reach the job queue at all", async () => {
    const read = await a.client.from("jobs").select("id");
    expect(read.error).not.toBeNull();
    const write = await a.client.from("jobs").insert({ user_id: a.id, item_id: a.itemId });
    expect(write.error).not.toBeNull();
  });

  it("cannot write enrichment results, embeddings, tokens or usage, even for themselves", async () => {
    const attempts = await Promise.all([
      a.client.from("item_content").update({ title_sealed: SEALED_SHAPE }).eq("item_id", a.itemId),
      a.client.from("item_content").delete().eq("item_id", a.itemId),
      // The owner's own corrections go through correct_item alone (USE-50).
      a.client.from("item_content").update({ owner_title_sealed: SEALED_SHAPE }).eq("item_id", a.itemId),
      a.client.from("item_content").update({ owner_tags_added_sealed: SEALED_SHAPE, owner_tags_removed_sealed: SEALED_SHAPE }).eq("item_id", a.itemId),
      a.client.from("item_content").update({ owner_changed_at: new Date().toISOString() }).eq("item_id", a.itemId),
      a.client.from("item_embeddings").insert({ item_id: a.imageItemId, user_id: a.id, model: "m", dimensions: 1, embedding: "[1]" }),
      // A hash of the right shape, so it is the missing privilege that refuses this and not the format check.
      a.client.from("capture_tokens").insert({ user_id: a.id, token_hash: "f".repeat(64), label: "forged" }),
      a.client.from("usage").update({ ai_input_tokens: 0 }).eq("user_id", a.id),
    ]);
    for (const attempt of attempts) expect(attempt.error).not.toBeNull();
  });

  it("cannot set the status or owner of their own item", async () => {
    const insert = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, status: "ready" });
    expect(insert.error).not.toBeNull();
    const status = await a.client.from("items").update({ status: "ready" }).eq("id", a.itemId);
    expect(status.error).not.toBeNull();
    const owner = await a.client.from("items").update({ user_id: b.id }).eq("id", a.itemId);
    expect(owner.error).not.toBeNull();
  });
});

describe("a signed-out visitor", () => {
  it.each(["items", "item_content", "item_embeddings", "capture_tokens", "jobs", "usage"])(
    "cannot read %s",
    async (table) => {
      const { data } = await anon.from(table).select("*");
      expect(data ?? []).toEqual([]);
    },
  );

  it("cannot create an item", async () => {
    const { error } = await anon.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE });
    expect(error).not.toBeNull();
  });

  it("cannot read, list or upload files", async () => {
    expect((await anon.storage.from("items").download(b.filePath)).error).not.toBeNull();
    expect((await anon.storage.from("items").list(b.id)).data ?? []).toEqual([]);
    expect((await anon.storage.from("items").upload(`${b.id}/x.png`, PNG, { contentType: "image/png" })).error).not.toBeNull();
  });

  it("cannot fetch a file through its public address", async () => {
    const { data } = anon.storage.from("items").getPublicUrl(b.filePath);
    const response = await fetch(data.publicUrl);
    expect(response.ok).toBe(false);
  });
});

describe("files", () => {
  it("can be looked up and listed by their owner, though not downloaded straight from storage (USE-133)", async () => {
    const { data, error } = await a.client.storage.from("items").info(a.filePath);
    expect(error).toBeNull();
    // Sealed with the account's key (USE-140): the picture and 29 bytes.
    expect(data?.size).toBe(PNG.length + 29);
    expect(((await a.client.storage.from("items").list(a.id)).data ?? []).map((file) => `${a.id}/${file.name}`)).toContain(a.filePath);
    // Only the app's image route and the worker read a file's bytes, with the service key (threat 239).
    expect((await a.client.storage.from("items").download(a.filePath)).error).not.toBeNull();
    expect((await admin.storage.from("items").download(a.filePath)).data?.size).toBe(PNG.length + 29);
  });

  it("cannot be read, listed or signed by another user", async () => {
    expect((await a.client.storage.from("items").download(b.filePath)).error).not.toBeNull();
    // The look-up is still a session's own, so the folder rule is what refuses it.
    expect((await a.client.storage.from("items").info(b.filePath)).error).not.toBeNull();
    expect((await a.client.storage.from("items").list(b.id)).data ?? []).toEqual([]);
    expect((await a.client.storage.from("items").createSignedUrl(b.filePath, 60)).error).not.toBeNull();
  });

  it("cannot be written into another user's folder, with the sealed label or any other", async () => {
    const id = randomUUID();
    const path = `${b.id}/${id}.png`;
    // Sealed for B's item with B's key, so only the folder can refuse it.
    const sealed = sealContent(await keyOf(b.id), "storage.items", id, PNG);
    for (const contentType of ["application/octet-stream", "image/png"]) {
      const { error } = await a.client.storage.from("items").upload(path, sealed, { contentType });
      expect(error, contentType).not.toBeNull();
    }
    expect((await admin.storage.from("items").list(b.id)).data).toHaveLength(1);
  });

  it("cannot be deleted by another user", async () => {
    await a.client.storage.from("items").remove([b.filePath]);
    expect((await admin.storage.from("items").download(b.filePath)).error).toBeNull();
  });

  it("cannot be overwritten, even by their owner", async () => {
    const { error } = await a.client.storage.from("items").upload(a.filePath, sealContent(await keyOf(a.id), "storage.items", a.imageItemId, PNG), { contentType: "application/octet-stream", upsert: true });
    expect(error).not.toBeNull();
  });

  it("must carry the sealed label (USE-143)", async () => {
    const { error } = await a.client.storage.from("items").upload(`${a.id}/${randomUUID()}.html`, "<script>1</script>", { contentType: "text/html" });
    expect(error).not.toBeNull();
  });
});

describe("the data model", () => {
  it("refuses a child row whose owner differs from its item's owner", async () => {
    // Even the privileged worker cannot attach B's content to A's account.
    const { error } = await admin.from("item_embeddings").insert({ item_id: b.imageItemId, user_id: a.id, model: "m", dimensions: 1, embedding: "[1]" });
    expect(error?.message).toMatch(/foreign key/);
  });

  it("queues exactly one job and counts the capture when an item is saved", async () => {
    const before = await admin.from("usage").select("captures").eq("user_id", a.id).single();
    const id = randomUUID();
    const { data, error } = await a.client.from("items").insert({ id, kind: "note", user_note_sealed: await sealedFor(a.id, "items.user_note", id, "queued") }).select("id, status").single();
    expect(error).toBeNull();
    expect(data?.status).toBe("pending");
    const jobs = await admin.from("jobs").select("kind, status, user_id").eq("item_id", data!.id);
    expect(jobs.data).toEqual([{ kind: "enrich", status: "queued", user_id: a.id }]);
    const after = await admin.from("usage").select("captures").eq("user_id", a.id).single();
    expect(after.data!.captures).toBe(before.data!.captures + 1);
    await admin.from("items").delete().eq("id", data!.id);
  });

  it("does not queue AI work for an item marked don't analyze", async () => {
    const { data } = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }).select("id, status").single();
    expect(data?.status).toBe("ready");
    expect((await admin.from("jobs").select("id").eq("item_id", data!.id)).data).toEqual([]);
    await admin.from("items").delete().eq("id", data!.id);
  });

  it("removes content, vectors and jobs when an item is deleted", async () => {
    const { data: item } = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE }).select("id").single();
    await admin.from("item_content").insert({ item_id: item!.id, user_id: a.id, title_sealed: SEALED_SHAPE });
    await admin.from("item_embeddings").insert({ item_id: item!.id, user_id: a.id, model: "m", dimensions: 1, embedding: "[1]" });
    // Through delete_item, the only way a signed-in user deletes an item (USE-45).
    expect(await a.client.rpc("delete_item", { p_item_id: item!.id })).toMatchObject({ data: "deleted", error: null });
    for (const table of ["item_content", "item_embeddings", "jobs"]) {
      expect((await admin.from(table).select("item_id").eq("item_id", item!.id)).data).toEqual([]);
    }
  });

  it("removes everything a user owns when the account is deleted", async () => {
    const temp = await createUserWithData("carol");
    await deleteUser(temp);
    for (const table of ["items", "item_content", "item_embeddings", "capture_tokens", "jobs", "usage"]) {
      expect((await admin.from(table).select("user_id").eq("user_id", temp.id)).data).toEqual([]);
    }
  });
});

// USE-85 (threat 188): after saving, an item's "don't analyze" mark changes
// only through analyze_item and the setting's trigger. A session has no
// UPDATE privilege on the column, so Postgres refuses the statement before
// row-level security reads any row: the same answer for the caller's own
// item, another account's item and an id that does not exist.
describe("the \"don't analyze\" mark after saving (USE-85)", () => {
  const NO_PRIVILEGE = "42501";
  let quiet: string;
  let waiting: string;
  let analyzed: string;

  /** What a refused update must leave exactly as it was. */
  const state = async (itemId: string) => ({
    item: (await admin.from("items").select("skip_ai, status, user_note_sealed, updated_at").eq("id", itemId).single()).data,
    jobs: (await admin.from("jobs").select("id, status, run_after, updated_at").eq("item_id", itemId).order("id")).data,
    content: (await admin.from("item_content").select("title_sealed, summary_sealed").eq("item_id", itemId)).data,
  });

  beforeAll(async () => {
    // Sealed with a shape no key opens: no worker reads these (parkQueuedJobs below).
    const marked = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }).select("id, status, skip_ai").single();
    expect(marked.data).toMatchObject({ status: "ready", skip_ai: true });
    quiet = marked.data!.id;
    const pending = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE }).select("id, status, skip_ai").single();
    expect(pending.data).toMatchObject({ status: "pending", skip_ai: false });
    waiting = pending.data!.id;
    // Ready with a description, as the worker leaves an item it has analyzed.
    const read = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE }).select("id").single();
    analyzed = read.data!.id;
    expect((await admin.from("item_content").insert({ item_id: analyzed, user_id: a.id, title_sealed: SEALED_SHAPE, summary_sealed: SEALED_SHAPE })).error).toBeNull();
    expect((await admin.from("jobs").update({ status: "done" }).eq("item_id", analyzed)).error).toBeNull();
    expect((await admin.from("items").update({ status: "ready" }).eq("id", analyzed)).error).toBeNull();
    // No worker on a shared stack may read these while the tests compare them.
    await parkQueuedJobs(a);
  });

  // "can read their own rows" counts A's rows, and may run after this block.
  afterAll(async () => {
    const { error } = await admin.from("items").delete().in("id", [quiet, waiting, analyzed]).eq("user_id", a.id);
    expect(error).toBeNull();
  });

  it("refuses the owner clearing it on a ready item, which is left with no job", async () => {
    const before = await state(quiet);
    expect(before).toMatchObject({ item: { skip_ai: true, status: "ready" }, jobs: [] });
    const cleared = await a.client.from("items").update({ skip_ai: false }).eq("id", quiet).select("id");
    expect(cleared.error?.code).toBe(NO_PRIVILEGE);
    expect(await state(quiet)).toEqual(before);
  });

  it("refuses the owner setting it on an analyzed item, which keeps its description", async () => {
    const before = await state(analyzed);
    expect(before).toMatchObject({
      item: { skip_ai: false, status: "ready" },
      jobs: [{ status: "done" }],
      content: [{ title_sealed: SEALED_SHAPE, summary_sealed: SEALED_SHAPE }],
    });
    const set = await a.client.from("items").update({ skip_ai: true }).eq("id", analyzed).select("id");
    expect(set.error?.code).toBe(NO_PRIVILEGE);
    expect(await state(analyzed)).toEqual(before);
  });

  it("refuses the owner setting it on a waiting item, whose job stays queued", async () => {
    const before = await state(waiting);
    expect(before).toMatchObject({ item: { skip_ai: false, status: "pending" }, jobs: [{ status: "queued" }] });
    const set = await a.client.from("items").update({ skip_ai: true }).eq("id", waiting).select("id");
    expect(set.error?.code).toBe(NO_PRIVILEGE);
    expect(await state(waiting)).toEqual(before);
  });

  it("refuses it together with the note, and the sealed note alone too (USE-143)", async () => {
    // The readable note was the one column a session could change after
    // saving; it went with USE-143, so no column of an item is the session's
    // to change. The positive control is that the item is there to be read.
    const before = await state(quiet);
    expect(before.item).toMatchObject({ skip_ai: true });
    const both = await a.client.from("items").update({ user_note_sealed: SEALED_SHAPE, skip_ai: false }).eq("id", quiet).select("id");
    expect(both.error?.code).toBe(NO_PRIVILEGE);
    const note = await a.client.from("items").update({ user_note_sealed: SEALED_SHAPE }).eq("id", quiet).select("id");
    expect(note.error?.code).toBe(NO_PRIVILEGE);
    expect(await state(quiet)).toEqual(before);
  });

  it("refuses an update with no id filter", async () => {
    const before = await Promise.all([quiet, waiting, analyzed].map(state));
    const all = await a.client.from("items").update({ skip_ai: false }).neq("id", randomUUID()).select("id");
    expect(all.error?.code).toBe(NO_PRIVILEGE);
    expect(await Promise.all([quiet, waiting, analyzed].map(state))).toEqual(before);
  });

  it("refuses another account either way, with the same answer as for an id that does not exist", async () => {
    const before = await Promise.all([quiet, waiting].map(state));
    for (const [id, value] of [[quiet, false], [waiting, true], [randomUUID(), false], [randomUUID(), true]] as const) {
      const attempt = await b.client.from("items").update({ skip_ai: value }).eq("id", id).select("id");
      expect({ code: attempt.error?.code, data: attempt.data }).toEqual({ code: NO_PRIVILEGE, data: null });
    }
    const all = await b.client.from("items").update({ skip_ai: false }).neq("id", randomUUID()).select("id");
    expect(all.error?.code).toBe(NO_PRIVILEGE);
    expect(await Promise.all([quiet, waiting].map(state))).toEqual(before);
  });

  // Its own account: turning the setting on stops every waiting item of the
  // account's, and analyze_item changes the item it is given, which would
  // break the other tests here if they ran after it on A's items.
  it("still changes through its two writers: analyze_item clears it, and the setting's trigger sets it", async () => {
    const own = await createUserWithData("writers");
    try {
      const marked = await own.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true }).select("id, status").single();
      expect(marked.data?.status).toBe("ready");
      const pending = await own.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE }).select("id, status").single();
      expect(pending.data?.status).toBe("pending");
      const [ownQuiet, ownWaiting] = [marked.data!.id, pending.data!.id];
      await parkQueuedJobs(own);

      const analyzedNow = await own.client.rpc("analyze_item", { p_item_id: ownQuiet });
      expect(analyzedNow).toMatchObject({ data: "queued", error: null });
      expect((await state(ownQuiet)).item).toMatchObject({ skip_ai: false, status: "pending" });
      await parkQueuedJobs(own);

      const setting = await own.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
      expect(setting.error).toBeNull();
      for (const id of [ownQuiet, ownWaiting]) {
        const after = await state(id);
        expect(after.item).toMatchObject({ skip_ai: true, status: "ready" });
        expect(after.jobs!.map((job) => job.status)).toEqual(["done"]);
      }
    } finally {
      await deleteUser(own);
    }
  });
});
