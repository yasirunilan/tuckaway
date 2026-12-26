import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { cameraWebp, makeExtendedWebp, WEBP_SAMPLE } from "@/lib/worker/enrichers/image-samples";

import { cookieHeader, PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createAccount, createUserWithData, deleteAccount, deleteUser, emptyFolder, parkQueuedJobs, PNG, sealedFor, signInWithCode, type TestUser } from "./helpers";
import { openStoredSmallImage, SEALED_LABEL, sealImage, sealSmallImage } from "./sealed-files";

// Small copies of saved pictures for the home list and search (USE-115,
// decisions 164 to 166, threats 250 to 252), against the local database and
// file storage, as two accounts: A is the owner, B the other account. Every
// refusal has a positive case beside it, so no test passes on an empty
// stack. The browser that makes the copies is in src/lib/save/shrink.test.ts;
// the counts' share of the allowance and the estimate is in
// tests/db/data-budget.test.ts.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The image route reads files with it since USE-133 (CLAUDE.md rule 2). The endpoint never does.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { POST: smallRoute } = await import("@/app/api/items/[id]/small-image/route");
const { DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const MARKER = "MADE-UP-USE-115-MARKER";
const VECTOR = [0.1, 0.2, 0.3];

let a: SessionUser;
let b: SessionUser;
/** Items a test added, removed after it with their files. */
const added: { user: TestUser; itemId: string }[] = [];
/** Rows planted straight into storage.objects, removed after the test. */
const planted: string[] = [];
const accounts: string[] = [];

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("small-a"), createUserWithData("small-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
}, 60_000);

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterEach(async () => {
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${planted})`;
  });
  planted.length = 0;
  for (const { user, itemId } of added.splice(0)) {
    await admin.storage.from("items").remove([`${user.id}/${itemId}.png`, `${user.id}/${itemId}.small.jpg`, `${user.id}/${itemId}.small.webp`]);
    await admin.from("items").delete().eq("id", itemId).eq("user_id", user.id);
  }
});

afterAll(async () => {
  try {
    await Promise.all([deleteUser(a), deleteUser(b)]);
    for (const id of accounts) {
      await emptyFolder(id);
      await deleteAccount(id);
    }
  } finally {
    await sql.end();
  }
});

/** An image item of `user`'s with its original stored sealed, as a confirmed save leaves it. */
async function picture(user: TestUser): Promise<string> {
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.png`;
  const upload = await admin.storage.from("items").upload(path, await sealImage(user.id, itemId, PNG), { contentType: SEALED_LABEL });
  if (upload.error) throw new Error(`store: ${upload.error.message}`);
  const item = await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "image", status: "ready", file_path: path, skip_ai: true });
  if (item.error) throw new Error(`store: ${item.error.message}`);
  added.push({ user, itemId });
  return itemId;
}

/** A note of `user`'s. */
async function note(user: TestUser): Promise<string> {
  const itemId = randomUUID();
  const { error } = await admin
    .from("items")
    .insert({ id: itemId, user_id: user.id, kind: "note", status: "ready", user_note_sealed: await sealedFor(user.id, "items.user_note", itemId, "a made-up note"), skip_ai: true });
  if (error) throw new Error(`note: ${error.message}`);
  added.push({ user, itemId });
  return itemId;
}

/** The small copy as the browser sends it, with `user`'s session: through the endpoint. */
async function sendSmall(user: SessionUser | null, id: string, bytes: Uint8Array, type = "image/webp", extra: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, origin: SITE, "sec-fetch-site": "same-origin", "content-type": type, ...extra };
  if (user) headers.cookie = cookieHeader(user.jar);
  const request = new NextRequest(`${SITE}/api/items/${id}/small-image`, { method: "POST", headers, body: new Uint8Array(bytes) });
  return withJar(user?.jar, () => smallRoute(request, { params: Promise.resolve({ id }) }), headers);
}

/** The list's request for an item's small copy, as an <img> sends it. */
async function askSmall(user: SessionUser | null, id: string): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" };
  if (user) headers.cookie = cookieHeader(user.jar);
  const request = new NextRequest(`${SITE}/api/items/${id}/image?size=small`, { headers });
  return withJar(user?.jar, () => imageRoute(request, { params: Promise.resolve({ id }) }), headers);
}

