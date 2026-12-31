import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { authenticate } from "@/lib/capture/authenticate";
import { sessionContext } from "@/lib/capture/context";
import { handleCapture, type CaptureDeps } from "@/lib/capture/handlers";
import { createCaptureLogger } from "@/lib/capture/log";
import { openTokenContext } from "@/lib/capture/token-context";
import { readItemsPage } from "@/lib/export/read";
import { loadItem, openItem, toItemDetail } from "@/lib/items/detail";
import { listItems, readRows } from "@/lib/items/list";
import { isUnreadable, readKeyOnce } from "@/lib/items/sealed-read";
import { showsSharedTitle } from "@/lib/items/shared-title";
import { queryWords } from "@/lib/search/fingerprints";
import { searchItems } from "@/lib/search/search";
import { generateToken, hashToken } from "@/lib/tokens/format";

import { admin, sealedFor, sealedItem } from "./helpers";
import { openedItem } from "./opened";
import { completeArgs, failArgs } from "./queue-helpers";
import { createSearchUser, deleteSearchUser, KEYWORD_ONLY, type SearchUser } from "./search-helpers";

// The title a sharing app sent with a link (USE-209, decision 190, threat
// 273), against the local stack: saved by the app's own capture handler as a
// signed-in session, stored sealed with the account's key only, found and
// shown only once the link's page couldn't be read or while the link is
// marked "don't analyze" (USE-261), deleted by the reading that stores a
// description, exported, and never another account's. Every account, address
// and title is made up.
//
// No job here is ever queued: items are saved "don't analyze", and the
// running jobs below hold a lock token of their own, so no other file's
// worker claims them.

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

type Account = SearchUser & { token: string };
let a: Account;
let b: Account;
let lines: string[] = [];

const HOST = "tuckaway.example";
const URL_ = "https://orchard.example/tamarind?x=1";
// Every word of it is in neither the address nor anything else saved.
const TITLE = "Storm lantern repair";
const WORD = "lantern";

async function account(name: string): Promise<Account> {
  const user = await createSearchUser(name);
  const token = generateToken();
  const { error } = await admin.rpc("create_capture_token", { p_user_id: user.id, p_token_hash: hashToken(token), p_label: "phone" });
  if (error) throw new Error(`token: ${error.message}`);
  // Its content key, made as its first save would make it.
  await sessionContext(user.id, user.client).accountKey();
  return { ...user, token };
}

beforeAll(async () => {
  [a, b] = await Promise.all([account("shared-title-a"), account("shared-title-b")]);
});

