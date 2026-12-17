import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { DEFAULT_WEEKLY_IMAGE_CAP } from "@/lib/export/limits";

import { signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, PNG, sealedContent, sealedFor, sealedItem, withImageReadKey, type TestUser } from "./helpers";
import { SEALED_LABEL, SEALED_OVERHEAD, sealImage } from "./sealed-files";

// Full export (USE-46): the three endpoints, read the way the app reads them,
// through the real proxy and the real route handlers, with real session
// cookies against the local database and storage, and the counting function
// `record_export_images`. User A exports; user B is the other account whose
// items, files and counts must never show up in A's export.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
delete process.env.EXPORT_WEEKLY_IMAGE_CAP;
// Only to issue a real capture token for the Bearer test; removed before any export call.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { GET: planRoute } = await import("@/app/api/export/route");
const { GET: itemsRoute } = await import("@/app/api/export/items/route");
const { POST: linksRoute } = await import("@/app/api/export/links/route");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { createToken } = await import("@/lib/tokens/manage");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ACCOUNT = "x-tuckaway-account";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const LONG_TEXT = 200_000;
const REPLY_LIMIT = 4_500_000;

type Seeded = SessionUser & {
  marker: string;
  noteId: string;
  skipId: string;
  failedId: string;
  deletedId: string;
  missingImageId: string;
  orphanPath: string;
  live: string[];
};

let a: Seeded;
let b: Seeded;
let c: SessionUser | undefined;
let liveToken: string;