const smallName = (user: TestUser, itemId: string, extension = "webp") => `${user.id}/${itemId}.small.${extension}`;
const recorded = async (itemId: string) => (await sql`select small_file_path, updated_at from public.items where id = ${itemId}`)[0] as { small_file_path: string | null; updated_at: Date } | undefined;
const stored = async (name: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${name}`).length === 1;
const sentBytes = async (user: TestUser) =>
  (await sql<{ bytes: string | null }[]>`select month_sent_bytes::text as bytes from private.request_counts where user_id = ${user.id} and kind = 'image'`)[0]?.bytes ?? null;

/** Put `bytes` at `name` with the service key, as a file copied over by someone with that key would arrive. */
async function plant(name: string, bytes: Uint8Array) {
  const { error } = await admin.storage.from("items").upload(name, bytes, { contentType: SEALED_LABEL, upsert: true });
  if (error) throw new Error(`plant: ${error.message}`);
}

/** A row of storage.objects with the size and label given, and no bytes behind it, as the database owner. */
async function plantRow(name: string, size: number, label = SEALED_LABEL) {
  await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size, mimetype: label })})`;
  planted.push(name);
}

describe("a small copy stored through the endpoint (the positive case)", () => {
  it("is sealed for its own field, kept without its metadata, recorded, and served to its owner from the list's address", async () => {
    const itemId = await picture(a);
    const sent = cameraWebp({ marker: MARKER, trailing: false });
    const response = await sendSmall(a, itemId, sent);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ result: "attached" });
    expect((await recorded(itemId))?.small_file_path).toBe(smallName(a, itemId));

    // Stored sealed: unreadable as it is, and its picture is the clean copy (threat 252).
    const file = await admin.storage.from("items").download(smallName(a, itemId));
    const bytes = Buffer.from(await file.data!.arrayBuffer());
    expect(bytes.includes(Buffer.from("WEBP"))).toBe(false);
    const opened = await openStoredSmallImage(a.id, itemId, bytes);
    expect(opened.subarray(8, 12).toString("latin1")).toBe("WEBP");
    expect(opened.includes(Buffer.from(MARKER))).toBe(false);

    const shown = await askSmall(a, itemId);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/webp");
    expect(Buffer.from(await shown.arrayBuffer()).equals(opened)).toBe(true);
    // Counted by its stored length, not 256 KiB (decision 166).
    expect(await sentBytes(a)).toBe(String(bytes.length));
  });

  it("answers a second call with 409 exists, and keeps the first copy", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    const again = await sendSmall(a, itemId, makeExtendedWebp({ width: 20, height: 10 }));
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("exists");
    const opened = await openStoredSmallImage(a.id, itemId, Buffer.from(await (await admin.storage.from("items").download(smallName(a, itemId))).data!.arrayBuffer()));
    expect(opened.equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
  });

  it("records the copy without moving the item's updated_at, so an open edit is not turned into a conflict", async () => {
    const itemId = await picture(a);
    const before = await recorded(itemId);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    const after = await recorded(itemId);
    expect(after?.small_file_path).toBe(smallName(a, itemId));
    expect(after?.updated_at.getTime()).toBe(before?.updated_at.getTime());
  });
});