afterAll(async () => {
  // Deleting an account takes its items and their jobs with it.
  await Promise.all([deleteSearchUser(a), deleteSearchUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Saving and reading, as the app does
// ---------------------------------------------------------------------------

/** A save of the account's through the capture endpoint's own handler, as a signed-in session or with its token. */
async function capture(user: Account, via: "session" | "token", body: Record<string, unknown>) {
  const headers = new Headers({ host: HOST, "content-type": "application/json" });
  if (via === "token") headers.set("authorization", `Bearer ${user.token}`);
  else headers.set("origin", `https://${HOST}`);
  const deps: CaptureDeps = {
    authenticate: (request) =>
      authenticate(request, {
        session: async () => sessionContext(user.id, user.client),
        token: (hash) => openTokenContext(hash, { client: admin, dailyCap: 1_000, requestLimit: { perMinute: 9_999_999, perDay: 9_999_999 } }),
      }),
    log: createCaptureLogger((line) => lines.push(line)),
    now: Date.now,
  };
  const request = new Request(`https://${HOST}/api/capture`, { method: "POST", headers, body: JSON.stringify(body) });
  const response = await handleCapture(request, deps);
  return { status: response.status, body: (await response.json()) as { id?: string; error?: string } };
}

/** A link saved "don't analyze" in the app, with the title its sharing app sent: ready, with no job. */
async function savedLink(user: Account, sharedTitle: string | undefined = TITLE, url = URL_): Promise<string> {
  const id = randomUUID();
  const { status, body } = await capture(user, "session", { id, kind: "link", url, skipAi: true, ...(sharedTitle === undefined ? {} : { sharedTitle }) });
  expect([status, body.id]).toEqual([201, id]);
  return id;
}

/** The item as a link waiting to be read is, with no job for any worker to claim, written as the database owner. */
async function markWaiting(id: string) {
  const [row] = await sql`update public.items set skip_ai = false, status = 'pending' where id = ${id} returning id`;
  if (!row) throw new Error("no such item");
}

/** The item as fail_job leaves a link whose page couldn't be read, written as the database owner. */
async function markUnreadable(id: string) {
  const [row] = await sql`update public.items set skip_ai = false, status = 'failed', read_failure = 'gone' where id = ${id} returning id`;
  if (!row) throw new Error("no such item");
}

/** The two kinds of link that show their shared title, each made from a link saved "don't analyze". */
const SHOWN: [string, (id: string) => Promise<void>][] = [
  ["whose page couldn't be read", markUnreadable],
  ["marked don't analyze", async () => {}],
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as the database API types every row
async function rowOf(id: string): Promise<Record<string, any>> {
  const { data, error } = await admin.from("items").select("*").eq("id", id).single();
  if (error) throw new Error(`item: ${error.message}`);
  return data;
}

const search = async (user: Account, query: string) =>
  (await searchItems(user.client, user.id, query, { meaning: { state: "off" }, today: new Date().toISOString().slice(0, 10), defer: () => {}, writeLine: (line) => lines.push(line) })).page.items;

async function homeRow(user: Account, id: string) {
  const page = await listItems(user.client, user.id, null, 50, (line) => lines.push(line));
  return page.items.find((row) => row.id === id);
}

/** What home's ask about its waiting rows (USE-336) answers for `id`. */
const asked = async (user: Account, id: string) => readRows(user.client, user.id, [id], (line) => lines.push(line));

async function pageOf(user: Account, id: string) {
  const row = await loadItem(user.client, user.id, id);
  if (!row) return null;
  const opened = await openItem(row, readKeyOnce(user.client, user.id), (line) => lines.push(line));
  return isUnreadable(opened) ? opened.unreadable : toItemDetail(opened, user.id);
}

const exported = async (user: Account, id: string) =>
  (await readItemsPage(user.client, user.id, new Date(Date.now() + 60_000).toISOString(), null, (line) => lines.push(line))).items.find((row) => row.id === id);

// ---------------------------------------------------------------------------

describe("a link saved in the app with the title its sharing app sent", () => {
  it("is stored sealed with the account's key only, with the title's words, and nothing readable", async () => {
    lines = [];
    const id = await savedLink(a);
    const row = await rowOf(id);
    expect(row.shared_title_sealed).toMatch(/^\\x01[0-9a-f]{56,}$/);
    expect(JSON.stringify(row)).not.toMatch(/storm|lantern|repair/i);
    expect(await openedItem(id)).toMatchObject({ user_id: a.id, source_url: URL_, shared_title: TITLE, user_note: null, final_url: null });
    expect(row.own_words.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toMatch(/storm|lantern|repair/i);
  });

  it("shows the address, not the title, and isn't found by its words while its page waits to be read", async () => {
    const id = await savedLink(a);
    await markWaiting(id);
    lines = [];
    expect(await homeRow(a, id)).toMatchObject({ title: "orchard.example/tamarind?x=1", site: "orchard.example" });
    expect(await pageOf(a, id)).toMatchObject({ title: null, sharedTitle: null, url: URL_ });
    expect((await search(a, WORD)).map((found) => found.id)).not.toContain(id);
    // The address's own words still find it.
    expect((await search(a, "tamarind")).map((found) => found.id)).toContain(id);
    // Exported all the same: it is part of what was saved.
    expect(await exported(a, id)).toMatchObject({ url: URL_, sharedTitle: TITLE });
    expect(lines.join("\n")).not.toMatch(/storm|lantern|repair/i);
  });

  it("shows the title on home and its own page, and is found by its words in the title, once its page couldn't be read", async () => {
    const id = await savedLink(a);
    await markUnreadable(id);
    lines = [];
    expect(await homeRow(a, id)).toMatchObject({ title: TITLE, site: "orchard.example", status: "failed" });
    // Home's ask about a waiting row turns it into the same row.
    expect(await asked(a, id)).toMatchObject([{ id, status: "failed", row: { title: TITLE, titleFrom: "title", site: "orchard.example", heading: TITLE } }]);
    expect(await pageOf(a, id)).toMatchObject({ title: null, sharedTitle: TITLE, url: URL_, readFailure: "gone" });
    const found = (await search(a, WORD)).filter((row) => row.id === id);
    expect(found).toMatchObject([{ id, title: TITLE, titleFrom: "title", match: { in: ["title"] } }]);
    expect(await exported(a, id)).toMatchObject({ url: URL_, sharedTitle: TITLE });
    expect(lines.join("\n")).not.toMatch(/storm|lantern|repair/i);
  });

  it("shows the title on home and its own page, and is found by its words in the title, when it is marked don't analyze (USE-261)", async () => {
    const id = await savedLink(a);
    lines = [];
    expect(await homeRow(a, id)).toMatchObject({ title: TITLE, site: "orchard.example", status: "ready", notAnalyzed: true });
    expect(await asked(a, id)).toMatchObject([{ id, status: "ready", row: { title: TITLE, titleFrom: "title", site: "orchard.example", heading: TITLE } }]);
    expect(await pageOf(a, id)).toMatchObject({ title: null, sharedTitle: TITLE, url: URL_, readFailure: null, skipAi: true });
    expect((await search(a, WORD)).filter((row) => row.id === id)).toMatchObject([{ id, title: TITLE, titleFrom: "title", match: { in: ["title"] } }]);
    // A word of the address alone still finds it, and in the link: the row's title doesn't hold it.
    expect((await search(a, "tamarind")).filter((row) => row.id === id)).toMatchObject([{ id, title: TITLE, titleFrom: "title", match: { in: ["link"] } }]);
    expect(await exported(a, id)).toMatchObject({ url: URL_, sharedTitle: TITLE, analyze: false });
    expect(lines.join("\n")).not.toMatch(/storm|lantern|repair/i);
  });

  it("shows the title of a link still waiting to be read once its owner turns on \"Don't analyze new items\"", async () => {
    // An account of its own: the setting covers every waiting item of the account's.
    const owner = await account("shared-title-setting");
    try {
      const id = await savedLink(owner);
      await markWaiting(id);
      expect(await homeRow(owner, id)).toMatchObject({ title: "orchard.example/tamarind?x=1", status: "pending" });
      expect(await search(owner, WORD)).toEqual([]);
      const { error } = await owner.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
      expect(error).toBeNull();
      // Home's ask about the row while it waits turns it into this one.
      expect(await asked(owner, id)).toMatchObject([{ id, status: "ready", row: { title: TITLE, titleFrom: "title", site: "orchard.example", heading: TITLE } }]);
      expect(await homeRow(owner, id)).toMatchObject({ title: TITLE, status: "ready", notAnalyzed: true });
      expect((await search(owner, WORD)).map((row) => row.id)).toEqual([id]);
    } finally {
      await deleteSearchUser(owner);
    }
  });

  it.each(SHOWN)("is never shown or found by another account, on a link %s", async (_which, make) => {
    const id = await savedLink(a);
    await make(id);
    // Positive: A finds it, and B finds B's own and nothing else.
    expect((await search(a, WORD)).map((row) => row.id)).toContain(id);
    const own = await savedLink(b);
    await make(own);
    const byB = (await search(b, WORD)).map((row) => row.id);
    expect(byB).toContain(own);
    const bs = (await sql`select id from public.items where user_id = ${b.id}`).map((row) => row.id);
    expect(byB.filter((found) => !bs.includes(found))).toEqual([]);
    expect(await pageOf(b, id)).toBeNull();
    expect(await homeRow(b, id)).toBeUndefined();
    expect(await asked(b, id)).toEqual([]);
    expect(await asked(b, own)).toMatchObject([{ id: own, row: { title: TITLE } }]);
    const { data, error } = await b.client.from("items").select("id, shared_title_sealed").eq("id", id);
    expect([error, data]).toEqual([null, []]);
    // Nor given to an item of A's by B.
    const planted = await b.client.from("items").insert({ id: randomUUID(), user_id: a.id, kind: "link", source_url_sealed: (await rowOf(id)).source_url_sealed, shared_title_sealed: (await rowOf(id)).shared_title_sealed, skip_ai: true });
    expect(planted.error?.code).toBe("42501");
    // Nor changed by either: the column is chosen once, when the link is saved.
    for (const user of [a, b]) {
      const { error: refused } = await user.client.from("items").update({ shared_title_sealed: null }).eq("id", id);
      expect(refused?.code).toBe("42501");
    }
    expect((await openedItem(id))!.shared_title).toBe(TITLE);
  });

  it("stores no title that is only the address, or blank", async () => {
    for (const sent of [URL_, "orchard.example/tamarind?x=1", "  ", ""]) {
      const id = await savedLink(a, sent);
      expect((await rowOf(id)).shared_title_sealed, JSON.stringify(sent)).toBeNull();
    }
    // Positive: the same save with a title keeps one.
    expect((await rowOf(await savedLink(a))).shared_title_sealed).not.toBeNull();
  });
});

// search_sealed_items looks for a title's words in an item's own words only
// for a link that shows its shared title: with no title of the reading's or
// the owner's, and either failed for a stored reason (USE-209) or marked
// "don't analyze" and ready (USE-261).
describe("search by a shared title's words", () => {
  const ids = async (user: Account) => (await search(user, WORD)).map((row) => row.id);

  // The app decides by showsSharedTitle and the database by a condition of its own: this holds the two together.
  it("finds an item by them exactly when the app shows the title, whatever the item's kind, status, setting, reason and titles", async () => {
    const owner = await account("shared-title-mix");
    try {
      const pattern = await rowOf(await savedLink(owner));
      const bytes = (value: string) => Buffer.from(value.slice(2), "hex");
      const mixes = (["link", "note", "image"] as const).flatMap((kind) =>
        // A stored reason is only a failed item's (items_read_failure_only_failed).
        ([["pending", null], ["ready", null], ["failed", null], ["failed", "gone"]] as const).flatMap(([status, readFailure]) =>
          [false, true].flatMap((skipAi) => [false, true].flatMap((read) => [false, true].map((own) => ({ id: randomUUID(), kind, status, readFailure, skipAi, read, own })))),
        ),
      );
      expect(mixes).toHaveLength(96);
      for (const { id, kind, status, readFailure, skipAi, read, own } of mixes) {
        const payload = kind === "link" ? { source_url: URL_ } : kind === "note" ? { user_note: "A made-up note" } : { file_path: `${owner.id}/${id}.png` };
        // Saved "don't analyze", so no job is queued, and then given its state. Every one holds the title's words, and
        // every link the title: no other kind can (items_shared_title_sealed_shape).
        const { error } = await admin.from("items").insert(await sealedItem({ id, user_id: owner.id, kind, ...payload, skip_ai: true }));
        if (error) throw new Error(`mix: ${error.code}`);
        const title = kind === "link" ? bytes(await sealedFor(owner.id, "items.shared_title", id, TITLE)) : null;
        await sql`update public.items set skip_ai = ${skipAi}, status = ${status}, read_failure = ${readFailure}, shared_title_sealed = ${title},
                         own_words = ${pattern.own_words}::int4[], words_version = ${pattern.words_version}
                   where id = ${id}`;
        if (read || own) {
          const titles = {
            title_sealed: read ? bytes(await sealedFor(owner.id, "item_content.title", id, "The reading's own")) : null,
            owner_title_sealed: own ? bytes(await sealedFor(owner.id, "item_content.owner_title", id, "The owner's own")) : null,
          };
          await sql`insert into public.item_content ${sql({ item_id: id, user_id: owner.id, ...titles })}`;
        }
      }
      const found = new Set(await ids(owner));
      const shown = mixes.filter(({ kind, status, skipAi, readFailure, read, own }) =>
        showsSharedTitle({ kind, status, skipAi, readFailure, titleSealed: read ? "set" : null, ownerTitleSealed: own ? "set" : null }),
      );
      expect(mixes.filter(({ id }) => found.has(id))).toEqual(shown);
      // Not on nothing: these three, and no others.
      expect(shown.map(({ kind, status, readFailure, skipAi, read, own }) => [kind, status, readFailure, skipAi, read, own])).toEqual([
        ["link", "ready", null, true, false, false],
        ["link", "failed", "gone", false, false, false],
        ["link", "failed", "gone", true, false, false],
      ]);
      // And the item page shows it on those three alone.
      const paged = await Promise.all(mixes.map(async (mix) => ({ mix, item: await pageOf(owner, mix.id) })));
      expect(paged.filter(({ item }) => item !== null && typeof item !== "string" && item.sharedTitle === TITLE).map(({ mix }) => mix)).toEqual(shown);
    } finally {
      await deleteSearchUser(owner);
    }
  });

  it.each(SHOWN)("stops finding a link %s once a reading or its owner gave it a title", async (_which, make) => {
    for (const column of ["title_sealed", "owner_title_sealed"] as const) {
      const id = await savedLink(a);
      await make(id);
      expect(await ids(a)).toContain(id);
      const field = column === "title_sealed" ? "item_content.title" : "item_content.owner_title";
      const sealed = await sealedFor(a.id, field, id, "A made-up title of its own");
      await sql`insert into public.item_content ${sql({ item_id: id, user_id: a.id, [column]: Buffer.from(sealed.slice(2), "hex") })}`;
      expect(await ids(a), column).not.toContain(id);
      // Home shows that title instead, and neither home nor the item page the shared one.
      expect(await homeRow(a, id)).toMatchObject({ title: "A made-up title of its own" });
      expect(await pageOf(a, id)).toMatchObject({ sharedTitle: null });
    }
  });

  it("doesn't find a link waiting to be read, or one that failed on Tuckaway's own side", async () => {
    const waiting = await savedLink(a);
    await markWaiting(waiting);
    // Failed with no value: Tuckaway's own side, such as the AI provider, failed, and the page may well be readable.
    const ownSide = await savedLink(a);
    await sql`update public.items set skip_ai = false, status = 'failed', read_failure = null where id = ${ownSide}`;
    const shown = await savedLink(a);
    await markUnreadable(shown);
    const found = await ids(a);
    expect(found).toContain(shown);
    expect(found).not.toContain(waiting);
    expect(found).not.toContain(ownSide);
    // And neither shows it.
    expect(await homeRow(a, waiting)).toMatchObject({ title: "orchard.example/tamarind?x=1" });
    expect(await homeRow(a, ownSide)).toMatchObject({ title: "orchard.example/tamarind?x=1" });
  });

  it.each(SHOWN)("finds none of another account's links %s, even with that account's own fingerprints", async (_which, make) => {
    const id = await savedLink(a);
    await make(id);
    // A's own query, fingerprinted with A's key, as A's search sends it.
    const { title, about, text, note, link } = queryWords(await sessionContext(a.id, a.client).accountKey(), WORD);
    const args = { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link, ...KEYWORD_ONLY };
    const mine = await a.client.rpc("search_sealed_items", args);
    expect(mine.error).toBeNull();
    expect((mine.data as { id: string }[]).map((row) => row.id)).toContain(id);
    const theirs = await b.client.rpc("search_sealed_items", args);
    expect([theirs.error, theirs.data]).toEqual([null, []]);
  });

  it("never finds a note by a title's words in its own words", async () => {
    const link = await savedLink(a);
    await markUnreadable(link);
    const note = randomUUID();
    const { status } = await capture(a, "session", { id: note, kind: "note", note: "A made-up note", skipAi: true });
    expect(status).toBe(201);
    // The link's own words, the title's among them, given to a failed note.
    await sql`update public.items n set own_words = l.own_words, skip_ai = false, status = 'failed', read_failure = 'missing'
                from public.items l where l.id = ${link} and n.id = ${note}`;
    const found = await ids(a);
    expect(found).toContain(link);
    expect(found).not.toContain(note);
  });
});

describe("a shared title by any other way", () => {
  it("is refused with a token, and on a note, and nothing is saved", async () => {
    const before = (await sql`select count(*)::int as n from public.items where user_id = ${a.id}`)[0].n;
    const token = await capture(a, "token", { id: randomUUID(), kind: "link", url: URL_, sharedTitle: TITLE });
    expect([token.status, token.body.error]).toEqual([400, "unknown_field"]);
    const note = await capture(a, "session", { id: randomUUID(), kind: "note", note: "A made-up note", sharedTitle: TITLE });
    expect([note.status, note.body.error]).toEqual([400, "unknown_field"]);
    expect((await sql`select count(*)::int as n from public.items where user_id = ${a.id}`)[0].n).toBe(before);
    // Positive: the token saves the same link without it.
    const id = randomUUID();
    const saved = await capture(a, "token", { id, kind: "link", url: URL_, skipAi: true });
    expect([saved.status, saved.body.id]).toEqual([201, id]);
    expect((await rowOf(id)).shared_title_sealed).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The job queue: the reading that replaces it
// ---------------------------------------------------------------------------

type Running = { job_id: string; user_id: string; lock_token: string; item_id: string };

/** A link with a shared title being read: pending, with a running job under a lock token of its own. */
async function beingRead(user: Account): Promise<Running> {
  const itemId = await savedLink(user);
  await markWaiting(itemId);
  const lockToken = randomUUID();
  const [job] = await sql`
    insert into public.jobs (user_id, item_id, kind, status, attempts, max_attempts, locked_at, claimed_at, lock_token)
    values (${user.id}, ${itemId}, 'enrich', 'running', 1, 5, now(), now(), ${lockToken}) returning id`;
  return { job_id: job.id, user_id: user.id, lock_token: lockToken, item_id: itemId };
}

async function complete(job: Running, overrides: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job, overrides));
  if (error) throw new Error(`complete_enrich_job: ${error.code}`);
  return data as string;
}

describe("the reading of a link with a shared title", () => {
  it("deletes it when it stores a description", async () => {
    const job = await beingRead(a);
    expect((await rowOf(job.item_id)).own_words.length).toBeGreaterThan(0);
    expect(await complete(job, { p_own_words: [7, -7] })).toBe("done");
    const row = await rowOf(job.item_id);
    // The reading's own words, made from the link, the note and the final address, replace the title's.
    expect([row.status, row.shared_title_sealed, row.own_words]).toEqual(["ready", null, [7, -7]]);
  });

  it("keeps it when it stores none, and the title then shows: the owner chose \"don't analyze\" while it ran", async () => {
    const job = await beingRead(a);
    await sql`update public.items set skip_ai = true where id = ${job.item_id}`;
    expect(await complete(job)).toBe("done");
    expect((await openedItem(job.item_id))!.shared_title).toBe(TITLE);
    expect(await homeRow(a, job.item_id)).toMatchObject({ title: TITLE, status: "ready", notAnalyzed: true });
  });

  it("keeps it, unchanged, for a stale lock token or another account's call", async () => {
    const job = await beingRead(a);
    const before = (await rowOf(job.item_id)).shared_title_sealed;
    expect(await complete({ ...job, lock_token: randomUUID() })).toBe("stale");
    expect(await complete({ ...job, user_id: b.id })).toBe("stale");
    expect((await rowOf(job.item_id)).shared_title_sealed).toBe(before);
    // Positive: the job's own call still completes it.
    expect(await complete(job)).toBe("done");
    expect((await rowOf(job.item_id)).shared_title_sealed).toBeNull();
  });

  it("keeps it when the page can't be read, and the title then shows", async () => {
    const job = await beingRead(a);
    const { error } = await admin.rpc("fail_job", failArgs(job, { p_error_code: "http_not_found", p_retryable: false }));
    expect(error).toBeNull();
    const row = await rowOf(job.item_id);
    expect([row.status, row.read_failure]).toEqual(["failed", "gone"]);
    expect(await homeRow(a, job.item_id)).toMatchObject({ title: TITLE, status: "failed" });
  });
});

describe("deleting", () => {
  it("the item, or the account, deletes the shared title with it", async () => {
    const id = await savedLink(a);
    const other = await savedLink(a);
    expect((await rowOf(id)).shared_title_sealed).not.toBeNull();
    const { data, error } = await a.client.rpc("delete_item", { p_item_id: id });
    expect([error, data]).toEqual([null, "deleted"]);
    expect((await sql`select count(*)::int as n from public.items where id = ${id}`)[0].n).toBe(0);
    // Only that item: the account's other link keeps its own.
    expect((await rowOf(other)).shared_title_sealed).not.toBeNull();

    const gone = await account("shared-title-gone");
    const its = await savedLink(gone);
    expect((await rowOf(its)).shared_title_sealed).not.toBeNull();
    await deleteSearchUser(gone);
    expect((await sql`select count(*)::int as n from public.items where user_id = ${gone.id}`)[0].n).toBe(0);
  });

  it("an item of another account's is refused, and its title kept", async () => {
    const id = await savedLink(b);
    const { data, error } = await a.client.rpc("delete_item", { p_item_id: id });
    expect([error, data]).toEqual([null, "not_found"]);
    expect((await openedItem(id))!.shared_title).toBe(TITLE);
  });
});

// A sealed value of one link moved to another, or to another account's,
// does not open there: each is bound to its item, field and account.
describe("a shared title moved where it doesn't belong", () => {
  it("makes the item unreadable, rather than showing it", async () => {
    const id = await savedLink(a);
    await markUnreadable(id);
    await sql`update public.items set shared_title_sealed = decode(${(await sealedFor(b.id, "items.shared_title", id, "Not A's")).slice(2)}, 'hex') where id = ${id}`;
    lines = [];
    expect(await homeRow(a, id)).toMatchObject({ unreadable: true });
    expect(JSON.stringify(await homeRow(a, id))).not.toContain("Not A's");
  });
});

it("the upgrade note's check finds the search's new condition (USE-261)", async () => {
  const noteLines = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8").split("\n").map((line) => line.trim());
  const [query, ...more] = noteLines.filter((line) => line.startsWith("select count(*) from pg_proc where proname = 'search_sealed_items' and prosrc like '%i.skip_ai"));
  expect(more).toEqual([]);
  const rows = await sql.begin("read only", (tx) => tx.unsafe(query));
  expect(rows.map((row) => Number(row.count))).toEqual([1]);
});