async function must<T>(work: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<NonNullable<T>> {
  const { data, error } = await work;
  if (error || data === null || data === undefined) throw new Error(`${what}: ${error?.message ?? "no data"}`);
  return data;
}

/**
 * One of everything: a described link and image (from the helper), a note, a
 * "don't analyze" link whose description was written anyway, a failed item,
 * a deleted item, an image whose file is gone and a file that belongs to no
 * item. Every text holds the account's marker.
 */
async function seed(name: string): Promise<Seeded> {
  const user: TestUser = await createUserWithData(name);
  const marker = `${name.toUpperCase()}-MARKER-${randomUUID()}`;
  const id = user.id;
  const note = await must(admin.from("items").insert(await sealedItem({ user_id: id, kind: "note", user_note: `${marker} note` })).select("id").single(), "note");
  const skip = await must(admin.from("items").insert(await sealedItem({ user_id: id, kind: "link", source_url: `https://example.com/${marker}/skip`, skip_ai: true })).select("id").single(), "skip");
  await must(admin.from("item_content").insert(await sealedContent({ item_id: skip.id, user_id: id, title: `${marker} hidden title`, extracted_text: `${marker} hidden text` })).select("item_id").single(), "skip content");
  const failed = await must(admin.from("items").insert(await sealedItem({ user_id: id, kind: "link", source_url: `https://example.com/${marker}/failed`, status: "failed" })).select("id").single(), "failed");
  const deleted = await must(admin.from("items").insert(await sealedItem({ user_id: id, kind: "link", source_url: `https://example.com/${marker}/deleted` })).select("id").single(), "deleted");
  const missingImageId = randomUUID();
  await must(admin.from("items").insert({ id: missingImageId, user_id: id, kind: "image", file_path: `${id}/${missingImageId}.png` }).select("id").single(), "missing image");
  // The picture as the app stores it since USE-140: sealed with the account's key for its item.
  await must(admin.storage.from("items").update(user.filePath, await sealImage(id, user.imageItemId, PNG), { contentType: SEALED_LABEL }), "sealed picture");
  const orphanPath = `${id}/${randomUUID()}.png`;
  await must(admin.storage.from("items").upload(orphanPath, PNG, { contentType: SEALED_LABEL }), "orphan");
  await must(admin.from("item_content").update(await sealedContent({ title: `${marker} title`, extracted_text: `${marker} text` }, { userId: id, itemId: user.itemId })).eq("item_id", user.itemId).select("item_id"), "marker content");
  // Where the described link led when it was read (USE-57).
  await must(admin.from("items").update({ final_url_sealed: await sealedFor(id, "items.final_url", user.itemId, `https://landed.example/${marker}/final`) }).eq("id", user.itemId).select("id"), "final address");
  // Nothing is left for another run's worker to claim.
  await must(admin.from("jobs").delete().eq("user_id", id).select("id"), "jobs");
  const session = await signIn(user);
  // Deleted the way the owner deletes: a tombstone is left behind.
  expect(await session.client.rpc("delete_item", { p_item_id: deleted.id })).toMatchObject({ data: "deleted", error: null });
  return {
    ...session,
    marker,
    noteId: note.id,
    skipId: skip.id,
    failedId: failed.id,
    deletedId: deleted.id,
    missingImageId,
    orphanPath,
    live: [user.itemId, user.imageItemId, note.id, skip.id, failed.id, missingImageId],
  };
}

type Route = "plan" | "items" | "links";
type AskOptions = { query?: string; body?: string; headers?: Record<string, string>; skipProxy?: boolean; account?: string | null; noOrigin?: boolean };

/** One request as the export page sends it: through the proxy, then the route handler. */
async function ask(route: Route, user: SessionUser | null, options: AskOptions = {}): Promise<Response> {
  const post = route === "links";
  const account = options.account === undefined ? user?.id : options.account;
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", ...(account ? { [ACCOUNT]: account } : {}), ...(post ? { origin: SITE, "content-type": "application/json" } : {}), ...options.headers });
  if (user) headers.set("cookie", [...user.jar].map(([name, value]) => `${name}=${value}`).join("; "));
  if (options.noOrigin) headers.delete("origin");
  const path = route === "plan" ? "/api/export" : `/api/export/${route}`;
  const request = new NextRequest(`${SITE}${path}${options.query ?? ""}`, { method: post ? "POST" : "GET", headers, body: post ? (options.body ?? "{}") : undefined });
  if (!options.skipProxy) {
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
  }
  const handler = route === "plan" ? planRoute : route === "items" ? itemsRoute : linksRoute;
  return withJar(user?.jar, () => handler(request), Object.fromEntries(headers));
}

async function json(response: Response) {
  return JSON.parse(await response.text());
}

type Plan = { asOf: string; items: number; images: number; bytes: number; missingIds: string[]; parts: { images: { id: string; bytes: number }[] }[]; owner: string };

/** Every items page of an export, and every reply's text and size. */
async function allPages(user: SessionUser, asOf: string) {
  const items: { id: string; description: unknown; analyze: boolean }[] = [];
  const replies: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const query = `?asOf=${encodeURIComponent(asOf)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await ask("items", user, { query });
    expect(response.status).toBe(200);
    const text = await response.text();
    replies.push(text);
    const body = JSON.parse(text);
    expect(body.owner).toBe(user.id);
    items.push(...body.items);
    cursor = body.nextCursor;
    if (!cursor) break;
  }
  return { items, replies };
}

function links(user: SessionUser, ids: string[]) {
  return ask("links", user, { body: JSON.stringify({ ids }) });
}

const utcToday = async () => (await sql`select (now() at time zone 'utc')::date::text as day`)[0].day as string;

async function exportCount(user: SessionUser): Promise<number> {
  const rows = await sql`select coalesce(sum(export_images), 0)::int as n from public.usage where user_id = ${user.id}`;
  return rows[0].n;
}

function expectNothingOf(victim: Seeded, text: string) {
  expect(text).not.toContain(victim.id);
  expect(text).not.toContain(victim.marker);
  for (const id of [...victim.live, victim.deletedId, victim.tokenId]) expect(text).not.toContain(id);
}

beforeAll(async () => {
  [a, b] = await Promise.all([seed("a"), seed("b")]);
  const issued = await withJar(a.jar, () => createToken(a.id, "exporter"));
  if (!issued.ok) throw new Error("issue token");
  liveToken = issued.token;
  // The export never needs the service key; nothing on its path may ask for it.
  delete process.env.SUPABASE_SECRET_KEY;
});

afterAll(async () => {
  for (const user of [a, b]) {
    if (!user) continue;
    await admin.storage.from("items").remove([user.orphanPath]);
  }
  await Promise.all([deleteUser(a), deleteUser(b), deleteUser(c)]);
  await sql.end();
});

describe("the plan", () => {
  it("holds the owner's items and image files, and nothing of another account or a deleted item", async () => {
    const response = await ask("plan", a);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    const plan: Plan = JSON.parse(text);
    // Positive: A's own live items and A's one image whose file is there.
    expect(plan.owner).toBe(a.id);
    expect(plan.items).toBe(a.live.length);
    expect(plan.images).toBe(1);
    // Sizes as storage holds them: sealed, 29 bytes longer than the picture (USE-140).
    expect(plan.parts).toEqual([{ number: 1, bytes: PNG.length + SEALED_OVERHEAD, images: [{ id: a.imageItemId, bytes: PNG.length + SEALED_OVERHEAD }] }]);
    // The image whose file is gone (threat 114's state) is named as missing.
    expect(plan.missingIds).toEqual([a.missingImageId]);
    // The file that belongs to no item is not counted.
    expect(plan.bytes).toBe(PNG.length + SEALED_OVERHEAD);
    expect(text).not.toContain(a.deletedId);
    expectNothingOf(b, text);
  });

  it("tells the owner how many images the week still allows", async () => {
    const plan = await json(await ask("plan", a));
    expect(plan.imageAllowance).toMatchObject({ cap: DEFAULT_WEEKLY_IMAGE_CAP, today: await utcToday() });
    expect(plan.imageAllowance.left).toBe(DEFAULT_WEEKLY_IMAGE_CAP - (await exportCount(a)));
  });
});

describe("the items pages", () => {
  it("hold every one of the owner's live items once, and none of another account's", async () => {
    const plan: Plan = await json(await ask("plan", a));
    const { items, replies } = await allPages(a, plan.asOf);
    expect(items.map((item) => item.id).sort()).toEqual([...a.live].sort());
    for (const text of replies) {
      expect(text).not.toContain(a.deletedId);
      expectNothingOf(b, text);
      // Never the owner's id as data, the file path, the token or worker state.
      expect(text.replaceAll(`"owner":"${a.id}"`, "")).not.toContain(a.id);
      expect(text).not.toMatch(/file_path|capture_token|token_hash|import_id|search_text|last_error|"jobs"/);
    }
    // The described link carries its description, with the marker: the check above is not passing on an empty export.
    expect(JSON.stringify(items.find((item) => item.id === a.itemId))).toContain(`${a.marker} title`);
  });

  it("carry the address a link led to, for the owner's own links only (USE-57)", async () => {
    const finalOf = async (user: Seeded) => {
      const { items } = await allPages(user, (await json(await ask("plan", user))).asOf);
      return { items, final: new Map(items.map((item) => [item.id, (item as unknown as { finalUrl: string | null }).finalUrl])) };
    };
    const mine = await finalOf(a);
    expect(mine.final.get(a.itemId)).toBe(`https://landed.example/${a.marker}/final`);
    expect(mine.final.get(a.noteId)).toBeNull();
    expect(mine.final.get(a.imageItemId)).toBeNull();
    // B's export holds B's, so A's export not holding it is not an empty answer.
    expect((await finalOf(b)).final.get(b.itemId)).toBe(`https://landed.example/${b.marker}/final`);
    expect(JSON.stringify(mine.items)).not.toContain(b.marker);
  });

  it("give an item marked \"don't analyze\" no description, though one was stored (threat 64)", async () => {
    const plan: Plan = await json(await ask("plan", a));
    const { items, replies } = await allPages(a, plan.asOf);
    const skipped = items.find((item) => item.id === a.skipId)!;
    expect(skipped).toMatchObject({ analyze: false, description: null });
    expect(replies.join("")).not.toContain(`${a.marker} hidden`);
  });

  it("leave out what was saved after the plan", async () => {
    const plan: Plan = await json(await ask("plan", a));
    const later = await must(admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "note", user_note: "later" })).select("id").single(), "later");
    await admin.from("jobs").delete().eq("user_id", a.id);
    try {
      const { items } = await allPages(a, plan.asOf);
      expect(items.map((item) => item.id)).not.toContain(later.id);
    } finally {
      await admin.from("items").delete().eq("id", later.id);
    }
  });

  it("split long items across pages under the host's reply limit, losing and repeating none", async () => {
    const user = await createUserWithData("c");
    c = await signIn(user);
    const rows = await Promise.all(Array.from({ length: 30 }, () => sealedItem({ user_id: user.id, kind: "note", user_note: "long", skip_ai: false })));
    await must(admin.from("items").insert(rows).select("id"), "long items");
    for (const row of rows) {
      await must(admin.from("item_content").insert(await sealedContent({ item_id: row.id, user_id: user.id, extracted_text: "x".repeat(LONG_TEXT) })).select("item_id"), "long text");
    }
    await admin.from("jobs").delete().eq("user_id", user.id);
    const plan: Plan = await json(await ask("plan", c));
    const { items, replies } = await allPages(c, plan.asOf);
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(rows.map((row) => row.id)));
    expect(ids).toHaveLength(rows.length + 2);
    expect(replies.length).toBeGreaterThan(1);
    for (const text of replies) expect(new TextEncoder().encode(text).byteLength).toBeLessThan(REPLY_LIMIT);
  });
});