describe("reading another account's small copy (threat 250)", () => {
  it("answers B's ?size=small for A's item with 404, sending and counting nothing, while A's own is served", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;

    const refused = await askSmall(b, itemId);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: "not_found", message: "There is nothing at this address." });
    expect(await sentBytes(b)).toBeNull();
    expect(await sentBytes(a)).toBeNull();

    expect((await askSmall(a, itemId)).status).toBe(200);
  });

  it("lets no session download a small copy straight from storage, its own included; the service key can", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    for (const user of [a, b]) {
      const { data, error } = await user.client.storage.from("items").download(smallName(a, itemId));
      expect(data).toBeNull();
      expect(error).not.toBeNull();
    }
    expect((await admin.storage.from("items").download(smallName(a, itemId))).data).not.toBeNull();
  });

  it("shows B no row of A's and no small copy's name of A's, in the item read and in search", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    await admin.from("item_embeddings").insert({ item_id: itemId, user_id: a.id, model: "fake/embed", dimensions: 3, embedding: `[${VECTOR.join(",")}]` });

    const own = await a.client.from("items").select("id, small_file_path").eq("id", itemId);
    expect(own.data).toEqual([{ id: itemId, small_file_path: smallName(a, itemId) }]);
    const theirs = await b.client.from("items").select("id, small_file_path");
    expect(theirs.error).toBeNull();
    expect(theirs.data?.length).toBeGreaterThan(0);
    expect(JSON.stringify(theirs.data)).not.toContain(a.id);
    expect(JSON.stringify(theirs.data)).not.toContain(itemId);

    const search = (user: SessionUser) =>
      user.client.rpc("search_sealed_items", {
        p_title: [],
        p_about: [],
        p_text: [],
        p_note: [],
        p_link: [],
        p_embedding: VECTOR,
        p_embedding_model: "fake/embed",
        p_min_similarity: 0.3,
        p_strong_similarity: null,
        p_limit: 51,
      });
    const mine = await search(a);
    expect(mine.error).toBeNull();
    expect((mine.data as { id: string; small_file_path: string | null }[]).find((row) => row.id === itemId)?.small_file_path).toBe(smallName(a, itemId));
    const found = await search(b);
    expect(found.error).toBeNull();
    // B's own seed link has the same vector: B finds its own rows, none of A's.
    expect((found.data as unknown[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(found.data)).not.toContain(a.id);
    expect(JSON.stringify(found.data)).not.toContain(itemId);
  });

  it("lists nothing of A's folder to B, while A sees its own small copy", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    const listed = await b.client.storage.from("items").list(a.id);
    expect(listed.data ?? []).toEqual([]);
    const own = await a.client.storage.from("items").list(a.id);
    expect((own.data ?? []).map((entry) => entry.name)).toContain(`${itemId}.small.webp`);
  });
});

describe("replacing another account's small copy (threat 250)", () => {
  it("refuses B's store at A's small name and B's removal of A's copy; A's own store works", async () => {
    const itemId = await picture(a);
    const name = smallName(a, itemId);
    const sealed = await sealSmallImage(b.id, itemId, WEBP_SAMPLE);
    expect((await b.client.storage.from("items").upload(name, sealed, { contentType: SEALED_LABEL })).error).not.toBeNull();
    expect(await stored(name)).toBe(false);

    expect((await a.client.storage.from("items").upload(name, await sealSmallImage(a.id, itemId, WEBP_SAMPLE), { contentType: SEALED_LABEL })).error).toBeNull();
    const removed = await b.client.storage.from("items").remove([name]);
    expect(removed.data ?? []).toEqual([]);
    expect(await stored(name)).toBe(true);
  });

  it("refuses a session's store of any other small name: another type, case or shape", async () => {
    const itemId = await picture(a);
    for (const name of [`${a.id}/${itemId}.small.png`, `${a.id}/${itemId.toUpperCase()}.small.webp`, `${a.id}/${itemId}.small.small.webp`, `${a.id}/${itemId}.SMALL.webp`, `${a.id}/sub/${itemId}.small.webp`]) {
      expect((await a.client.storage.from("items").upload(name, await sealSmallImage(a.id, itemId, WEBP_SAMPLE), { contentType: SEALED_LABEL })).error, name).not.toBeNull();
      expect(await stored(name)).toBe(false);
    }
  });

  it("stores nothing in either folder when B sends a small copy for A's item: 404", async () => {
    const itemId = await picture(a);
    const response = await sendSmall(b, itemId, WEBP_SAMPLE);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found", message: "There is nothing at this address." });
    for (const name of [smallName(a, itemId), smallName(a, itemId, "jpg"), smallName(b, itemId), smallName(b, itemId, "jpg")]) expect(await stored(name)).toBe(false);
    expect((await recorded(itemId))?.small_file_path).toBeNull();
  });

  it("answers B's attach_small_image on A's item not_found and changes nothing, while A's attach works", async () => {
    const itemId = await picture(a);
    await plant(smallName(a, itemId), await sealSmallImage(a.id, itemId, WEBP_SAMPLE));
    expect(await b.client.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).toMatchObject({ data: "not_found", error: null });
    expect((await recorded(itemId))?.small_file_path).toBeNull();
    // B's own folder holds nothing of that name either.
    expect(await b.client.rpc("attach_small_image", { p_item_id: randomUUID(), p_extension: "webp" })).toMatchObject({ data: "not_found" });
    expect(await a.client.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).toMatchObject({ data: "attached", error: null });
    expect((await recorded(itemId))?.small_file_path).toBe(smallName(a, itemId));
  });

  it("lets no role write small_file_path through the API, the owner's own session included", async () => {
    const itemId = await picture(a);
    const update = await a.client.from("items").update({ small_file_path: smallName(a, itemId) }).eq("id", itemId).select("id");
    expect(update.error?.code).toBe("42501");
    const insert = await a.client.from("items").insert({ id: randomUUID(), user_id: a.id, kind: "image", file_path: `${a.id}/${randomUUID()}.png`, small_file_path: smallName(a, itemId) });
    expect(insert.error).not.toBeNull();
    expect(await anon.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).toMatchObject({ data: null });
    expect((await recorded(itemId))?.small_file_path).toBeNull();
  });

  it("holds the column to the item's own two names, even for the database's owner", async () => {
    const itemId = await picture(a);
    const other = await picture(a);
    for (const name of [smallName(a, other), smallName(b, itemId), `${a.id}/${itemId}.small.png`, `${a.id}/${itemId}.png`]) {
      await expect(sql`update public.items set small_file_path = ${name} where id = ${itemId}`).rejects.toMatchObject({ code: "23514" });
    }
    const noteId = await note(a);
    await expect(sql`update public.items set small_file_path = ${smallName(a, noteId)} where id = ${noteId}`).rejects.toMatchObject({ code: "23514" });
    await sql`update public.items set small_file_path = ${smallName(a, itemId, "jpg")} where id = ${itemId}`;
    expect((await recorded(itemId))?.small_file_path).toBe(smallName(a, itemId, "jpg"));
  });
});

