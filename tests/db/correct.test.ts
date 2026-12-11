import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, type ClaimedJob } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { OWNER_TAGS, REFUSED_TAGS } from "../tag-cases";
import { PLAIN_TITLES, REFUSED_TITLES } from "../title-cases";
import { cookieHeader, PAGE_HEADERS, signIn, withJar, type Jar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { correctAs, describeAs, foundByWords, openedContent as contentOf, readableColumnsOf, type Change } from "./opened";
import { NO_CORRECTION, NOTES_ONLY, SEALED_SHAPE } from "./queue-helpers";
import { totp } from "./totp";

// Correcting an item's title and tags (USE-50), stored sealed (USE-137): the
// route, which merges the tags and seals the values, as the owner's own
// session calls it and with real session cookies; the database function
// `correct_item` behind it; the table's rules; and the worker's narrower
// privileges.
//
// A is the owner. B is the other account: the attacker in the cross-account
// tests. Every cross-account test also corrects something of A's for real,
// so it cannot pass on an empty database.
//
// One test runs the worker on one of A's jobs and nothing else, claimed here
// exactly as claim_jobs claims it while this connection holds the claim lock:
// the file is listed in tests/db/stack-alone.json.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Correcting must work with no service key in reach (rule 2).
delete process.env.SUPABASE_SECRET_KEY;

const { PATCH: patchRoute, GET: getRoute } = await import("@/app/api/items/[id]/route");
const { listItems } = await import("@/lib/items/list");
const { readItemsPage } = await import("@/lib/export/read");
const { proxy } = await import("@/proxy");
const second = await import("@/lib/auth/second-step");

// The database's owner, for what neither signed-in users nor the service role may read.
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
const ROUNDS = 25;
const c = (...points: number[]) => String.fromCodePoint(...points);

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("correct-alice"), createUserWithData("correct-bob")]);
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

/** A word nobody else has saved, for search. Letters only, so it is one lexeme. */
const word = () =>
  `zq${Array.from({ length: 10 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("")}`;

/** A correction as the app makes it, with the account's own client: `saved`, `not_found` or `invalid`, or the reply's other code. */
async function correct(user: Pick<TestUser, "id" | "client">, itemId: string, change: Change): Promise<string> {
  const answer = await correctAs(user, itemId, change);
  return /^(invalid_|no_change)/.test(answer) ? "invalid" : answer;
}

/** `correct_item` itself, through the database API, as `client`: for what a caller who goes round the app can reach. */
async function direct(client: SupabaseClient, itemId: string, args: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await client.rpc("correct_item", { ...NO_CORRECTION, p_item_id: itemId, p_owner_title_sealed: SEALED_SHAPE, ...args });
  return error ? `error:${error.code}` : String(data);
}

type Note = { status?: "pending" | "ready" | "failed"; skipAi?: boolean; content?: Record<string, unknown> | null; note?: string };

/** A note of `user`'s, saved "don't analyze" (no job is queued), then set as a test needs. */
async function note(user: TestUser, options: Note = {}): Promise<string> {
  const item = await admin.from("items").insert({ user_id: user.id, kind: "note", user_note: options.note ?? `note ${randomUUID()}`, skip_ai: true }).select("id").single();
  if (item.error) throw new Error(`note: ${item.error.message}`);
  const id = item.data.id as string;
  const set = await admin
    .from("items")
    .update({ status: options.status ?? "ready", skip_ai: options.skipAi ?? false })
    .eq("id", id)
    .eq("user_id", user.id);
  if (set.error) throw new Error(`note status: ${set.error.message}`);
  if (options.content !== null && options.content !== undefined) {
    const content = await admin.from("item_content").insert({ item_id: id, user_id: user.id, ...options.content });
    if (content.error) throw new Error(`note content: ${content.error.message}`);
  }
  return id;
}

/** Every row of a user's that a correction could touch, as text, to prove that nothing of theirs changed. */
async function snapshot(user: TestUser): Promise<string> {
  return JSON.stringify({
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    item_content: await sql`select *, search_text::text as search_text from public.item_content where user_id = ${user.id} order by item_id`,
    item_embeddings: await sql`select item_id, user_id, model, dimensions, embedding::text from public.item_embeddings where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
  });
}

/** The tags the item page shows for an item, read with the owner's session. */
async function shown(user: SessionUser, itemId: string): Promise<{ title: string | null; tags: string[]; titleChanged: boolean; tagsChanged: boolean } | null> {
  const response = await ask("GET", user, itemId);
  if (response.status !== 200) return null;
  return (await response.json()).item;
}

type AskOptions = { headers?: Record<string, string>; body?: unknown; jar?: Jar };

/** One request to the item route, the way the item page sends it, for `user`'s session. */
function ask(method: "GET" | "PATCH", user: SessionUser | null, id: string, options: AskOptions = {}): Promise<Response> {
  const request = new Request(`http://localhost:3000/api/items/${encodeURIComponent(id)}`, {
    method,
    headers: { ...PAGE_HEADERS, ...(method === "PATCH" ? { "content-type": "application/json" } : {}), ...(user ? { "x-tuckaway-account": user.id } : {}), ...options.headers },
    body: method === "PATCH" ? JSON.stringify(options.body ?? { title: "From the route" }) : undefined,
  });
  const handler = method === "PATCH" ? patchRoute : getRoute;
  return withJar(options.jar ?? user?.jar, () => handler(request, { params: Promise.resolve({ id }) }));
}

/** The access token of the session a jar's cookies hold. */
function accessTokenOf(jar: Jar): string {
  const names = [...jar.keys()].filter((name) => /-auth-token(\.\d+)?$/.test(name)).sort();
  const encoded = names.map((name) => jar.get(name)).join("");
  return (JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString("utf8")) as { access_token: string }).access_token;
}