describe("the links", () => {
  it("are made for the owner's own images, and the link gives the stored bytes", async () => {
    const before = await exportCount(a);
    const response = await links(a, [a.imageItemId]);
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.owner).toBe(a.id);
    expect(body.links).toHaveLength(1);
    expect(body.links[0].id).toBe(a.imageItemId);
    // The item's image route (USE-130), which the page fetches with its session; no storage link.
    expect(body.links[0].link).toBe(`/api/items/${a.imageItemId}/image`);
    const fetchAs = (user: SessionUser | null) => {
      const headers = { host: HOST, "sec-fetch-site": "same-origin", "sec-fetch-dest": "empty" };
      return withImageReadKey(() => withJar(user?.jar, () => imageRoute(new NextRequest(`${SITE}${body.links[0].link}`, { headers }), { params: Promise.resolve({ id: a.imageItemId }) }), headers));
    };
    const file = await fetchAs(a);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG);
    // The address is nothing without the owner's session.
    expect((await fetchAs(null)).status).toBe(401);
    expect((await fetchAs(b)).status).toBe(404);
    expect(await exportCount(a)).toBe(before + 1);
  });

  it("answer another account's ids exactly as unknown ones, and count nothing on either account", async () => {
    const beforeA = await exportCount(a);
    const beforeB = await exportCount(b);
    const unknown = await (await links(a, [UNKNOWN])).text();
    const theirs = await (await links(a, [b.imageItemId])).text();
    expect(theirs).toBe(unknown);
    expect(JSON.parse(theirs)).toEqual({ links: [], owner: a.id });
    for (const ids of [[b.itemId], [b.imageItemId, b.missingImageId], [a.noteId], [a.deletedId]]) {
      expect(await (await links(a, ids)).text()).toBe(unknown);
    }
    expect(await exportCount(a)).toBe(beforeA);
    expect(await exportCount(b)).toBe(beforeB);
  });

  it("give only the caller's own when ids are mixed, and count only those", async () => {
    const before = await exportCount(a);
    const body = await json(await links(a, [b.imageItemId, a.imageItemId, UNKNOWN, a.noteId]));
    expect(body.links.map((link: { id: string }) => link.id)).toEqual([a.imageItemId]);
    expectNothingOf(b, JSON.stringify(body));
    expect(await exportCount(a)).toBe(before + 1);
  });

  it("refuse a repeated id, more than 20 and any field that could name a user", async () => {
    const ids = Array.from({ length: 21 }, () => randomUUID());
    for (const body of [JSON.stringify({ ids: [a.imageItemId, a.imageItemId] }), JSON.stringify({ ids }), JSON.stringify({ ids: [a.imageItemId], user_id: b.id }), JSON.stringify({ ids: [a.imageItemId], p_user_id: b.id }), JSON.stringify({ ids: [a.imageItemId], owner: b.id })]) {
      expect((await ask("links", a, { body })).status).toBe(400);
    }
  });

  it("hold batches sent at the same moment to the cap, all together", async () => {
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
    process.env.EXPORT_WEEKLY_IMAGE_CAP = "5";
    try {
      const replies = await Promise.all(Array.from({ length: 10 }, () => links(a, [a.imageItemId])));
      const statuses = replies.map((reply) => reply.status).sort();
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429, 429, 429, 429]);
      expect(await exportCount(a)).toBe(5);
    } finally {
      delete process.env.EXPORT_WEEKLY_IMAGE_CAP;
      await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
    }
  });

  it("refuse a POST with no Origin, even when it says Sec-Fetch-Site: same-origin, and count nothing", async () => {
    const before = await exportCount(a);
    const response = await ask("links", a, { body: JSON.stringify({ ids: [a.imageItemId] }), noOrigin: true, skipProxy: true });
    expect(response.status).toBe(403);
    expect(await exportCount(a)).toBe(before);
  });

  it("refuse the batch that would pass the weekly cap, signing nothing, while items pages still work", async () => {
    const day = await utcToday();
    await sql`insert into public.usage (user_id, day, export_images) values (${a.id}, ${day}::date, ${DEFAULT_WEEKLY_IMAGE_CAP - 1}) on conflict (user_id, day) do update set export_images = ${DEFAULT_WEEKLY_IMAGE_CAP - 1}`;
    try {
      const refused = await links(a, [a.imageItemId, a.missingImageId]);
      expect(refused.status).toBe(429);
      const body = await json(refused);
      expect(body).toMatchObject({ error: "export_limit", allowance: { cap: DEFAULT_WEEKLY_IMAGE_CAP, today: day } });
      expect(JSON.stringify(body)).not.toContain("sign");
      expectNothingOf(b, JSON.stringify(body));
      const plan = await json(await ask("plan", a));
      expect(plan.imageAllowance.left).toBe(1);
      expect((await allPages(a, plan.asOf)).items.length).toBe(a.live.length);
      // One still fits.
      expect((await links(a, [a.imageItemId])).status).toBe(200);
    } finally {
      await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
    }
  });
});