describe("a small copy copied over A's (threat 251)", () => {
  it.each([
    ["B's own sealed small copy", async (itemId: string) => sealSmallImage(b.id, itemId, WEBP_SAMPLE)],
    ["the small copy of another of A's items", async () => sealSmallImage(a.id, randomUUID(), WEBP_SAMPLE)],
    ["A's own original's sealed bytes", async (itemId: string) => sealImage(a.id, itemId, WEBP_SAMPLE)],
    ["the picture unsealed", async () => Buffer.from(WEBP_SAMPLE)],
  ])("makes A's request answer 404 unreadable and send no byte, when it is %s", async (_what, make) => {
    const itemId = await picture(a);
    const bytes = await make(itemId);
    await plant(smallName(a, itemId), bytes);
    expect(await a.client.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).toMatchObject({ data: "attached" });

    const response = await askSmall(a, itemId);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse(body.toString())).toMatchObject({ error: "unreadable" });
    expect(body.includes(Buffer.from(WEBP_SAMPLE.subarray(12, 40)))).toBe(false);
  });
});

describe("the count of a small copy sent (decision 166)", () => {
  /** An image item of `user`'s that records a small copy storage holds `bytes` of: planted as the owner, the copy's record with no bytes behind it. */
  async function counted(user: TestUser, bytes: number): Promise<string> {
    const itemId = await picture(user);
    await plantRow(smallName(user, itemId), bytes);
    await sql`update public.items set small_file_path = ${smallName(user, itemId)} where id = ${itemId}`;
    return itemId;
  }
  const take = async (user: { client: TestUser["client"] }, itemId: string) => {
    const { data, error } = await user.client.rpc("take_small_image_file", { p_item_id: itemId, p_if_none_match: null });
    return { outcome: (Array.isArray(data) ? data[0] : data)?.outcome as string | undefined, error };
  };

  // QA's test (PR #161, finding 2): A has a row of its own first, so an
  // update that lost its user_id filter would add B's bytes to A's too.
  it("adds B's bytes to B's row only, while A has a row of its own", async () => {
    expect(await take(a, await counted(a, 1000))).toEqual({ outcome: "allowed", error: null });
    const aBefore = (await a.client.rpc("data_budget_for_me")).data[0].used_bytes;
    expect(await take(b, await counted(b, 40_000))).toEqual({ outcome: "allowed", error: null });
    expect(await sentBytes(a)).toBe("1000");
    expect(await sentBytes(b)).toBe("40000");
    expect((await a.client.rpc("data_budget_for_me")).data[0].used_bytes).toBe(aBefore);
  });

  it("refuses a visitor and the service role, which have no account of their own", async () => {
    const itemId = await counted(a, 1000);
    const args = { p_item_id: itemId, p_if_none_match: null };
    expect((await anon.rpc("take_small_image_file", args)).error).not.toBeNull();
    expect((await admin.rpc("take_small_image_file", args)).error).not.toBeNull();
    expect(await sentBytes(a)).toBeNull();
    expect(await take(a, itemId)).toEqual({ outcome: "allowed", error: null });
    expect(await sentBytes(a)).toBe("1000");
  });
});