/** A client that sends exactly this access token and never renews it. */
function clientWithToken(token: string): SupabaseClient {
  return createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
}

/** Status, body and every header but the date: all a caller could tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].filter(([name]) => name !== "date").sort() };
}

/** Store a description for the item, as the worker does. */
async function describe_(user: TestUser, itemId: string, tags: string[], title = "AI title") {
  expect(await describeAs(user, itemId, { title, summary: "An AI summary", tags, model: "fake/describe" })).toBe(true);
}

// ---------------------------------------------------------------------------
// Cross-account
// ---------------------------------------------------------------------------

describe("another account's items", () => {
  it("cannot be corrected by id, in any state, and the answer is the one for an id that never existed", async () => {
    const targets = {
      ready: b.itemId,
      pending: await note(b, { status: "pending" }),
      failedWithoutContent: await note(b, { status: "failed" }),
      notAnalyzed: await note(b, { skipAi: true, content: { title: "B hidden" } }),
      deleted: await note(b),
    };
    expect(await b.client.rpc("delete_item", { p_item_id: targets.deleted })).toMatchObject({ data: "deleted" });
    const before = await snapshot(b);
    const changes: Change[] = [{ title: "Forged" }, { added: ["forged"] }, { removed: ["private"] }, { title: "Forged", added: ["x"], removed: ["private"] }];
    for (const id of [...Object.values(targets), UNKNOWN]) {
      for (const change of changes) expect(await correct(a, id, change), id).toBe("not_found");
      // Nor round the app, whatever it says the row's stamps are.
      for (const stamp of [null, new Date().toISOString()]) expect(await direct(a.client, id, { p_expected_updated_at: stamp })).toBe("not_found");
    }
    expect(await snapshot(b)).toBe(before);
    // The same call works on A's own item, so the refusals above mean something.
    const own = await note(a);
    expect(await correct(a, own, { title: "Mine" })).toBe("saved");
    expect((await contentOf(own))?.owner_title).toBe("Mine");
  });

  it("refuses extra arguments that would name a user or another field, and changes nothing", async () => {
    const before = await snapshot(b);
    for (const extra of [{ user_id: b.id }, { p_user_id: b.id }, { p_summary: "forged" }]) {
      const { error } = await a.client.rpc("correct_item", { ...NO_CORRECTION, p_item_id: b.itemId, ...extra });
      expect(error).not.toBeNull();
    }
    expect(await snapshot(b)).toBe(before);
  });

  it("cannot be written directly: every column of item_content, own rows and B's, update, insert, upsert and delete", async () => {
    const own = await note(a, { content: { title: "A's own" } });
    const fresh = await note(a);
    const before = [await snapshot(a), await snapshot(b)];
    for (const target of [own, b.itemId]) {
      for (const column of ["owner_title", "owner_tags_added", "owner_tags_removed", "owner_changed_at", "title", "summary", "extracted_text", "tags"]) {
        const value = column.startsWith("owner_tags") || column === "tags" ? ["forged"] : column === "owner_changed_at" ? new Date().toISOString() : "forged";
        const { error } = await a.client.from("item_content").update({ [column]: value }).eq("item_id", target);
        expect(error?.code, `${column} on ${target}`).toBe("42501");
      }
      expect((await a.client.from("item_content").delete().eq("item_id", target)).error?.code).toBe("42501");
    }
    expect((await a.client.from("item_content").insert({ item_id: fresh, user_id: a.id, owner_title: "forged" })).error?.code).toBe("42501");
    expect((await a.client.from("item_content").upsert({ item_id: own, user_id: a.id, owner_title: "forged" })).error?.code).toBe("42501");
    expect((await a.client.from("item_content").upsert({ item_id: b.itemId, user_id: b.id, owner_title: "forged" })).error?.code).toBe("42501");
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
  });

  it("is out of reach of a signed-out visitor and of the service key, which may still write the AI's columns only", async () => {
    const before = await snapshot(b);
    expect(await direct(anon, b.itemId)).toBe("error:42501");
    expect(await direct(admin, b.itemId)).toBe("error:42501");
    for (const column of ["owner_title", "owner_tags_added", "owner_tags_removed", "owner_changed_at", "owner_title_sealed", "owner_tags_added_sealed", "owner_tags_removed_sealed"]) {
      const value = column.endsWith("_sealed") ? SEALED_SHAPE : column.startsWith("owner_tags") ? ["forged"] : column === "owner_changed_at" ? new Date().toISOString() : "forged";
      expect((await admin.from("item_content").update({ [column]: value }).eq("item_id", b.itemId)).error?.code, column).toBe("42501");
      const fresh = await note(b);
      expect((await admin.from("item_content").insert({ item_id: fresh, user_id: b.id, [column]: value })).error?.code, column).toBe("42501");
    }
    // Nothing of the owner's was written for B, by any of the calls above.
    const [{ n }] = await sql`select count(*)::int as n from public.item_content where user_id = ${b.id} and owner_changed_at is not null`;
    expect(n).toBe(0);
    // Nor can it delete a content row: a row goes only with its item.
    expect((await admin.from("item_content").delete().eq("item_id", b.itemId)).error?.code).toBe("42501");
    // The AI's six columns stay writable for the worker's key.
    const own = await note(a, { content: { title: "AI before" } });
    expect((await admin.from("item_content").update({ title: "AI after", summary: "s", item_type: "t", tags: ["x"], extracted_text: "e", model: "m" }).eq("item_id", own)).error).toBeNull();
    expect((await contentOf(own))?.title).toBe("AI after");
    // B's item that existed before is unchanged.
    expect(JSON.parse(await snapshot(b)).item_content.find((row: { item_id: string }) => row.item_id === b.itemId)).toEqual(JSON.parse(before).item_content.find((row: { item_id: string }) => row.item_id === b.itemId));
  });

  it("gives the route's 404 for B's item as for an id that never existed, 409 for B's account header, and changes nothing", async () => {
    const before = [await snapshot(a), await snapshot(b)];
    const theirs = await whole(await ask("PATCH", a, b.itemId));
    const nobody = await whole(await ask("PATCH", a, UNKNOWN));
    expect(theirs).toEqual(nobody);
    expect(theirs.status).toBe(404);
    expect(JSON.parse(theirs.body)).toEqual(NOT_FOUND);
    const header = await ask("PATCH", a, b.itemId, { headers: { "x-tuckaway-account": b.id } });
    expect(header.status).toBe(409);
    expect((await header.json()).error).toBe("account_changed");
    const signedOut = await ask("PATCH", null, a.itemId);
    expect(signedOut.status).toBe(401);
    expect([await snapshot(a), await snapshot(b)]).toEqual(before);
    // The same request on A's own item saves.
    const saved = await ask("PATCH", a, a.itemId, { body: { title: "Through the route", tagsAdded: ["route tag"], tagsRemoved: ["private"] } });
    expect(saved.status).toBe(200);
    const body = await saved.json();
    expect(body).toMatchObject({ result: "saved", owner: a.id, item: { id: a.itemId, title: "Through the route", tags: ["route tag"], titleChanged: true, tagsChanged: true } });
    expect(saved.headers.get("cache-control")).toBe("private, no-store");
    // The reply's item is what a fresh GET gives, but for the picture's link.
    expect(await shown(a, a.itemId)).toEqual(body.item);
  });

  it("keeps B's corrected title and added tag out of A's search, home list, item reads and export", async () => {
    const secretTitle = word();
    const secretTag = word();
    const bItem = await note(b, { content: { title: "B title" } });
    expect(await correct(b, bItem, { title: `B ${secretTitle}`, added: [secretTag] })).toBe("saved");
    // B finds it, so A's empty answers below mean something.
    expect((await foundByWords(b, secretTitle)).map((hit) => hit.id)).toEqual([bItem]);
    expect((await foundByWords(b, secretTag)).map((hit) => hit.id)).toEqual([bItem]);
    expect(await foundByWords(a, secretTitle)).toEqual([]);
    expect(await foundByWords(a, secretTag)).toEqual([]);
    const home = await listItems(a.client, a.id, null, 200);
    expect(JSON.stringify(home)).not.toMatch(new RegExp(`${secretTitle}|${secretTag}`));
    expect((await ask("GET", a, bItem)).status).toBe(404);
    const exported = await readItemsPage(a.client, a.id, new Date().toISOString(), null);
    expect(exported.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(exported)).not.toMatch(new RegExp(`${secretTitle}|${secretTag}`));
  });

  it("refuses a Bearer header beside A's own valid session cookie, and changes nothing", async () => {
    const own = await note(a, { content: { title: "Before" } });
    const before = await snapshot(a);
    const bearer = { authorization: `Bearer tka_${"a".repeat(43)}` };
    const refused = await ask("PATCH", a, own, { headers: bearer, body: { title: "With a token" } });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(await snapshot(a)).toBe(before);
    // The same request without the header saves.
    expect((await ask("PATCH", a, own, { body: { title: "With a token" } })).status).toBe(200);
  });

  it("refuses a removed tag with a NUL or half a surrogate pair before the database: 400, and nothing logged or changed", async () => {
    const marker = word();
    const own = await note(a, { content: { title: "T", tags: ["kept"] } });
    const before = await snapshot(a);
    const lines: string[] = [];
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")].map((spy) => spy.mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))));
    try {
      for (const tag of [`ab\u0000${marker}`, `${marker}\ud800`]) {
        const response = await ask("PATCH", a, own, { body: { tagsRemoved: [tag] } });
        expect(response.status, JSON.stringify(tag)).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_tags", message: "The tags can't be saved." });
      }
      const title = await ask("PATCH", a, own, { body: { title: `a\u0000${marker}` } });
      expect(title.status).toBe(400);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(marker);
    expect(await snapshot(a)).toBe(before);
  });

  it("removes an AI tag holding a direction override or a zero-width space through the route, keeping the title saved with it", async () => {
    // As the worker could store them before descriptions were cleaned of such characters.
    const override = `left\u202eright`;
    const hidden = `\u200bzero\u200bwidth\u200b`;
    const own = await note(a, { content: { title: "AI title", tags: [override, hidden, "kept"] } });
    expect((await shown(a, own))?.tags).toEqual([override, hidden, "kept"]);
    const response = await ask("PATCH", a, own, { body: { title: "Owner title", tagsRemoved: [override, hidden] } });
    expect(response.status).toBe(200);
    expect((await response.json()).item).toMatchObject({ title: "Owner title", tags: ["kept"] });
    expect(await contentOf(own)).toMatchObject({ owner_title: "Owner title", owner_tags_removed: [override, hidden], tags: [override, hidden, "kept"] });
    expect(await shown(a, own)).toMatchObject({ title: "Owner title", tags: ["kept"] });
  });

  it("refuses an ended session: nothing changes", async () => {
    const own = await note(a, { content: { title: "Before" } });
    const ended = await signIn(a);
    const copy = new Map(ended.jar);
    const token = accessTokenOf(copy);
    const stale = clientWithToken(token);
    expect((await stale.auth.admin.signOut(token, "local")).error).toBeNull();
    const before = await snapshot(a);
    expect(await direct(stale, own)).toBe("error:session_ended");
    expect((await ask("PATCH", a, own, { jar: copy, body: { title: "After" } })).status).toBe(401);
    expect(await snapshot(a)).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// The owner's own corrections
// ---------------------------------------------------------------------------

describe("the owner's corrections", () => {
  it("stores a title, tags, both, and every tag removed, beside the AI's, which are kept", async () => {
    const ai = { title: "AI title", summary: "AI summary", tags: ["one", "two"], extracted_text: "AI text" };
    const id = await note(a, { content: ai });
    const before = await contentOf(id);
    expect(await correct(a, id, { title: "Mine" })).toBe("saved");
    let row = await contentOf(id);
    expect(row).toMatchObject({ ...ai, owner_title: "Mine", owner_tags_added: null, owner_tags_removed: null });
    expect(row?.owner_changed_at).toEqual(expect.any(String));
    // Nothing the owner wrote is stored readable (threat 217).
    expect(await readableColumnsOf(id)).toEqual(["user_note", "title", "summary", "tags", "extracted_text"]);
    // updated_at means "the AI last wrote here": a correction does not move it.
    expect(row?.updated_at).toEqual(before?.updated_at);
    expect(await correct(a, id, { added: ["three"], removed: ["one"] })).toBe("saved");
    row = await contentOf(id);
    expect(row).toMatchObject({ ...ai, owner_title: "Mine", owner_tags_added: ["three"], owner_tags_removed: ["one"] });
    expect(await shown(a, id)).toMatchObject({ title: "Mine", tags: ["two", "three"], titleChanged: true, tagsChanged: true });
    expect(await correct(a, id, { removed: ["two", "three"] })).toBe("saved");
    expect(await contentOf(id)).toMatchObject({ owner_tags_added: [], owner_tags_removed: ["two", "three", "one"] });
    expect(await shown(a, id)).toMatchObject({ tags: [], tagsChanged: true });
    expect((await contentOf(id))?.updated_at).toEqual(before?.updated_at);
  });

  it("gives an item that was never described a content row of the owner's columns only", async () => {
    const id = await note(a, { status: "pending" });
    expect(await correct(a, id, { title: "Named", added: ["mine"] })).toBe("saved");
    expect(await contentOf(id)).toMatchObject({ title: null, summary: null, tags: [], extracted_text: null, owner_title: "Named", owner_tags_added: ["mine"], owner_tags_removed: [] });
    expect(await shown(a, id)).toMatchObject({ title: "Named", tags: ["mine"] });
  });

  it("applies the difference: AI tags stored while the sheet was open stay, and two tabs that change different tags both keep theirs", async () => {
    const id = await note(a, { status: "pending" });
    // The sheet opened on a pending item with no tags; the owner adds one.
    // Meanwhile the item is described.
    await describe_(a, id, ["ai one", "ai two"]);
    expect(await correct(a, id, { added: ["mine"] })).toBe("saved");
    expect((await shown(a, id))?.tags).toEqual(["ai one", "ai two", "mine"]);
    // Two tabs: one removes an AI tag, the other adds a tag.
    const [first, second] = await Promise.all([correct(a, id, { removed: ["ai one"] }), correct(a, id, { added: ["other tab"] })]);
    expect([first, second]).toEqual(["saved", "saved"]);
    expect((await shown(a, id))?.tags).toEqual(["ai two", "mine", "other tab"]);
  });

  it("stores the same thing when the same save is sent twice", async () => {
    const id = await note(a, { content: { title: "T", tags: ["x", "y"] } });
    const change = { title: "Twice", added: ["z"], removed: ["x"] };
    expect(await correct(a, id, change)).toBe("saved");
    const once = await contentOf(id);
    expect(await correct(a, id, change)).toBe("saved");
    const twice = await contentOf(id);
    expect({ ...twice, owner_changed_at: null }).toEqual({ ...once, owner_changed_at: null });
  });

  it("adds a removed tag back, and removes an added one", async () => {
    const id = await note(a, { content: { title: "T", tags: ["x"] } });
    expect(await correct(a, id, { removed: ["x"], added: ["mine"] })).toBe("saved");
    expect(await correct(a, id, { added: ["x"], removed: ["mine"] })).toBe("saved");
    expect(await contentOf(id)).toMatchObject({ owner_tags_added: ["x"], owner_tags_removed: ["mine"] });
    expect((await shown(a, id))?.tags).toEqual(["x"]);
  });

  it("keeps the owner's title and tags through a later description: the AI's new tags join, a removed one stays removed", async () => {
    const id = await note(a);
    await describe_(a, id, ["old", "gone"], "AI first");
    expect(await correct(a, id, { title: "Mine", added: ["kept"], removed: ["gone"] })).toBe("saved");
    await describe_(a, id, ["gone", "new"], "AI second");
    expect(await contentOf(id)).toMatchObject({ title: "AI second", tags: ["gone", "new"], owner_title: "Mine", owner_tags_added: ["kept"], owner_tags_removed: ["gone"] });
    expect(await shown(a, id)).toMatchObject({ title: "Mine", tags: ["new", "kept"] });
  });

  it("keeps the newest 40 removals and forgets the oldest", async () => {
    const id = await note(a, { content: { title: "T", tags: [] } });
    for (let at = 0; at < 41; at += 1) expect(await correct(a, id, { removed: [`r${at}`] })).toBe("saved");
    const removed = (await contentOf(id))?.owner_tags_removed ?? [];
    expect(removed).toHaveLength(40);
    expect(removed[0]).toBe("r40");
    expect(removed).not.toContain("r0");
  });

  it("refuses a 21st added tag of the owner's, a tag in both lists and a change of nothing, writing nothing", async () => {
    const id = await note(a, { content: { title: "T", tags: [] } });
    const twenty = Array.from({ length: 20 }, (_, at) => `t${at}`);
    expect(await correct(a, id, { added: twenty })).toBe("saved");
    const before = await contentOf(id);
    expect(await correct(a, id, { added: ["one more"] })).toBe("invalid");
    expect(await correct(a, id, { added: ["x"], removed: ["x"] })).toBe("invalid");
    expect(await correct(a, id, {})).toBe("invalid");
    expect(await correct(a, id, { added: [], removed: [] })).toBe("invalid");
    expect(await contentOf(id)).toEqual(before);
    // Removing one makes room again.
    expect(await correct(a, id, { added: ["one more"], removed: ["t0"] })).toBe("saved");
  });

  it("refuses a tag with an accent typed as a separate mark", async () => {
    const id = await note(a, { content: { title: "T", tags: [] } });
    expect(await correct(a, id, { added: [`cafe${c(0x301)}`] })).toBe("invalid");
    expect(await correct(a, id, { added: [`caf${c(0xe9)}`] })).toBe("saved");
  });

  it("refuses repeats and over-long values, writing nothing", async () => {
    const id = await note(a, { content: { title: "T", tags: [] } });
    const before = await contentOf(id);
    const cases: Change[] = [
      { added: ["a", "a"] },
      { removed: ["a", "a"] },
      { removed: ["x".repeat(41)] },
      { added: ["x".repeat(41)] },
      { title: "x".repeat(201) },
      { title: "" },
    ];
    for (const change of cases) expect(await correct(a, id, change), JSON.stringify(change)).toBe("invalid");
    expect(await contentOf(id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// correct_item itself, for a caller who goes round the app
// ---------------------------------------------------------------------------

describe("correct_item (USE-137)", () => {
  const stampsOf = async (id: string) => {
    const { data } = await admin.from("item_content").select("updated_at, owner_changed_at").eq("item_id", id).maybeSingle();
    return { p_expected_updated_at: data?.updated_at ?? null, p_expected_owner_changed_at: data?.owner_changed_at ?? null };
  };
  const bytes = (length: number, first = "01") => `\\x${first}${"ab".repeat(length - 1)}`;

  it("answers invalid, never an error that would quote a value, for readable text, a value of the wrong size and a malformed list", async () => {
    const id = await note(a);
    const cases: Record<string, unknown>[] = [
      { p_owner_title_sealed: "a title that anyone can read" },
      { p_owner_tags_added_sealed: '["tags that anyone can read"]' },
      { p_owner_tags_removed_sealed: '["tags that anyone can read"]' },
      { p_owner_title_sealed: bytes(40, "02") },
      { p_owner_title_sealed: bytes(28) },
      { p_owner_title_sealed: bytes(830) },
      { p_owner_tags_added_sealed: bytes(1691) },
      { p_owner_tags_removed_sealed: bytes(9751) },
      { p_head_words: Array(8193).fill(1) },
      { p_head_words: [1, null] },
      { p_head_words: [[1, 2], [3, 4]] },
      { p_words_version: null },
      { p_head_words: null },
    ];
    for (const args of cases) expect(await direct(a.client, id, args), Object.entries(args).map(([name, value]) => `${name} ${String(value).slice(0, 20)}`).join()).toBe("invalid");
    expect(await contentOf(id)).toBeNull();
    // The largest of each is taken, so the refusals above are about the size.
    expect(await direct(a.client, id, { p_owner_title_sealed: bytes(829), p_owner_tags_added_sealed: bytes(1690), p_owner_tags_removed_sealed: bytes(9750), p_head_words: Array(8192).fill(1) })).toBe("saved");
  });

  it("writes nothing and answers changed when either stamp is not the row's, or there is a row where there was none", async () => {
    const id = await note(a);
    await describe_(a, id, ["ai"]);
    expect(await correct(a, id, { title: "Mine" })).toBe("saved");
    const now = await stampsOf(id);
    const before = await snapshot(a);
    // Off by the smallest step a timestamp has, too.
    const off = (stamp: string) => stamp.replace(/\.(\d+)/, (_all, digits: string) => `.${String((Number(digits.padEnd(6, "0")) + 1) % 1_000_000).padStart(6, "0")}`);
    for (const wrong of [{}, { ...now, p_expected_updated_at: null }, { ...now, p_expected_owner_changed_at: null }, { ...now, p_expected_updated_at: off(now.p_expected_updated_at) }, { ...now, p_expected_owner_changed_at: off(now.p_expected_owner_changed_at) }]) {
      expect(await direct(a.client, id, wrong)).toBe("changed");
    }
    expect(await snapshot(a)).toBe(before);
    expect(await direct(a.client, id, now)).toBe("saved");
    // And stamps for a row that is not there.
    const bare = await note(a);
    expect(await direct(a.client, bare, now)).toBe("changed");
    expect(await contentOf(bare)).toBeNull();
  });

  it("stores the whole owner state it is given: null clears what was there", async () => {
    const id = await note(a);
    expect(await correct(a, id, { title: "Mine", added: ["mine"] })).toBe("saved");
    expect(await direct(a.client, id, { ...(await stampsOf(id)), p_owner_title_sealed: null })).toBe("saved");
    expect(await contentOf(id)).toMatchObject({ owner_title: null, owner_tags_added: null, owner_tags_removed: null });
  });

  it("keeps the older version of the two lists' words, and leaves the text's words alone", async () => {
    const id = await note(a);
    await describe_(a, id, ["ai"]);
    await sql`update public.item_content set words_version = 1, text_words = '{5,6}' where item_id = ${id}`;
    expect(await direct(a.client, id, { ...(await stampsOf(id)), p_head_words: [9], p_words_version: 2 })).toBe("saved");
    const [row] = await sql`select head_words, text_words, words_version from public.item_content where item_id = ${id}`;
    expect(row).toEqual({ head_words: [9], text_words: [5, 6], words_version: 1 });
  });
});

// ---------------------------------------------------------------------------
// A correction and a description at the same moment (threat 219)
// ---------------------------------------------------------------------------

describe("a correction and a description that cross", () => {
  /** A's client, with `meanwhile` run once, just before the first call of `correct_item`: after the route has read the item. */
  function interrupted(meanwhile: () => Promise<unknown>) {
    let pending: (() => Promise<unknown>) | null = meanwhile;
    const calls: string[] = [];
    const client = new Proxy(a.client, {
      get(target, name) {
        if (name !== "rpc") return Reflect.get(target, name, target);
        return (fn: string, args: object) => {
          calls.push(fn);
          if (fn !== "correct_item" || !pending) return target.rpc(fn, args);
          const first = pending;
          pending = null;
          return { abortSignal: (signal: AbortSignal) => first().then(() => target.rpc(fn, args).abortSignal(signal)) };
        };
      },
    });
    return { user: { id: a.id, client }, calls };
  }

  it("a description stored between the correction's read and its write: both survive, and the words are those shown", async () => {
    const [aiWord, ownWord] = [word(), word()];
    const id = await note(a, { status: "pending" });
    const { user, calls } = interrupted(() => describe_(a, id, [aiWord, "gone"], `AI ${aiWord}`));
    expect(await correct(user, id, { title: `Mine ${ownWord}`, added: ["kept"], removed: ["gone"] })).toBe("saved");
    expect(calls.filter((name) => name === "correct_item")).toHaveLength(2);
    expect(await contentOf(id)).toMatchObject({ title: `AI ${aiWord}`, tags: [aiWord, "gone"], owner_title: `Mine ${ownWord}`, owner_tags_added: ["kept"], owner_tags_removed: ["gone"] });
    expect(await shown(a, id)).toMatchObject({ title: `Mine ${ownWord}`, tags: [aiWord, "kept"] });
    expect((await foundByWords(a, ownWord)).map((hit) => ({ id: hit.id, in: hit.match.in }))).toEqual([{ id, in: ["title"] }]);
    // In the tags, and no longer in the title that does not show.
    expect((await foundByWords(a, aiWord)).map((hit) => ({ id: hit.id, in: hit.match.in }))).toEqual([{ id, in: ["description"] }]);
  });

  it("another tab's correction stored between the read and the write: both changes are kept", async () => {
    const id = await note(a);
    const { user } = interrupted(() => correct(a, id, { title: "From the other tab", added: ["theirs"] }));
    expect(await correct(user, id, { added: ["mine"] })).toBe("saved");
    expect(await contentOf(id)).toMatchObject({ owner_title: "From the other tab", owner_tags_added: ["theirs", "mine"] });
  });

  it("a correction stored between the worker's read and its write: both survive, the words are those shown, and nothing is described again", async () => {
    const [aiWord, ownWord] = [word(), word()];
    const id = await note(a, { status: "pending" });
    let meanwhile: (() => Promise<unknown>) | null = () => correct(a, id, { title: `Mine ${ownWord}`, removed: ["gone"] });
    let stores = 0;
    const client = new Proxy(admin, {
      get(target, name) {
        if (name !== "rpc") return Reflect.get(target, name, target);
        return (fn: string, args: object) => {
          if (fn !== "complete_enrich_job") return target.rpc(fn, args);
          stores += 1;
          const first = meanwhile;
          meanwhile = null;
          const call = (signal: AbortSignal) => target.rpc(fn, args).abortSignal(signal);
          return { abortSignal: (signal: AbortSignal) => (first ? first().then(() => call(signal)) : call(signal)) };
        };
      },
    });
    expect(await describeAs(a, id, { title: `AI ${aiWord}`, tags: ["ai", "gone"] }, client)).toBe(true);
    expect(stores).toBe(2);
    expect(await contentOf(id)).toMatchObject({ title: `AI ${aiWord}`, tags: ["ai", "gone"], owner_title: `Mine ${ownWord}`, owner_tags_removed: ["gone"] });
    expect(await shown(a, id)).toMatchObject({ title: `Mine ${ownWord}`, tags: ["ai"] });
    expect((await foundByWords(a, ownWord)).map((hit) => hit.id)).toEqual([id]);
    expect(await foundByWords(a, aiWord)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Search follows a correction at once (the owner's decision 90)
// ---------------------------------------------------------------------------

describe("search after a correction", () => {
  it("finds the item by its new title and added tag, and no longer by a removed AI tag", async () => {
    const [newTitle, newTag, removedTag, oldTitle] = [word(), word(), word(), word()];
    const id = await note(a);
    await describe_(a, id, [removedTag, "kept"], `Old ${oldTitle}`);
    expect((await foundByWords(a, removedTag)).map((hit) => hit.id)).toEqual([id]);
    expect((await foundByWords(a, oldTitle)).map((hit) => hit.id)).toEqual([id]);
    expect(await correct(a, id, { title: `New ${newTitle}`, added: [newTag], removed: [removedTag] })).toBe("saved");
    const byTitle = await foundByWords(a, newTitle);
    expect(byTitle.map((hit) => ({ id: hit.id, title: hit.title, matched: hit.match.in }))).toEqual([{ id, title: `New ${newTitle}`, matched: ["title"] }]);
    expect((await foundByWords(a, newTag)).map((hit) => ({ id: hit.id, matched: hit.match.in }))).toEqual([{ id, matched: ["description"] }]);
    expect(await foundByWords(a, removedTag)).toEqual([]);
    expect(await foundByWords(a, oldTitle)).toEqual([]);
  });

  it("returns the owner's title on the home list and in search rows", async () => {
    const marker = word();
    const id = await note(a, { content: { title: `AI ${marker}` } });
    expect(await correct(a, id, { title: `Owner ${marker}` })).toBe("saved");
    expect((await foundByWords(a, marker)).find((hit) => hit.id === id)?.title).toBe(`Owner ${marker}`);
    const home = await listItems(a.client, a.id, null, 200);
    expect(home.items.find((row) => row.id === id)?.title).toBe(`Owner ${marker}`);
  });
});

// ---------------------------------------------------------------------------
// The rules, shared with the app
// ---------------------------------------------------------------------------

describe("the title and tag rules agree with the app", () => {
  it.each(PLAIN_TITLES)("accepts the title %s, in the rule, the table check and the route", async (_name, title) => {
    const [{ ok }] = await sql`select private.is_plain_title(${title}) as ok`;
    expect(ok).toBe(true);
    const id = await note(a);
    expect(await correct(a, id, { title })).toBe("saved");
  });

  it.each(REFUSED_TITLES)("refuses the title %s, in the rule, the table check and the route", async (_name, title) => {
    const [{ ok }] = await sql`select coalesce(private.is_plain_title(${title}), false) as ok`;
    expect(ok).toBe(false);
    const id = await note(a, { content: { title: "T" } });
    expect(await correct(a, id, { title })).toBe("invalid");
    const code = await sql
      .begin(async (tx) => {
        await tx`update public.item_content set owner_title = ${title} where item_id = ${id}`;
        throw new Error("rolled back");
      })
      .catch((error: { code?: string; message?: string }) => error.code ?? error.message);
    expect(code).toBe("23514");
  });

  it.each(OWNER_TAGS)("accepts the tag %s, in the rule, the table check and the route", async (_name, tag) => {
    const [{ ok }] = await sql`select private.is_owner_tag(${tag}) as ok`;
    expect(ok).toBe(true);
    const id = await note(a);
    expect(await correct(a, id, { added: [tag] })).toBe("saved");
  });

  it.each(REFUSED_TAGS)("refuses the tag %s, in the rule, the table check and the route", async (_name, tag) => {
    const [{ ok }] = await sql`select coalesce(private.is_owner_tag(${tag}), false) as ok`;
    expect(ok).toBe(false);
    const id = await note(a, { content: { title: "T" } });
    expect(await correct(a, id, { added: [tag] })).toBe("invalid");
    const code = await sql
      .begin(async (tx) => {
        await tx`update public.item_content set owner_tags_added = ${[tag]}, owner_tags_removed = '{}' where item_id = ${id}`;
        throw new Error("rolled back");
      })
      .catch((error: { code?: string; message?: string }) => error.code ?? error.message);
    expect(code).toBe("23514");
  });

  it("keeps the added and removed lists apart in the table", async () => {
    const id = await note(a, { content: { title: "T" } });
    const code = await sql
      .begin(async (tx) => {
        await tx`update public.item_content set owner_tags_added = array['x'], owner_tags_removed = array['x'] where item_id = ${id}`;
        throw new Error("rolled back");
      })
      .catch((error: { code?: string; message?: string }) => error.code ?? error.message);
    expect(code).toBe("23514");
  });
});

// ---------------------------------------------------------------------------
// The worker after a correction
// ---------------------------------------------------------------------------

describe("the worker after a correction", () => {
  /** Run with `claim_jobs` held off for every other session, then park what is left queued for A. B's jobs were parked at the start and are never due. */
  async function heldQueue<T>(run: () => Promise<T>): Promise<T> {
    await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
    try {
      return await run();
    } finally {
      await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
      await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
    }
  }

  it("describes a corrected pending note: the owner's title and tags stay, the AI's tags join, and B's rows are untouched", async () => {
    const saved = await admin.from("items").insert({ user_id: a.id, kind: "note", user_note: "A note about baking bread at home" }).select("id").single();
    const id = saved.data!.id as string;
    expect(await correct(a, id, { title: "My bread", added: ["mine"] })).toBe("saved");
    const before = await snapshot(b);
    const lines: string[] = [];
    await heldQueue(async () => {
      const queue = createQueue(admin);
      let given = false;
      const ours = {
        ...queue,
        async claimJobs(): Promise<ClaimedJob[]> {
          if (given) return [];
          given = true;
          const [job] = await sql`
            update public.jobs set status = 'running', locked_at = clock_timestamp(), claimed_at = clock_timestamp(), lock_token = gen_random_uuid(), attempts = attempts + 1, run_after = now()
             where item_id = ${id} and user_id = ${a.id} and kind = 'enrich' and status = 'queued'
            returning id, user_id, item_id, kind, attempts, max_attempts, lock_token, priority`;
          return [{ jobId: job.id, userId: job.user_id, itemId: job.item_id, kind: job.kind, attempts: job.attempts, maxAttempts: job.max_attempts, lockToken: job.lock_token, priority: job.priority }];
        },
      };
      const result = await runWorker({ queue: ours, createAi: () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" })), readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers: NOTES_ONLY });
      expect(result).toMatchObject({ claimed: 1, done: 1, failed: 0 });
    });
    const row = await contentOf(id);
    expect(row?.title).toBeTruthy();
    expect(row).toMatchObject({ owner_title: "My bread", owner_tags_added: ["mine"] });
    const page = await shown(a, id);
    expect(page?.title).toBe("My bread");
    expect(page?.tags).toEqual([...(row?.tags ?? []).filter((tag: string) => tag !== "mine"), "mine"]);
    expect(await snapshot(b)).toBe(before);
    // The log holds nothing the owner wrote.
    expect(lines.join("\n")).not.toMatch(/My bread|"mine"/);
  });

  it("keeps a failed item's correction through retry_item and the description that follows", async () => {
    const id = await note(a, { status: "failed" });
    expect(await correct(a, id, { title: "Named while failed", added: ["mine"] })).toBe("saved");
    await heldQueue(async () => {
      expect((await a.client.rpc("retry_item", { p_item_id: id })).data).toBe("queued");
      await sql`delete from public.jobs where item_id = ${id} and status = 'queued'`;
    });
    await describe_(a, id, ["mine", "ai"]);
    expect(await shown(a, id)).toMatchObject({ title: "Named while failed", tags: ["mine", "ai"] });
  });
});

// ---------------------------------------------------------------------------
// Races, on real connections
// ---------------------------------------------------------------------------

describe("corrections racing other writers", () => {
  it(`never errors against a stored result, with and without a content row, ${ROUNDS} rounds each`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const withRow = round % 2 === 0;
      const id = await note(a, { status: "pending" });
      if (withRow) await describe_(a, id, ["before"], "AI before");
      const [answer] = await Promise.all([correct(a, id, { title: `Owner ${round}`, added: ["mine"] }), describe_(a, id, ["ai"])]);
      expect(answer).toBe("saved");
      expect(await contentOf(id)).toMatchObject({ title: "AI title", tags: ["ai"], owner_title: `Owner ${round}`, owner_tags_added: ["mine"] });
    }
  });

  it(`never errors against a delete, ${ROUNDS} rounds`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await note(a, { content: { title: "T" } });
      const [answer, deleted] = await Promise.all([correct(a, id, { title: "Owner" }), a.client.rpc("delete_item", { p_item_id: id })]);
      expect(["saved", "not_found"]).toContain(answer);
      expect(deleted.data).toBe("deleted");
      const [{ n }] = await sql`select count(*)::int as n from public.item_content where item_id = ${id}`;
      expect(n).toBe(0);
    }
  });

  it(`never errors against a retry or the setting being turned on, ${ROUNDS} rounds each`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await note(a, { status: "failed" });
      const other =
        round % 2 === 0
          ? heldQueue(async () => {
              const { error } = await a.client.rpc("retry_item", { p_item_id: id });
              return error ? `error:${error.code}` : "ok";
            })
          : a.client
              .from("user_settings")
              .upsert({ skip_ai_by_default: true }, { onConflict: "user_id" })
              .then(({ error }) => (error ? `error:${error.code}` : "ok"));
      const [answer, result] = await Promise.all([correct(a, id, { added: [`r${round}`] }), other]);
      expect(answer).toBe("saved");
      expect(result).toBe("ok");
      expect((await contentOf(id))?.owner_tags_added).toEqual([`r${round}`]);
    }
    await a.client.from("user_settings").upsert({ skip_ai_by_default: false }, { onConflict: "user_id" });
    await parkQueuedJobs(a);

    async function heldQueue<T>(run: () => Promise<T>): Promise<T> {
      await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
      try {
        return await run();
      } finally {
        await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
        await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
      }
    }
  });

  it(`keeps every change of two corrections at once (a title, an added tag, a removed tag), ${ROUNDS} rounds`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await note(a, { content: { title: "T", tags: ["x", "y"] } });
      const answers = await Promise.all([correct(a, id, { title: `T${round}` }), correct(a, id, { added: ["z"] }), correct(a, id, { removed: ["x"] })]);
      expect(answers).toEqual(["saved", "saved", "saved"]);
      expect(await contentOf(id)).toMatchObject({ owner_title: `T${round}`, owner_tags_added: ["z"], owner_tags_removed: ["x"] });
    }
  });
});

// ---------------------------------------------------------------------------
// The authenticator app (USE-49)
// ---------------------------------------------------------------------------

describe("a session that has given only the email code, on an account with an authenticator app", () => {
  let c: SessionUser;

  beforeAll(async () => {
    c = await signIn(await createUserWithData("correct-carol"));
    await parkQueuedJobs(c);
    // Turned on from C's session, which the app code then completes.
    const started = await withJar(c.jar, () => second.startSecondStep(c.id));
    if (!started.ok) throw new Error(`start: ${started.error}`);
    const confirmed = await withJar(c.jar, () => second.confirmSecondStep(c.id, started.factorId, totp(started.key)));
    if (!confirmed.ok) throw new Error(`confirm: ${confirmed.error}`);
  }, 60_000);

  afterAll(async () => {
    await deleteUser(c);
  });

  it("cannot correct an item: the database refuses second_factor_required, the route and the proxy answer 401, and nothing changes", async () => {
    const id = await note(c, { content: { title: "Before", tags: ["one"] } });
    // A new sign-in with the email code only.
    const c1 = await signIn(c);
    const before = await snapshot(c);
    // Through the database API, as the email-code session.
    expect(await direct(clientWithToken(accessTokenOf(c1.jar)), id)).toBe("error:second_factor_required");
    const response = await ask("PATCH", c, id, { jar: c1.jar, body: { title: "After" } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    const gate = await proxy(
      new NextRequest(`http://localhost:3000/api/items/${id}`, {
        method: "PATCH",
        headers: { ...PAGE_HEADERS, cookie: cookieHeader(c1.jar), "content-type": "application/json", "x-tuckaway-account": c.id },
        body: JSON.stringify({ title: "After" }),
      }),
    );
    expect(gate.status).toBe(401);
    expect(await snapshot(c)).toBe(before);
    // C's complete session saves, so the refusals above mean something.
    const saved = await ask("PATCH", c, id, { body: { title: "After" } });
    expect(saved.status).toBe(200);
    expect((await contentOf(id))?.owner_title).toBe("After");
  });
});