describe("every export endpoint", () => {
  const ROUTES: Route[] = ["plan", "items", "links"];
  const query = (route: Route) => (route === "items" ? `?asOf=${encodeURIComponent(new Date().toISOString().replace("Z", "000Z"))}` : "");
  const body = (route: Route) => (route === "links" ? JSON.stringify({ ids: [a.imageItemId] }) : undefined);

  it.each(ROUTES)("%s: answers a signed-out caller 401, with and without the proxy", async (route) => {
    for (const skipProxy of [false, true]) {
      const response = await ask(route, null, { query: query(route), body: body(route), skipProxy });
      expect(response.status).toBe(401);
    }
  });

  it.each(ROUTES)("%s: answers a capture token 401, a live one included, even beside a session", async (route) => {
    for (const token of [liveToken, `tka_${"x".repeat(43)}`]) {
      expect((await ask(route, a, { query: query(route), body: body(route), headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
      expect((await ask(route, null, { query: query(route), body: body(route), headers: { authorization: `Bearer ${token}` }, skipProxy: true })).status).toBe(401);
    }
  });

  it.each(ROUTES)("%s: refuses another site with 403", async (route) => {
    const response = await ask(route, a, { query: query(route), body: body(route), headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" } });
    expect(response.status).toBe(403);
  });

  it.each(ROUTES)("%s: answers 409 and reads nothing when the page names another account, or none", async (route) => {
    const before = await exportCount(a);
    for (const account of [b.id, null]) {
      const response = await ask(route, a, { query: query(route), body: body(route), account });
      expect(response.status).toBe(409);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
      expectNothingOf(b, text);
    }
    expect(await exportCount(a)).toBe(before);
  });

  it.each(ROUTES)("%s: refuses a query parameter that could name a user", async (route) => {
    for (const name of ["user_id", "owner", "p_user_id"]) {
      const base = query(route);
      const response = await ask(route, a, { query: `${base}${base ? "&" : "?"}${name}=${b.id}`, body: body(route) });
      expect(response.status).toBe(400);
    }
  });
});

describe("record_export_images", () => {
  const CAP = 4000;

  it("adds to the caller's own row for today's UTC date, and to nobody else's", async () => {
    const day = await utcToday();
    const mine = await exportCount(a);
    const theirs = await exportCount(b);
    expect(await a.client.rpc("record_export_images", { p_count: 5, p_cap: CAP })).toMatchObject({ data: true, error: null });
    expect(await exportCount(a)).toBe(mine + 5);
    expect(await exportCount(b)).toBe(theirs);
    const [row] = await sql`select export_images from public.usage where user_id = ${a.id} and day = ${day}::date`;
    expect(row.export_images).toBeGreaterThanOrEqual(5);
    // And B's call lands on B's row.
    expect(await b.client.rpc("record_export_images", { p_count: 2, p_cap: CAP })).toMatchObject({ data: true, error: null });
    expect(await exportCount(b)).toBe(theirs + 2);
    expect(await exportCount(a)).toBe(mine + 5);
    await sql`update public.usage set export_images = 0 where user_id in (${a.id}, ${b.id})`;
  });

  it("adds nothing and answers false when the week would pass the cap, counting the last seven UTC days", async () => {
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
    // Six days ago counts; seven days ago does not.
    await sql`insert into public.usage (user_id, day, export_images) values (${a.id}, (now() at time zone 'utc')::date - 6, 6), (${a.id}, (now() at time zone 'utc')::date - 7, 100)
              on conflict (user_id, day) do update set export_images = excluded.export_images`;
    expect(await a.client.rpc("record_export_images", { p_count: 5, p_cap: 10 })).toMatchObject({ data: false, error: null });
    expect(await a.client.rpc("record_export_images", { p_count: 4, p_cap: 10 })).toMatchObject({ data: true, error: null });
    expect(await a.client.rpc("record_export_images", { p_count: 1, p_cap: 10 })).toMatchObject({ data: false, error: null });
    expect(await a.client.rpc("record_export_images", { p_count: 1, p_cap: 0 })).toMatchObject({ data: false, error: null });
    expect(await exportCount(a)).toBe(100 + 6 + 4);
    await sql`delete from public.usage where user_id = ${a.id} and day < (now() at time zone 'utc')::date`;
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
  });

  it("lets calls made at the same moment add no more than the cap, all together", async () => {
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
    const answers = await Promise.all(Array.from({ length: 10 }, () => a.client.rpc("record_export_images", { p_count: 3, p_cap: 10 })));
    expect(answers.every((answer) => answer.error === null)).toBe(true);
    expect(answers.filter((answer) => answer.data === true)).toHaveLength(3);
    expect(await exportCount(a)).toBe(9);
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
  });

  it("counts by the UTC day, whatever time zone the caller asks the database API for", async () => {
    const day = await utcToday();
    const session = (await a.client.auth.getSession()).data.session;
    for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12"]) {
      const response = await fetch(`${local.url}/rest/v1/rpc/record_export_images`, {
        method: "POST",
        headers: { apikey: local.anonKey, authorization: `Bearer ${session?.access_token}`, "content-type": "application/json", prefer: `timezone=${zone}` },
        body: JSON.stringify({ p_count: 1, p_cap: CAP }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toBe(true);
    }
    const rows = await sql`select day::text, export_images from public.usage where user_id = ${a.id} and export_images > 0`;
    expect(rows.map((row) => ({ ...row }))).toEqual([{ day, export_images: 2 }]);
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
  });

  it.each([
    [0, CAP],
    [21, CAP],
    [-1, CAP],
    [null, CAP],
    [1, -1],
    [1, 1_000_001],
    [1, null],
  ])("refuses a count of %s with a cap of %s", async (count, cap) => {
    const before = await exportCount(a);
    const { error } = await a.client.rpc("record_export_images", { p_count: count, p_cap: cap });
    expect(error).not.toBeNull();
    expect(await exportCount(a)).toBe(before);
  });

  it("has no way to name another user, and signed-out callers and the service key cannot run it", async () => {
    const theirs = await exportCount(b);
    for (const args of [{ p_count: 1, p_cap: CAP, p_user_id: b.id }, { p_count: 1, p_cap: CAP, user_id: b.id }]) {
      expect((await a.client.rpc("record_export_images", args)).error?.code).toBe("PGRST202");
    }
    expect((await anon.rpc("record_export_images", { p_count: 1, p_cap: CAP })).error?.code).toBe("42501");
    expect((await admin.rpc("record_export_images", { p_count: 1, p_cap: CAP })).error?.code).toBe("42501");
    expect(await exportCount(b)).toBe(theirs);
  });

  it("is the only way to change the counter: users cannot write usage directly", async () => {
    await a.client.rpc("record_export_images", { p_count: 3, p_cap: CAP });
    const before = await exportCount(a);
    expect(before).toBeGreaterThan(0);
    const lowered = await a.client.from("usage").update({ export_images: 0 }).eq("user_id", a.id).select();
    expect(lowered.data ?? []).toEqual([]);
    const inserted = await a.client.from("usage").insert({ user_id: a.id, day: "2000-01-01", export_images: 0 });
    expect(inserted.error).not.toBeNull();
    expect(await exportCount(a)).toBe(before);
    await sql`update public.usage set export_images = 0 where user_id = ${a.id}`;
  });
});