describe("attach_small_image's rules", () => {
  async function attach(itemId: string, extension = "webp") {
    const { data, error } = await a.client.rpc("attach_small_image", { p_item_id: itemId, p_extension: extension });
    expect(error).toBeNull();
    return data as string;
  }

  it.each([
    ["no file", null, "missing"],
    ["a label other than the sealed one", { size: 1000, label: "image/webp" }, "invalid"],
    ["29 bytes", { size: 29 }, "invalid"],
    ["61,470 bytes", { size: 61_470 }, "invalid"],
  ] as const)("refuses %s with its own code, and records nothing", async (_what, file, code) => {
    const itemId = await picture(a);
    if (file) await plantRow(smallName(a, itemId), file.size, "label" in file ? file.label : SEALED_LABEL);
    expect(await attach(itemId)).toBe(code);
    expect((await recorded(itemId))?.small_file_path).toBeNull();
  });

  it.each([30, 61_469])("takes a file of %i bytes", async (size) => {
    const itemId = await picture(a);
    await plantRow(smallName(a, itemId), size);
    expect(await attach(itemId)).toBe("attached");
  });

  it("refuses a file stored more than 23 hours ago, the sweep's margin, and takes one just under", async () => {
    const itemId = await picture(a);
    await plantRow(smallName(a, itemId), 1000);
    await sql`update storage.objects set created_at = now() - interval '23 hours 1 minute' where bucket_id = 'items' and name = ${smallName(a, itemId)}`;
    expect(await attach(itemId)).toBe("expired");
    await sql`update storage.objects set created_at = now() - interval '22 hours 59 minutes' where bucket_id = 'items' and name = ${smallName(a, itemId)}`;
    expect(await attach(itemId)).toBe("attached");
  });

  it("refuses an item that is not an image, an extension it does not make, and a second attach", async () => {
    const noteId = await note(a);
    await plantRow(smallName(a, noteId), 1000);
    expect(await attach(noteId)).toBe("not_image");

    const itemId = await picture(a);
    await plantRow(smallName(a, itemId, "jpg"), 1000);
    await plantRow(smallName(a, itemId), 1000);
    for (const extension of ["png", "JPG", "small.webp", ""]) expect(await attach(itemId, extension)).toBe("invalid");
    expect(await attach(itemId, "jpg")).toBe("attached");
    expect(await attach(itemId, "webp")).toBe("exists");
    expect((await recorded(itemId))?.small_file_path).toBe(smallName(a, itemId, "jpg"));
  });
});

