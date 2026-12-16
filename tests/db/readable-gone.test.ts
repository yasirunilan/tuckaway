import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { sealContent } from "../sealed";
import { admin, createAccount, deleteAccount, keyOf, PNG, sealedFor, signInWithCode } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";

// USE-143: no readable copy of saved content is left. The readable columns
// are gone, so the database refuses a direct insert or update that names one,
// by a session and by the service role; a link and a note must hold their
// content sealed; a sealed column refuses plain text; and the items bucket
// refuses an upload labelled as an image. Each refusal stores nothing, and
// each has a positive case beside it, so none passes on an empty database.
// Accounts are made up; tests/db/sealed-columns.test.ts holds each sealed
// column's shape and size.

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

const NO_COLUMN = "PGRST204";
const CHECK_VIOLATION = "23514";

const ITEM_COLUMNS = ["source_url", "final_url", "user_note"] as const;
const CONTENT_COLUMNS = ["title", "summary", "item_type", "tags", "extracted_text", "owner_title", "owner_tags_added", "owner_tags_removed"] as const;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

type Who = "session" | "service role";

let a: { id: string; client: SupabaseClient };
let b: { id: string; client: SupabaseClient };

async function account(name: string) {
  const email = `readable-gone-${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  return { id, client: await signInWithCode(email) };
}

beforeAll(async () => {
  [a, b] = await Promise.all([account("a"), account("b")]);
});

afterAll(async () => {
  for (const user of [a, b]) {
    // Files first: an account's delete does not take its folder.
    const listed = await admin.storage.from("items").list(user.id);
    const names = (listed.data ?? []).filter((entry) => entry.id !== null).map((entry) => `${user.id}/${entry.name}`);
    if (names.length > 0) await admin.storage.from("items").remove(names);
    await deleteAccount(user.id);
  }
  await sql.end();
});

const clientOf = (who: Who) => (who === "session" ? a.client : admin);
/** What only the service role names: the owner, which a session's insert takes from its session. */
const ownerOf = (who: Who) => (who === "session" ? {} : { user_id: a.id });
const itemCount = async (userId: string) => (await sql<{ n: number }[]>`select count(*)::int as n from public.items where user_id = ${userId}`)[0].n;

/** A note of A's, saved "don't analyze" so no job is queued, sealed as the app saves it. */
async function sealedNote(who: Who, change: Record<string, unknown> = {}) {
  const id = randomUUID();
  return clientOf(who)
    .from("items")
    .insert({ id, kind: "note", skip_ai: true, user_note_sealed: await sealedFor(a.id, "items.user_note", id, "a made-up note"), ...ownerOf(who), ...change })
    .select("id");
}

describe.each(["session", "service role"] as const)("as the %s", (who) => {
  it("saves a sealed note and a sealed link, so the refusals below are of something that works", async () => {
    const note = await sealedNote(who);
    expect(note.error).toBeNull();
    const id = randomUUID();
    const link = await clientOf(who)
      .from("items")
      .insert({ id, kind: "link", skip_ai: true, source_url_sealed: await sealedFor(a.id, "items.source_url", id, "https://example.com/made-up"), ...ownerOf(who) })
      .select("id");
    expect(link.error).toBeNull();
    expect([note.data, link.data].map((rows) => rows?.length)).toEqual([1, 1]);
  });

  it.each(ITEM_COLUMNS)("refuses an insert naming items.%s, and stores nothing", async (column) => {
    const before = await itemCount(a.id);
    const value = column === "user_note" ? "a readable note" : "https://example.com/readable";
    const { error } = await sealedNote(who, { [column]: value });
    expect(error?.code).toBe(NO_COLUMN);
    expect(await itemCount(a.id)).toBe(before);
  });

  it.each(ITEM_COLUMNS)("refuses an update naming items.%s, and changes nothing", async (column) => {
    const { data } = await sealedNote(who);
    const id = data![0].id as string;
    const [before] = await sql`select i::text as row from public.items i where id = ${id}`;
    const { error } = await clientOf(who).from("items").update({ [column]: "readable" }).eq("id", id);
    expect(error?.code).toBe(NO_COLUMN);
    const [after] = await sql`select i::text as row from public.items i where id = ${id}`;
    expect(after.row).toBe(before.row);
  });

  it("refuses a link with no sealed address and a note with no sealed note", async () => {
    const before = await itemCount(a.id);
    const insert = (columns: Record<string, unknown>) => clientOf(who).from("items").insert({ id: randomUUID(), skip_ai: true, ...ownerOf(who), ...columns });
    expect((await insert({ kind: "link" })).error?.code).toBe(CHECK_VIOLATION);
    expect((await insert({ kind: "link", user_note_sealed: SEALED_SHAPE })).error?.code).toBe(CHECK_VIOLATION);
    expect((await insert({ kind: "note" })).error?.code).toBe(CHECK_VIOLATION);
    expect(await itemCount(a.id)).toBe(before);
  });

  it.each(["source_url_sealed", "user_note_sealed"])("refuses plain text in items.%s", async (column) => {
    const before = await itemCount(a.id);
    const kind = column === "source_url_sealed" ? "link" : "note";
    const { error } = await clientOf(who).from("items").insert({ id: randomUUID(), kind, skip_ai: true, ...ownerOf(who), [column]: "https://example.com/plain text" });
    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(await itemCount(a.id)).toBe(before);
  });

  it.each(IMAGE_TYPES)("refuses an upload labelled %s, and stores nothing", async (contentType) => {
    const id = randomUUID();
    const path = `${a.id}/${id}.png`;
    const bytes = contentType === "image/png" ? PNG : sealContent(await keyOf(a.id), "storage.items", id, PNG);
    const { error } = await clientOf(who).storage.from("items").upload(path, bytes, { contentType });
    expect(error).not.toBeNull();
    expect(String((error as { statusCode?: unknown }).statusCode ?? "")).toBe("415");
    expect((await admin.storage.from("items").list(a.id, { search: id })).data).toEqual([]);
  });

  it("stores an upload labelled application/octet-stream", async () => {
    const id = randomUUID();
    const path = `${a.id}/${id}.png`;
    const { error } = await clientOf(who).storage.from("items").upload(path, sealContent(await keyOf(a.id), "storage.items", id, PNG), { contentType: "application/octet-stream" });
    expect(error).toBeNull();
    expect((await admin.storage.from("items").list(a.id, { search: id })).data?.map((entry) => entry.metadata?.mimetype)).toEqual(["application/octet-stream"]);
  });
});

describe("item_content as the service role, the worker's key", () => {
  let itemId: string;

  beforeAll(async () => {
    const { data, error } = await sealedNote("service role");
    if (error) throw new Error(`note: ${error.message}`);
    itemId = data![0].id as string;
  });

  it("stores a sealed description, so the refusals below are of something that works", async () => {
    const { error } = await admin.from("item_content").insert({ item_id: itemId, user_id: a.id, title_sealed: await sealedFor(a.id, "item_content.title", itemId, "A made-up title") });
    expect(error).toBeNull();
    await sql`delete from public.item_content where item_id = ${itemId}`;
  });

  it.each(CONTENT_COLUMNS)("refuses an insert or update naming item_content.%s, and stores nothing", async (column) => {
    const value = column.includes("tags") ? ["readable"] : "readable";
    const inserted = await admin.from("item_content").insert({ item_id: itemId, user_id: a.id, [column]: value });
    expect(inserted.error?.code).toBe(NO_COLUMN);
    expect(await sql`select 1 from public.item_content where item_id = ${itemId}`).toHaveLength(0);
    await sql`insert into public.item_content (item_id, user_id, model) values (${itemId}, ${a.id}, 'test/describe')`;
    try {
      const updated = await admin.from("item_content").update({ [column]: value }).eq("item_id", itemId);
      expect(updated.error?.code).toBe(NO_COLUMN);
      const [row] = await sql`select c::text as row from public.item_content c where item_id = ${itemId}`;
      expect(row.row).not.toContain("readable");
    } finally {
      await sql`delete from public.item_content where item_id = ${itemId}`;
    }
  });

  it.each(["title_sealed", "summary_sealed", "item_type_sealed", "tags_sealed", "extracted_text_sealed"])("refuses plain text in item_content.%s", async (column) => {
    const { error } = await admin.from("item_content").insert({ item_id: itemId, user_id: a.id, [column]: "plain text anyone can read" });
    expect(error?.code).toBe(CHECK_VIOLATION);
    expect(await sql`select 1 from public.item_content where item_id = ${itemId}`).toHaveLength(0);
  });
});

describe("item_content's updated_at (decision 126, USE-143)", () => {
  // The trigger names the sealed columns and the model: a description moves
  // the stamp a correction is checked against, and a correction does not.
  it("moves on a new description, and on a new model alone, and not on a correction", async () => {
    const { data } = await sealedNote("service role");
    const id = data![0].id as string;
    await sql`insert into public.item_content (item_id, user_id, model, title_sealed) values (${id}, ${a.id}, 'test/describe', ${SEALED_SHAPE})`;
    const stamp = async () => (await sql<{ at: string }[]>`select updated_at::text as at from public.item_content where item_id = ${id}`)[0].at;
    // Backdated, so a move shows whatever the clock's resolution.
    const backdate = () => sql`update public.item_content set updated_at = '2026-01-01 00:00:00+00' where item_id = ${id}`;

    await backdate();
    const old = await stamp();
    await sql`update public.item_content set owner_title_sealed = ${SEALED_SHAPE}, owner_changed_at = now() where item_id = ${id}`;
    expect(await stamp(), "a correction").toBe(old);
    for (const [what, change] of [
      ["the title", () => sql`update public.item_content set title_sealed = ${SEALED_SHAPE} where item_id = ${id}`],
      ["the summary", () => sql`update public.item_content set summary_sealed = ${SEALED_SHAPE} where item_id = ${id}`],
      ["the type", () => sql`update public.item_content set item_type_sealed = ${SEALED_SHAPE} where item_id = ${id}`],
      ["the tags", () => sql`update public.item_content set tags_sealed = ${SEALED_SHAPE} where item_id = ${id}`],
      ["the text", () => sql`update public.item_content set extracted_text_sealed = ${SEALED_SHAPE} where item_id = ${id}`],
      ["the model", () => sql`update public.item_content set model = 'test/describe-2' where item_id = ${id}`],
    ] as const) {
      await backdate();
      await change();
      expect(await stamp(), what).not.toBe(old);
    }
  });
});

describe("two accounts (cross-account)", () => {
  it("A's session cannot upload into B's folder with the sealed label, and B's own upload is stored", async () => {
    const id = randomUUID();
    const path = `${b.id}/${id}.png`;
    const sealed = sealContent(await keyOf(b.id), "storage.items", id, PNG);
    const refused = await a.client.storage.from("items").upload(path, sealed, { contentType: "application/octet-stream" });
    expect(refused.error).not.toBeNull();
    expect((await admin.storage.from("items").list(b.id, { search: id })).data).toEqual([]);
    const own = await b.client.storage.from("items").upload(path, sealed, { contentType: "application/octet-stream" });
    expect(own.error).toBeNull();
    expect((await admin.storage.from("items").list(b.id, { search: id })).data).toHaveLength(1);
  });

  it("A's session cannot save a sealed note into B's account, and B's can", async () => {
    const before = await itemCount(b.id);
    const id = randomUUID();
    const note = await sealedFor(b.id, "items.user_note", id, "a made-up note");
    expect((await a.client.from("items").insert({ id, user_id: b.id, kind: "note", skip_ai: true, user_note_sealed: note })).error).not.toBeNull();
    expect(await itemCount(b.id)).toBe(before);
    expect((await b.client.from("items").insert({ id, kind: "note", skip_ai: true, user_note_sealed: note })).error).toBeNull();
    expect(await itemCount(b.id)).toBe(before + 1);
  });
});