describe("a small copy's life", () => {
  it("holds up delete_item while either small name is stored, attached or not, and the app's delete removes all three", async () => {
    for (const extension of ["webp", "jpg"]) {
      const itemId = await picture(a);
      await admin.storage.from("items").remove([`${a.id}/${itemId}.png`]);
      await plant(smallName(a, itemId, extension), await sealSmallImage(a.id, itemId, WEBP_SAMPLE));
      expect((await a.client.rpc("delete_item", { p_item_id: itemId })).data).toBe("file_present");
      await admin.storage.from("items").remove([smallName(a, itemId, extension)]);
      expect((await a.client.rpc("delete_item", { p_item_id: itemId })).data).toBe("deleted");
    }

    // The item page's delete removes the original and both small names in one call first.
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE)).status).toBe(201);
    const request = new Request(`http://localhost:3000/api/items/${itemId}`, {
      method: "DELETE",
      headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id },
      body: "{}",
    });
    const deleted = await withJar(a.jar, () => deleteRoute(request, { params: Promise.resolve({ id: itemId }) }));
    expect(deleted.status).toBe(200);
    for (const name of [`${a.id}/${itemId}.png`, smallName(a, itemId)]) expect(await stored(name)).toBe(false);
    expect(await recorded(itemId)).toBeUndefined();
  });

  it("lists an unattached small copy over 24 hours old for the sweep, and never an attached one", async () => {
    const loose = await picture(a);
    const kept = await picture(a);
    await plant(smallName(a, loose), await sealSmallImage(a.id, loose, WEBP_SAMPLE));
    expect((await sendSmall(a, kept, WEBP_SAMPLE)).status).toBe(201);
    await sql`update storage.objects set created_at = now() - interval '25 hours' where bucket_id = 'items' and name in (${smallName(a, loose)}, ${smallName(a, kept)})`;
    const { data, error } = await admin.rpc("list_orphan_files", { p_user_id: a.id, p_after: null, p_limit: 100 });
    expect(error).toBeNull();
    expect(data).toContain(smallName(a, loose));
    expect(data).not.toContain(smallName(a, kept));
    // The originals the items name are not listed either.
    expect(data).not.toContain(`${a.id}/${kept}.png`);
  });

  // The sweep's list of accounts reads every account on the stack, so its side of this is in
  // tests/db/orphan-files.test.ts, which runs alone.
  it("lists a deleted account's small copy for the sweep, and not while its item records it", async () => {
    const email = `small-gone-${randomUUID()}@example.com`;
    const id = await createAccount(email);
    accounts.push(id);
    const client = await signInWithCode(email);
    const itemId = randomUUID();
    const path = `${id}/${itemId}.png`;
    expect((await admin.storage.from("items").upload(path, await sealImage(id, itemId, PNG), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await admin.from("items").insert({ id: itemId, user_id: id, kind: "image", status: "ready", file_path: path, skip_ai: true })).error).toBeNull();
    expect((await client.storage.from("items").upload(`${id}/${itemId}.small.webp`, await sealSmallImage(id, itemId, WEBP_SAMPLE), { contentType: SEALED_LABEL })).error).toBeNull();
    expect((await client.rpc("attach_small_image", { p_item_id: itemId, p_extension: "webp" })).data).toBe("attached");
    // In use while the item is there.
    await sql`update storage.objects set created_at = '2001-01-01' where bucket_id = 'items' and name like ${`${id}/%`}`;
    expect((await admin.rpc("list_orphan_files", { p_user_id: id, p_after: null, p_limit: 100 })).data).toEqual([]);

    await deleteAccount(id, { keepFiles: true });
    expect((await admin.rpc("list_orphan_files", { p_user_id: id, p_after: null, p_limit: 100 })).data).toEqual([path, `${id}/${itemId}.small.webp`]);
  });

  it("counts small copies in the account's 25 MB, and refuses one past it (TS001)", async () => {
    const itemId = await picture(a);
    const [row] = await sql`select files_bytes_max from private.account_limits()`;
    const max = Number(row.files_bytes_max);
    const used = async () => Number((await sql`select private.folder_bytes(${a.id}::uuid, null) as n`)[0].n);
    const sealed = await sealSmallImage(a.id, itemId, WEBP_SAMPLE);
    // The folder one byte short of room for the copy, with a row that has no bytes behind it.
    const room = max - (await used());
    const ballast = `${a.id}/${randomUUID()}.png`;
    await plantRow(ballast, room - sealed.length + 1);

    const refused = await a.client.storage.from("items").upload(smallName(a, itemId), sealed, { contentType: SEALED_LABEL });
    expect(refused.error).not.toBeNull();
    expect(await stored(smallName(a, itemId))).toBe(false);
    const full = await sendSmall(a, itemId, WEBP_SAMPLE);
    expect(full.status).toBe(429);
    expect((await full.json()).error).toBe("storage_full");
    expect(await stored(smallName(a, itemId))).toBe(false);

    // Exactly room for it: stored, and the folder is full.
    await sql`update storage.objects set metadata = ${sql.json({ size: room - sealed.length, mimetype: SEALED_LABEL })} where bucket_id = 'items' and name = ${ballast}`;
    expect((await a.client.storage.from("items").upload(smallName(a, itemId), sealed, { contentType: SEALED_LABEL })).error).toBeNull();
    expect(await used()).toBe(max);
  });
});

describe("the endpoint's refusals, with a real session", () => {
  it("refuses a request from another site, and a page drawn for another account, storing nothing", async () => {
    const itemId = await picture(a);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE, "image/webp", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE, "image/webp", { "x-tuckaway-account": b.id })).status).toBe(409);
    expect(await stored(smallName(a, itemId))).toBe(false);
    expect((await sendSmall(null, itemId, WEBP_SAMPLE)).status).toBe(401);
    expect((await sendSmall(a, itemId, WEBP_SAMPLE, "image/webp", { "x-tuckaway-account": a.id })).status).toBe(201);
  });
});
