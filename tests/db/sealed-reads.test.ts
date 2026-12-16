import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";
import { openAccountKey } from "@/lib/crypto";
import type { ExportRow } from "@/lib/export/record";
import { effectiveTags } from "@/lib/items/corrections";
import type { ItemDetail } from "@/lib/items/detail";
import type { ListItem } from "@/lib/items/summary";
import { headWords, ownWords, textWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import type { SupabaseClient } from "@supabase/supabase-js";

import { withMainKey } from "../content-key-env";
import { asBytea, madeUpAccountKey, openContent, scrambleVector, sealContent, sealTags, wrapAccountKey, type TestAccountKey } from "../sealed";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createAccount, deleteAccount, PNG, signInWithCode, type TestUser } from "./helpers";

// Reading content stored sealed (USE-136, decisions 125 and 128, threats 221
// and 222): every read path, through the real proxy and route handlers and
// the pages' own loaders, with real session cookies, against the local
// stack. Rows are planted as the database owner, as USE-137 writes them,
// with the tests' own copy of the format (tests/sealed.ts) and made-up keys
// under the run's made-up main key. Nothing is sealed by the app here.
//
// Every planted item is saved "don't analyze" first, so no job is queued and
// no worker run of a later file meets a value it can't read; an item that
// should look described is then marked analyzed by the owner, which queues
// nothing. User A reads; user B is the other account whose sealed values are
// copied into A's rows.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Every read runs with the session's own client. With no service key in
// reach, a read path that asked for one would fail here.
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.EXPORT_WEEKLY_IMAGE_CAP;

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { GET: listRoute } = await import("@/app/api/items/route");
const { GET: detailRoute, PATCH: correctRoute, DELETE: deleteRoute } = await import("@/app/api/items/[id]/route");
const { GET: textRoute } = await import("@/app/api/items/[id]/text/route");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { POST: searchRoute } = await import("@/app/api/search/route");
const { GET: planRoute } = await import("@/app/api/export/route");
const { GET: exportItemsRoute } = await import("@/app/api/export/items/route");
const { POST: linksRoute } = await import("@/app/api/export/links/route");
const { loadFirstPage, loadItemPage } = await import("@/lib/items/deps");
const { ItemList } = await import("@/app/(app)/item-list");
const { ItemScreen } = await import("@/app/(app)/items/[id]/item-view");
const { SaveProvider } = await import("@/app/(app)/save-provider");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ACCOUNT = "x-tuckaway-account";
const MODEL = "fake/embed-v2";

// ---------------------------------------------------------------------------
// Accounts, keys and planted rows
// ---------------------------------------------------------------------------

/** An account: its app session (cookies), a plain signed-in client for the Data API, and its made-up key. */
type Account = { id: string; session: SessionUser; client: SupabaseClient; key: TestAccountKey };
const made: string[] = [];

async function account(name: string, { keyed = true }: { keyed?: boolean } = {}): Promise<Account> {
  const email = `sealed-${name}-${randomUUID()}@example.com`;
  const id = await createAccount(email);
  made.push(id);
  const key = madeUpAccountKey(id);
  if (keyed) await plantKeyRow(id, wrapAccountKey(key));
  return { id, session: await signIn({ id } as TestUser), client: await signInWithCode(email), key };
}

/** A key row, written as the database owner: no role may write one directly. */
async function plantKeyRow(userId: string, row: { kekId: string; wrapped: Buffer }) {
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${userId}, ${row.kekId}, ${row.wrapped})
            on conflict (user_id) do update set kek_id = excluded.kek_id, wrapped = excluded.wrapped`;
}

async function keyRowCount(userId: string): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from public.account_keys where user_id = ${userId}`;
  return n;
}

/** The fields of an item, by the readable column each one is. */
const FIELDS = {
  url: { table: "items", column: "source_url", list: false },
  finalUrl: { table: "items", column: "final_url", list: false },
  note: { table: "items", column: "user_note", list: false },
  title: { table: "item_content", column: "title", list: false },
  summary: { table: "item_content", column: "summary", list: false },
  type: { table: "item_content", column: "item_type", list: false },
  tags: { table: "item_content", column: "tags", list: true },
  text: { table: "item_content", column: "extracted_text", list: false },
  ownerTitle: { table: "item_content", column: "owner_title", list: false },
  added: { table: "item_content", column: "owner_tags_added", list: true },
  removed: { table: "item_content", column: "owner_tags_removed", list: true },
} as const;
type Field = keyof typeof FIELDS;
const ALL_FIELDS = Object.keys(FIELDS) as Field[];

type Content = { kind: "link" | "note" | "image"; model?: string; skipAi?: boolean; status?: "ready" | "pending" | "failed"; meaning?: string } & Partial<Record<Field, string | string[]>>;

/**
 * Plant one item of `owner`'s, as USE-137 stores it: each field of `sealed`
 * in its sealed column, sealed with the owner's key for its own field and
 * the item's id, the others readable, and its words as fingerprints made
 * with that key, whichever form it is in. `meaning`: a vector for search by
 * meaning, from the fake model, scrambled with the owner's key (USE-139).
 */
async function plant(owner: Account, content: Content, sealed: readonly Field[] | "all" = []): Promise<string> {
  const id = randomUUID();
  const isSealed = (field: Field) => sealed === "all" || sealed.includes(field);
  const items: Record<string, unknown> = { id, user_id: owner.id, kind: content.kind, skip_ai: true };
  if (content.kind === "image") items.file_path = `${owner.id}/${id}.png`;
  const stored: Record<string, unknown> = { item_id: id, user_id: owner.id, tags: [] };
  let described = false;
  for (const field of ALL_FIELDS) {
    const value = content[field];
    if (value === undefined) continue;
    const { table, column, list } = FIELDS[field];
    const target = table === "items" ? items : stored;
    if (table === "item_content") described = true;
    if (!isSealed(field)) target[column] = value;
    else target[`${column}_sealed`] = list ? sealTags(owner.key, `${table}.${column}`, id, value as string[]) : sealContent(owner.key, `${table}.${column}`, id, value as string);
  }
  const app = openAccountKey(owner.id, wrapAccountKey(owner.key));
  const text = (field: Field) => (content[field] as string | undefined) ?? null;
  const tags = (field: Field) => (content[field] as string[] | undefined) ?? null;
  Object.assign(items, { own_words: ownWords(app, { note: text("note"), sourceUrl: text("url"), finalUrl: text("finalUrl") }), words_version: TOKENIZER_VERSION });
  Object.assign(stored, {
    head_words: headWords(app, { title: text("ownerTitle") ?? text("title"), summary: text("summary"), tags: effectiveTags(tags("tags"), tags("added"), tags("removed")) }),
    text_words: textWords(app, text("text")),
    words_version: TOKENIZER_VERSION,
  });
  if (content.model) stored.model = content.model;
  if (["ownerTitle", "added", "removed"].some((field) => content[field as Field] !== undefined)) stored.owner_changed_at = new Date();
  await sql.begin(async (tx) => {
    await tx`insert into public.items ${tx(items)}`;
    if (!content.skipAi) await tx`update public.items set skip_ai = false, status = ${content.status ?? "ready"} where id = ${id}`;
    if (described || content.model) await tx`insert into public.item_content ${tx(stored)}`;
    if (content.meaning) {
      await tx`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
               values (${id}, ${owner.id}, ${MODEL}, 64, ${`[${scrambleVector(owner.key, fakeEmbedding(content.meaning)).join(",")}]`}::extensions.vector)`;
    }
  });
  return id;
}

/** Everything stored of an item, as text: to compare a row before and after, byte for byte. */
async function stored(id: string): Promise<string> {
  const [row] = await sql<{ item: string; content: string | null }[]>`
    select i::text as item, (select c::text from public.item_content c where c.item_id = i.id) as content from public.items i where i.id = ${id}`;
  return JSON.stringify(row ?? null);
}

// ---------------------------------------------------------------------------
// Reads, as the app makes them
// ---------------------------------------------------------------------------

type Handler = (request: NextRequest, context: never) => Promise<Response>;

/** One request as the app receives it: through the proxy, then the route handler, from the page drawn for `user`. */
async function send(user: Account, method: string, path: string, handler: Handler, options: { id?: string; body?: string } = {}): Promise<Response> {
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", [ACCOUNT]: user.id, cookie: cookieHeader(user.session.jar) });
  if (method !== "GET") {
    headers.set("origin", SITE);
    headers.set("content-type", "application/json");
  }
  const request = new NextRequest(`${SITE}${path}`, { method, headers, body: options.body });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const context = { params: Promise.resolve({ id: options.id }) } as never;
  return withJar(user.session.jar, () => handler(request, context), Object.fromEntries(headers));
}

async function okJson(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return { text, body: JSON.parse(text) };
}

const home = async (user: Account) => {
  const first = await withJar(user.session.jar, () => loadFirstPage());
  if (!first.page) throw new Error("home could not be read");
  return first;
};
const homeRows = async (user: Account) => (await home(user)).page!.items;
const listRows = async (user: Account): Promise<ListItem[]> => (await okJson(await send(user, "GET", "/api/items", listRoute as Handler))).body.items;
const pageOf = (user: Account, id: string) => withJar(user.session.jar, () => loadItemPage(id));
async function pageItem(user: Account, id: string): Promise<ItemDetail> {
  const loaded = await pageOf(user, id);
  if (typeof loaded.result === "string") throw new Error(`item page: ${loaded.result}`);
  return loaded.result;
}
const detailOf = async (user: Account, id: string): Promise<ItemDetail> => (await okJson(await send(user, "GET", `/api/items/${id}`, detailRoute as Handler, { id }))).body.item;
const textOf = async (user: Account, id: string): Promise<string | null> => (await okJson(await send(user, "GET", `/api/items/${id}/text`, textRoute as Handler, { id }))).body.text;

type Found = ListItem & { titleFrom: string; match: { in: string[]; meaning: boolean } };
async function search(user: Account, q: string): Promise<Found[]> {
  return (await okJson(await send(user, "POST", "/api/search", searchRoute as Handler, { body: JSON.stringify({ q }) }))).body.items;
}

async function exportPlan(user: Account) {
  return (await okJson(await send(user, "GET", "/api/export", planRoute as Handler))).body;
}

/** Every record of the user's export, page by page, as the export page reads them. */
async function exportRows(user: Account): Promise<ExportRow[]> {
  const { asOf } = await exportPlan(user);
  const rows: ExportRow[] = [];
  let cursor: string | null = null;
  for (;;) {
    const query: string = `?asOf=${encodeURIComponent(asOf)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const { body } = await okJson(await send(user, "GET", `/api/export/items${query}`, exportItemsRoute as Handler));
    rows.push(...body.items);
    if (!body.nextCursor) return rows;
    cursor = body.nextCursor;
  }
}

const by = <Row extends { id: string }>(rows: Row[], id: string): Row => {
  const row = rows.find((found) => found.id === id);
  if (!row) throw new Error(`row ${id} is not there`);
  return row;
};
/** A row without what differs between two items by design: the id and the times, the export's own included. */
function sameShape<Row extends object>(row: Row) {
  const record = row as Record<string, unknown>;
  const timeless = (part: unknown) => (part && typeof part === "object" ? { ...part, updatedAt: "-" } : part);
  return {
    ...row,
    id: "-",
    createdAt: "-",
    ...("updatedAt" in record ? { updatedAt: "-" } : {}),
    ...("description" in record ? { description: timeless(record.description), edited: timeless(record.edited) } : {}),
  };
}
const withoutImage = <Row extends { thumbUrl?: unknown }>(row: Row) => ({ ...row, thumbUrl: "-" });

// ---------------------------------------------------------------------------
// What the server writes to its log
// ---------------------------------------------------------------------------

let logged: string[];
beforeEach(() => {
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.AI_EMBED_PROVIDER;
});

const contentLines = () => logged.filter((line) => line.includes('"source":"content"')).map((line) => JSON.parse(line) as Record<string, unknown>);

// ---------------------------------------------------------------------------
// The library
// ---------------------------------------------------------------------------

const LINK = {
  kind: "link",
  url: "https://example.com/made-up/page",
  finalUrl: "https://www.example.com/made-up/landed",
  note: "A made-up note about a page",
  title: "A made-up page title",
  summary: "A made-up summary of the page.",
  type: "article",
  tags: ["made-up", "page"],
  text: "Made-up text from the page.",
  model: "fake/describe-v1",
} satisfies Content;
const NOTE = { kind: "note", note: "A made-up note to keep", title: "A made-up note title", summary: "A made-up summary of the note.", type: "note", tags: ["made-up"], model: "fake/describe-v1" } satisfies Content;
const OWNED = { ownerTitle: "My own made-up title", added: ["mine"], removed: ["made-up"] };

let a: Account;
let b: Account;
/** A's items, by name. */
const ids: Record<string, string> = {};
/** B's markers: each a value B saved, sealed for B. Never shown to A. */
const MARKERS = { url: "https://marker-b-url.example/", note: "marker-b-note", title: "marker-b-title", summary: "marker-b-summary", tags: ["marker-b-tag"], text: "marker-b-text", ownerTitle: "marker-b-owner-title" };
const MARKER_TEXTS = ["marker-b"];
let bItem: string;

beforeAll(async () => {
  [a, b] = await Promise.all([account("a"), account("b")]);

  // The same content in both forms.
  ids.plainLink = await plant(a, { ...LINK, ...OWNED, meaning: "quokka lantern" });
  ids.sealedLink = await plant(a, { ...LINK, ...OWNED, meaning: "quokka lantern" }, "all");
  ids.plainNote = await plant(a, { ...NOTE, meaning: "quokka lantern" });
  ids.sealedNote = await plant(a, { ...NOTE, meaning: "quokka lantern" }, "all");
  // Mixed rows, as USE-137 makes them: a readable note and link with a sealed
  // description, and sealed owner values beside a readable description.
  ids.readableDescribed = await plant(a, { ...LINK, note: "A note about a pelican" });
  ids.sealedDescription = await plant(a, { ...LINK, note: "A note about a pelican" }, ["title", "summary", "type", "tags", "text"]);
  ids.readableOwned = await plant(a, { ...NOTE, summary: "A summary about a walrus.", ...OWNED });
  ids.sealedOwned = await plant(a, { ...NOTE, summary: "A summary about a walrus.", ...OWNED }, ["ownerTitle", "added", "removed"]);

  // Notes whose sealed note won't open, each a way it can happen.
  const broken = (meaning: string) => plant(a, { ...NOTE, meaning }, "all");
  ids.otherKey = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = ${sealContent(b.key, "items.user_note", ids.otherKey, NOTE.note)} where id = ${ids.otherKey}`;
  ids.changedByte = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = overlay(user_note_sealed placing decode(lpad(to_hex(get_byte(user_note_sealed, 40) # 1), 2, '0'), 'hex') from 41 for 1) where id = ${ids.changedByte}`;
  ids.otherItem = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = (select user_note_sealed from public.items where id = ${ids.sealedNote}) where id = ${ids.otherItem}`;
  ids.otherColumn = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = (select title_sealed from public.item_content where item_id = ${ids.otherColumn}) where id = ${ids.otherColumn}`;
  ids.notUtf8 = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = ${sealContent(a.key, "items.user_note", ids.notUtf8, Buffer.from([0x61, 0xff, 0xfe]))} where id = ${ids.notUtf8}`;
  // A described image whose title won't open: its picture is not content,
  // and is still exported.
  ids.unreadableImage = randomUUID();
  const path = `${a.id}/${ids.unreadableImage}.png`;
  // Stored as the app stores a picture since USE-140: sealed with A's key for this item.
  const uploaded = await admin.storage.from("items").upload(path, sealContent(a.key, "storage.items", ids.unreadableImage, PNG), { contentType: "application/octet-stream" });
  if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
  await sql.begin(async (tx) => {
    await tx`insert into public.items (id, user_id, kind, file_path, skip_ai) values (${ids.unreadableImage}, ${a.id}, 'image', ${path}, true)`;
    await tx`update public.items set skip_ai = false where id = ${ids.unreadableImage}`;
    await tx`insert into public.item_content (item_id, user_id, tags, model, title_sealed)
             values (${ids.unreadableImage}, ${a.id}, '{}', 'fake/describe-v1', ${sealContent(b.key, "item_content.title", ids.unreadableImage, "x")})`;
  });
  // Two to correct and one to delete.
  ids.toCorrect = await plant(a, { ...NOTE, note: "A plain note to correct" });
  ids.toDelete = await broken("velvet hinge");
  await sql`update public.items set user_note_sealed = ${sealContent(b.key, "items.user_note", ids.toDelete, "x")} where id = ${ids.toDelete}`;

  // B's own item, every field sealed for B, holding a marker.
  bItem = await plant(b, { kind: "link", ...MARKERS, added: ["marker-b-added"], model: "fake/describe-v1", meaning: "copied marker" }, "all");
  // Each of B's values copied into the same column of one of A's items, its
  // readable twin cleared in the same statement.
  const copied = (kind: "link" | "note" = "link") => plant(a, { ...LINK, kind, ...(kind === "note" ? { url: undefined, finalUrl: undefined } : {}), ...OWNED, meaning: "copied marker" });
  ids.copiedNote = await copied("note");
  ids.copiedUrl = await copied();
  ids.copiedTitle = await copied();
  ids.copiedSummary = await copied();
  ids.copiedTags = await copied();
  ids.copiedText = await copied();
  ids.copiedOwnerTitle = await copied();
  await sql`update public.items set user_note = null, user_note_sealed = (select user_note_sealed from public.items where id = ${bItem}) where id = ${ids.copiedNote}`;
  await sql`update public.items set source_url = null, final_url = null, source_url_sealed = (select source_url_sealed from public.items where id = ${bItem}) where id = ${ids.copiedUrl}`;
  await sql`update public.item_content set title = null, title_sealed = (select title_sealed from public.item_content where item_id = ${bItem}) where item_id = ${ids.copiedTitle}`;
  await sql`update public.item_content set summary = null, summary_sealed = (select summary_sealed from public.item_content where item_id = ${bItem}) where item_id = ${ids.copiedSummary}`;
  await sql`update public.item_content set tags = '{}', tags_sealed = (select tags_sealed from public.item_content where item_id = ${bItem}) where item_id = ${ids.copiedTags}`;
  await sql`update public.item_content set extracted_text = null, extracted_text_sealed = (select extracted_text_sealed from public.item_content where item_id = ${bItem}) where item_id = ${ids.copiedText}`;
  await sql`update public.item_content set owner_title = null, owner_title_sealed = (select owner_title_sealed from public.item_content where item_id = ${bItem}) where item_id = ${ids.copiedOwnerTitle}`;
}, 60_000);

afterAll(async () => {
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

const UNREADABLE_NOTES = ["otherKey", "changedByte", "otherItem", "otherColumn", "notUtf8"] as const;
// The fields home and search use: the titles, a link's address and a note's text.
const COPIED_SHOWN_IN_LISTS = ["copiedNote", "copiedUrl", "copiedTitle", "copiedOwnerTitle"] as const;
const COPIED_NOT_IN_LISTS = ["copiedSummary", "copiedTags", "copiedText"] as const;
const COPIED = [...COPIED_SHOWN_IN_LISTS, ...COPIED_NOT_IN_LISTS];

/** What every screen shows of an item that can't be read: its id, kind, status and date, and nothing saved. */
function expectUnreadableRow(row: ListItem) {
  expect(row).toMatchObject({ title: "", site: null, thumbUrl: null, unreadable: true });
}
function expectUnreadableDetail(item: ItemDetail) {
  expect(item).toMatchObject({ unreadable: true, title: null, url: null, finalUrl: null, note: null, summary: null, tags: [], text: null, image: null, titleChanged: false, tagsChanged: false });
}
function expectUnreadableRecord(row: ExportRow) {
  expect(row).toMatchObject({ unreadable: true, url: null, finalUrl: null, note: null, description: null, edited: null });
}

// ---------------------------------------------------------------------------
// Both forms
// ---------------------------------------------------------------------------

describe("an item stored sealed shows exactly as the same item stored readable (USE-136)", () => {
  const PAIRS = [
    ["a link, every field sealed", "plainLink", "sealedLink"],
    ["a note, every field sealed", "plainNote", "sealedNote"],
    ["a readable note and link with a sealed description", "readableDescribed", "sealedDescription"],
    ["sealed owner values beside a readable description", "readableOwned", "sealedOwned"],
  ] as const;

  it.each(PAIRS)("on home and in \"Show more\": %s", async (_what, plain, sealed) => {
    for (const rows of [await homeRows(a), await listRows(a)]) {
      expect(sameShape(by(rows, ids[sealed]))).toEqual(sameShape(by(rows, ids[plain])));
      expect(by(rows, ids[sealed]).unreadable).toBe(false);
    }
  });

  it.each(PAIRS)("on the item page, its endpoint and its whole text: %s", async (_what, plain, sealed) => {
    expect(sameShape(await pageItem(a, ids[sealed]))).toEqual(sameShape(await pageItem(a, ids[plain])));
    expect(sameShape(await detailOf(a, ids[sealed]))).toEqual(sameShape(await detailOf(a, ids[plain])));
    expect(await textOf(a, ids[sealed])).toBe(await textOf(a, ids[plain]));
  });

  it.each(PAIRS)("in the export: %s", async (_what, plain, sealed) => {
    const rows = await exportRows(a);
    expect(sameShape(by(rows, ids[sealed]))).toEqual(sameShape(by(rows, ids[plain])));
  });

  it("shows what each holds, so the comparisons above are not of two empty items", async () => {
    expect(by(await homeRows(a), ids.sealedLink)).toMatchObject({ title: "My own made-up title", site: "example.com", kind: "link" });
    expect(await pageItem(a, ids.sealedLink)).toMatchObject({
      title: "My own made-up title",
      url: LINK.url,
      finalUrl: LINK.finalUrl,
      note: LINK.note,
      summary: LINK.summary,
      tags: ["page", "mine"],
      text: { start: LINK.text, more: false },
      titleChanged: true,
      tagsChanged: true,
      unreadable: false,
    });
    expect(by(await exportRows(a), ids.sealedNote)).toMatchObject({ note: NOTE.note, description: { title: NOTE.title, summary: NOTE.summary, type: "note", tags: ["made-up"] }, unreadable: false });
    expect(by(await exportRows(a), ids.sealedLink).edited).toMatchObject({ title: OWNED.ownerTitle, tagsAdded: ["mine"], tagsRemoved: ["made-up"] });
    // No line names an item that opened.
    const pairs = PAIRS.flatMap(([, plain, sealed]) => [ids[plain], ids[sealed]]);
    expect(contentLines().filter((line) => pairs.includes(line.itemId as string))).toEqual([]);
  });

  it("in search: found by meaning alike, and by words alike", async () => {
    process.env.AI_EMBED_PROVIDER = "fake";
    const byMeaning = await search(a, "quokka lantern");
    for (const [, plain, sealed] of PAIRS.slice(0, 2)) {
      const [one, two] = [by(byMeaning, ids[plain]), by(byMeaning, ids[sealed])];
      for (const key of ["title", "site", "kind", "status", "notAnalyzed", "unreadable", "titleFrom"] as const) expect(two[key], key).toEqual(one[key]);
    }
    delete process.env.AI_EMBED_PROVIDER;
    // By a word of the note and of the summary: the match is the same too.
    for (const [query, plain, sealed] of [
      ["pelican", "readableDescribed", "sealedDescription"],
      ["walrus", "readableOwned", "sealedOwned"],
    ] as const) {
      const found = await search(a, query);
      expect(found.map((row) => row.id).sort()).toEqual([ids[plain], ids[sealed]].sort());
      expect(withoutImage(sameShape(by(found, ids[sealed])))).toEqual(withoutImage(sameShape(by(found, ids[plain]))));
    }
    const pairs = PAIRS.flatMap(([, plain, sealed]) => [ids[plain], ids[sealed]]);
    expect(contentLines().filter((line) => pairs.includes(line.itemId as string))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Content that won't open
// ---------------------------------------------------------------------------

describe("an item whose sealed note won't open shows one fixed state, and the rest of the page loads (USE-136)", () => {
  it.each(UNREADABLE_NOTES)("on home and in \"Show more\": %s", async (name) => {
    for (const rows of [await homeRows(a), await listRows(a)]) {
      expectUnreadableRow(by(rows, ids[name]));
      // The rest of the list is whole.
      expect(by(rows, ids.sealedNote)).toMatchObject({ title: NOTE.title, unreadable: false });
      expect(by(rows, ids.plainLink)).toMatchObject({ title: OWNED.ownerTitle, unreadable: false });
    }
  });

  it.each(UNREADABLE_NOTES)("in search results: %s", async (name) => {
    process.env.AI_EMBED_PROVIDER = "fake";
    const found = await search(a, "velvet hinge");
    const row = by(found, ids[name]);
    expectUnreadableRow(row);
    expect(row.match.meaning).toBe(true);
    expect(row.titleFrom).toBe("kind");
  });

  it.each(UNREADABLE_NOTES)("on the item page, its endpoint and its text: %s", async (name) => {
    const loaded = await pageOf(a, ids[name]);
    expectUnreadableDetail(loaded.result as ItemDetail);
    expectUnreadableDetail(await detailOf(a, ids[name]));
    expect(await textOf(a, ids[name])).toBeNull();
  });

  it("in the export, which still completes: each listed with its id, kind and dates, marked, and nothing of its content", async () => {
    const rows = await exportRows(a);
    for (const name of UNREADABLE_NOTES) {
      const row = by(rows, ids[name]);
      expectUnreadableRecord(row);
      expect(row).toMatchObject({ id: ids[name], kind: "note", status: "ready", analyze: true });
      expect(row.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
    }
    // The other records are whole.
    expect(by(rows, ids.sealedNote)).toMatchObject({ note: NOTE.note, unreadable: false });
    expect(rows.filter((row) => row.unreadable).map((row) => row.id).sort()).toEqual([...UNREADABLE_NOTES.map((name) => ids[name]), ids.unreadableImage, ids.toDelete, ...COPIED.map((name) => ids[name])].sort());
  });

  it("keeps an image that can't be read in the export: its record, and its picture in the plan and the links", async () => {
    expectUnreadableRecord(by(await exportRows(a), ids.unreadableImage));
    const plan = await exportPlan(a);
    expect(plan.parts.flatMap((part: { images: { id: string }[] }) => part.images.map((image) => image.id))).toContain(ids.unreadableImage);
    const links = await okJson(await send(a, "POST", "/api/export/links", linksRoute as Handler, { body: JSON.stringify({ ids: [ids.unreadableImage] }) }));
    expect(links.body.links).toEqual([{ id: ids.unreadableImage, link: `/api/items/${ids.unreadableImage}/image` }]);
    // The image route opens only the picture's own file, never its description, so it still serves the picture the export fetches.
    const picture = await send(a, "GET", `/api/items/${ids.unreadableImage}/image`, imageRoute as Handler, { id: ids.unreadableImage });
    expect(picture.status).toBe(200);
    expect(Buffer.from(await picture.arrayBuffer()).equals(PNG)).toBe(true);
    // On home: the fixed state, never the picture.
    expectUnreadableRow(by(await homeRows(a), ids.unreadableImage));
  });

  it("writes one line per item per read, with its id and a fixed code and nothing else", async () => {
    await homeRows(a);
    const lines = contentLines();
    const unreadableOnHome = [...UNREADABLE_NOTES.map((name) => ids[name]), ids.unreadableImage, ids.toDelete, ...COPIED_SHOWN_IN_LISTS.map((name) => ids[name])];
    expect(lines.map((line) => line.itemId).sort()).toEqual(unreadableOnHome.sort());
    for (const line of lines) {
      expect(Object.keys(line)).toEqual(["source", "event", "itemId", "code"]);
      expect(line).toMatchObject({ source: "content", event: "unreadable", code: "unreadable" });
    }
  });
});

// ---------------------------------------------------------------------------
// Another account's values (the issue's cross-account test)
// ---------------------------------------------------------------------------

describe("a value copied from account B's row into account A's row (USE-136, cross-account)", () => {
  /** No reply, page, record or line A was given holds anything of B's. */
  function expectNoMarker(text: string, where: string) {
    for (const marker of MARKER_TEXTS) expect(text.includes(marker), `${where} holds ${marker}`).toBe(false);
  }

  it("shows A the fixed state wherever the read uses the field, and A's own values elsewhere, and never B's content", async () => {
    const homeList = await home(a);
    const listReply = await send(a, "GET", "/api/items", listRoute as Handler);
    const listText = await listReply.text();
    for (const rows of [homeList.page!.items, JSON.parse(listText).items as ListItem[]]) {
      for (const name of COPIED_SHOWN_IN_LISTS) expectUnreadableRow(by(rows, ids[name]));
      for (const name of COPIED_NOT_IN_LISTS) expect(by(rows, ids[name])).toMatchObject({ title: OWNED.ownerTitle, unreadable: false });
    }
    process.env.AI_EMBED_PROVIDER = "fake";
    const searchReply = await send(a, "POST", "/api/search", searchRoute as Handler, { body: JSON.stringify({ q: "copied marker" }) });
    const searchText = await searchReply.text();
    const found = JSON.parse(searchText).items as Found[];
    // B's own item has the same meaning; A never gets it.
    expect(found.map((row) => row.id)).not.toContain(bItem);
    // Nor by B's words, though A's rows hold B's sealed values.
    delete process.env.AI_EMBED_PROVIDER;
    expect(await search(a, "marker")).toEqual([]);
    expect((await search(b, "marker")).map((row) => row.id)).toEqual([bItem]);
    for (const name of COPIED_SHOWN_IN_LISTS) expectUnreadableRow(by(found, ids[name]));
    for (const name of COPIED_NOT_IN_LISTS) expect(by(found, ids[name]).unreadable).toBe(false);

    const replies = [JSON.stringify(homeList), listText, searchText];
    for (const name of COPIED) {
      const loaded = await pageOf(a, ids[name]);
      expectUnreadableDetail(loaded.result as ItemDetail);
      const detail = await send(a, "GET", `/api/items/${ids[name]}`, detailRoute as Handler, { id: ids[name] });
      const detailText = await detail.text();
      expectUnreadableDetail(JSON.parse(detailText).item);
      const text = await send(a, "GET", `/api/items/${ids[name]}/text`, textRoute as Handler, { id: ids[name] });
      const textReply = await text.text();
      expect(JSON.parse(textReply).text).toBeNull();
      const page = renderToStaticMarkup(createElement(SaveProvider, null, createElement(ItemScreen, { owner: a.id, initial: loaded.result as ItemDetail })));
      expect(page).toContain("This item can&#x27;t be shown");
      replies.push(JSON.stringify(loaded), detailText, textReply, page);
    }
    const records = await exportRows(a);
    for (const name of COPIED) expectUnreadableRecord(by(records, ids[name]));
    replies.push(JSON.stringify(records));
    replies.push(renderToStaticMarkup(createElement(SaveProvider, null, createElement(ItemList, { owner: a.id, initial: homeList.page!, serverNow: Date.now() }))));
    for (const [n, reply] of replies.entries()) expectNoMarker(reply, `reply ${n}`);
    for (const line of logged) expectNoMarker(line, "a log line");
    // Each line names one of A's items, never B's.
    expect(contentLines().map((line) => line.itemId)).not.toContain(bItem);
  });

  it("refuses A's correction of such an item, and leaves A's row as it was, byte for byte", async () => {
    for (const name of COPIED) {
      const before = await stored(ids[name]);
      const reply = await send(a, "PATCH", `/api/items/${ids[name]}`, correctRoute as Handler, { id: ids[name], body: JSON.stringify({ title: "A new title" }) });
      expect(reply.status).toBe(500);
      expect(await reply.json()).toEqual({ error: "server_error", message: "Your changes could not be saved. Try again." });
      expect(await stored(ids[name])).toBe(before);
    }
    const lines = logged.filter((line) => line.includes('"event":"correct"')).map((line) => JSON.parse(line));
    expect(lines.map((line) => line.outcome)).toEqual(COPIED.map(() => "unreadable"));
  });

  it("still shows B its own item whole, so the test above cannot pass on an empty database", async () => {
    expect(by(await homeRows(b), bItem)).toMatchObject({ title: MARKERS.ownerTitle, site: "marker-b-url.example", unreadable: false });
    expect(await pageItem(b, bItem)).toMatchObject({ title: MARKERS.ownerTitle, url: MARKERS.url, note: MARKERS.note, summary: MARKERS.summary, tags: ["marker-b-tag", "marker-b-added"], text: { start: MARKERS.text, more: false } });
    expect(by(await exportRows(b), bItem)).toMatchObject({ unreadable: false, note: MARKERS.note, description: { title: MARKERS.title } });
    // And A's own copies hold B's sealed bytes, so the fixed state above is about the binding.
    const [{ same }] = await sql<{ same: boolean }[]>`
      select (select user_note_sealed from public.items where id = ${ids.copiedNote}) = (select user_note_sealed from public.items where id = ${bItem}) as same`;
    expect(same).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------

describe("the log of reads that meet sealed values (USE-136)", () => {
  it("holds no saved text, no sealed bytes and no key in any line, through every read and every way a value fails", async () => {
    process.env.AI_EMBED_PROVIDER = "fake";
    await homeRows(a);
    await listRows(a);
    for (const query of ["velvet hinge", "copied marker", "quokka lantern"]) await search(a, query);
    for (const name of [...UNREADABLE_NOTES, "sealedLink", "sealedNote", "sealedOwned", ...COPIED]) {
      await pageItem(a, ids[name]);
      await detailOf(a, ids[name]);
      await textOf(a, ids[name]);
    }
    await exportRows(a);
    await withMainKey({}, () => homeRows(a));
    const lines = contentLines();
    expect(new Set(lines.map((line) => line.code))).toEqual(new Set(["unreadable", "content_key"]));
    for (const line of lines) expect(Object.keys(line)).toEqual(["source", "event", "itemId", "code"]);

    // What must never be written: every sealed value of A's and B's, the
    // account keys and the main key, each in every form it could take, and
    // the saved texts themselves.
    const items = await sql<{ value: Buffer }[]>`
      select unnest(array[source_url_sealed, final_url_sealed, user_note_sealed]) as value from public.items where user_id in (${a.id}, ${b.id})`;
    const content = await sql<{ value: Buffer }[]>`
      select unnest(array[title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed]) as value
        from public.item_content where user_id in (${a.id}, ${b.id})`;
    const sealed = [...items, ...content].map((row) => row.value).filter((value): value is Buffer => value !== null);
    expect(sealed.length).toBeGreaterThan(40);
    const forms = (bytes: Buffer) => [bytes.toString("hex"), bytes.toString("base64"), bytes.toString("base64url")];
    const mainKey = process.env.CONTENT_KEY!.trim();
    const needles = [
      ...sealed.flatMap((value) => forms(value).map((form) => form.slice(0, 40))),
      ...forms(a.key.key),
      ...forms(b.key.key),
      mainKey,
      ...forms(Buffer.from(mainKey.slice(3), "base64url")),
      LINK.url,
      LINK.note,
      LINK.title,
      LINK.summary,
      LINK.text,
      NOTE.note,
      NOTE.title,
      OWNED.ownerTitle,
      "marker-b",
    ];
    expect(logged.length).toBeGreaterThan(lines.length);
    for (const line of logged) {
      for (const needle of needles) expect(line.includes(needle), `a line holds ${needle.slice(0, 8)}…`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// The Data API
// ---------------------------------------------------------------------------

const ITEMS_SEALED = ["source_url_sealed", "final_url_sealed", "user_note_sealed"];
const CONTENT_SEALED = ["title_sealed", "summary_sealed", "item_type_sealed", "tags_sealed", "extracted_text_sealed", "owner_title_sealed", "owner_tags_added_sealed", "owner_tags_removed_sealed"];

describe("the sealed columns through the Data API (USE-136)", () => {
  it("are read by their own account, in the database's hex form, and by no other", async () => {
    const own = await a.client.from("items").select(`id, ${ITEMS_SEALED.join(", ")}`).eq("id", ids.sealedLink);
    expect(own.error).toBeNull();
    for (const column of ITEMS_SEALED) expect((own.data?.[0] as unknown as Record<string, string>)[column], column).toMatch(/^\\x01[0-9a-f]{56,}$/);
    const ownContent = await a.client.from("item_content").select(CONTENT_SEALED.join(", ")).eq("item_id", ids.sealedLink);
    expect((ownContent.data?.[0] as unknown as Record<string, string>).title_sealed).toMatch(/^\\x01/);
    // B's: no row at all, the same as for an item that does not exist.
    expect(await a.client.from("items").select(`id, ${ITEMS_SEALED.join(", ")}`).eq("id", bItem)).toMatchObject({ error: null, data: [] });
    expect(await a.client.from("item_content").select(CONTENT_SEALED.join(", ")).eq("item_id", bItem)).toMatchObject({ error: null, data: [] });
  });

  // Since USE-137, part 2, a new item's sealed link and note are the app's
  // own saves, made with the session (tests/db/sealed-columns.test.ts).
  it("are changed by no signed-in user, not even in their own rows, and a final link not even inserted", async () => {
    const before = await stored(ids.plainNote);
    const value = asBytea(sealContent(a.key, "items.user_note", ids.plainNote, "x"));
    for (const column of ITEMS_SEALED) {
      expect((await a.client.from("items").update({ [column]: value }).eq("id", ids.plainNote)).error?.code, `update ${column}`).toBe("42501");
    }
    expect((await a.client.from("items").insert({ id: randomUUID(), kind: "link", source_url: "https://example.com/", skip_ai: true, final_url_sealed: value })).error?.code).toBe("42501");
    for (const column of CONTENT_SEALED) {
      expect((await a.client.from("item_content").update({ [column]: value }).eq("item_id", ids.plainNote)).error?.code, `update ${column}`).toBe("42501");
    }
    expect(await stored(ids.plainNote)).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Keys that can't be had
// ---------------------------------------------------------------------------

describe("an account key that can't be had shows the state on sealed items only (USE-136)", () => {
  it("with the main key refused: each sealed item shows the state, code content_key, and plain ones show", async () => {
    await withMainKey({}, async () => {
      const rows = await homeRows(a);
      expectUnreadableRow(by(rows, ids.sealedNote));
      expectUnreadableRow(by(rows, ids.sealedLink));
      expect(by(rows, ids.plainNote)).toMatchObject({ title: NOTE.title, unreadable: false });
      expectUnreadableDetail(await pageItem(a, ids.sealedNote));
      expect(await pageItem(a, ids.plainNote)).toMatchObject({ note: NOTE.note, unreadable: false });
      const records = await exportRows(a);
      expectUnreadableRecord(by(records, ids.sealedNote));
      expect(by(records, ids.plainNote).unreadable).toBe(false);
    });
    const codes = new Set(contentLines().map((line) => line.code));
    expect([...codes]).toEqual(["content_key"]);
    // The operator's own line, written once for the process (src/lib/crypto/errors.test.ts), names the fault and nothing else.
    for (const line of logged.filter((written) => written.includes("content_key refused"))) {
      expect(line).toBe('content_key refused: missing. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected (README, "The content key").');
    }
  });

  it("with no key row: the state, code account_key, and plain items show; nothing makes a key", async () => {
    const lost = await account("lost", { keyed: false });
    const sealed = await plant(lost, { ...NOTE }, "all");
    const plain = await plant(lost, { ...NOTE });
    expectUnreadableRow(by(await homeRows(lost), sealed));
    expect(by(await homeRows(lost), plain)).toMatchObject({ title: NOTE.title, unreadable: false });
    expectUnreadableDetail(await pageItem(lost, sealed));
    expectUnreadableRecord(by(await exportRows(lost), sealed));
    expect(new Set(contentLines().map((line) => line.code))).toEqual(new Set(["account_key"]));
    expect(await keyRowCount(lost.id)).toBe(0);
  });

  it("with B's wrapped key planted in an account's key row: the state, code account_key, and nobody sees B's content", async () => {
    const planted = await account("planted", { keyed: false });
    const [row] = await sql<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${b.id}`;
    await plantKeyRow(planted.id, { kekId: row.kek_id, wrapped: row.wrapped });
    // A value sealed with B's key for B, copied in, and one sealed with the account's own key.
    const copied = await plant(planted, { ...NOTE });
    await sql`update public.items set user_note = null, user_note_sealed = (select user_note_sealed from public.items where id = ${bItem}) where id = ${copied}`;
    const own = await plant(planted, { ...NOTE }, "all");
    const plain = await plant(planted, { ...NOTE });
    const rows = await homeRows(planted);
    expectUnreadableRow(by(rows, copied));
    expectUnreadableRow(by(rows, own));
    expect(by(rows, plain)).toMatchObject({ title: NOTE.title, unreadable: false });
    const page = await pageItem(planted, copied);
    expectUnreadableDetail(page);
    expect(JSON.stringify([rows, page, await exportRows(planted)])).not.toContain("marker-b");
    expect(new Set(contentLines().map((line) => line.code))).toEqual(new Set(["account_key"]));
  });
});

describe("the account's key is read once per request, however many sealed items it opens (USE-136)", () => {
  // `keyed`: whether the account has a key row. Without one the answer is
  // "no key", which must be kept too, not asked for again at the next row.
  it.each([
    ["sealed items that open", true],
    ["sealed items of an account with no key", false],
  ])("on home, in \"Show more\", in search, on the item page and in the export: %s", async (_what, keyed) => {
    process.env.AI_EMBED_PROVIDER = "fake";
    const owner = await account("once", { keyed });
    const sealed = [];
    for (let n = 0; n < 4; n += 1) sealed.push(await plant(owner, { ...(n % 2 ? LINK : NOTE), meaning: "tundra kettle" }, "all"));
    let asked: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return realFetch(input, init);
    });
    const keyReads = () => asked.filter((url) => url.includes("/rest/v1/account_keys")).length;
    const { asOf } = await exportPlan(owner);
    expect(keyReads()).toBe(0);
    const reads: [string, () => Promise<{ id: string; unreadable: boolean }[]>][] = [
      ["home", () => homeRows(owner)],
      ["Show more", () => listRows(owner)],
      ["search", () => search(owner, "tundra kettle")],
      ["the export's items page", async () => (await okJson(await send(owner, "GET", `/api/export/items?asOf=${encodeURIComponent(asOf)}`, exportItemsRoute as Handler))).body.items],
    ];
    for (const [read, rowsOf] of reads) {
      asked = [];
      const rows = await rowsOf();
      // All four sealed rows were in the one reply, so once is once for all
      // of them. A search needs the key before it can look (USE-137).
      expect(rows.map((row) => row.id).sort(), read).toEqual(read === "search" && !keyed ? [] : [...sealed].sort());
      if (rows.length === 0) {
        expect(keyReads(), read).toBe(1);
        continue;
      }
      expect(new Set(rows.map((row) => row.unreadable)), read).toEqual(new Set([!keyed]));
      expect(keyReads(), read).toBe(1);
    }
    for (const read of [pageItem, detailOf]) {
      asked = [];
      expect((await read(owner, sealed[0])).unreadable).toBe(!keyed);
      expect(keyReads(), read.name).toBe(1);
    }
  });
});

describe("reads of plain items make no key and ask for none (USE-136)", () => {
  it("home, the item page and the export work as before with no key row and no main key, and never reach account_keys", async () => {
    const plain = await account("plain", { keyed: false });
    const note = await plant(plain, { ...NOTE, note: "A plain note about a heron" });
    const link = await plant(plain, { ...LINK });
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return realFetch(input, init);
    });
    const readAll = async () => {
      const rows = await homeRows(plain);
      expect(by(rows, note)).toMatchObject({ title: NOTE.title, unreadable: false });
      expect(by(rows, link)).toMatchObject({ title: LINK.title, site: "example.com", unreadable: false });
      expect((await listRows(plain)).map((row) => row.unreadable)).toEqual([false, false]);
      expect(await pageItem(plain, link)).toMatchObject({ url: LINK.url, summary: LINK.summary, unreadable: false });
      expect(await detailOf(plain, note)).toMatchObject({ note: "A plain note about a heron", unreadable: false });
      expect(await textOf(plain, link)).toBe(LINK.text);
      expect((await exportRows(plain)).map((row) => row.unreadable)).toEqual([false, false]);
    };
    // With the main key set, a read that asked for the key would reach the table.
    await readAll();
    // With none, a preview's case, the reads are the same.
    await withMainKey({}, readAll);
    // The reads did reach the Data API, so the spy saw them.
    expect(asked.some((url) => url.includes("/rest/v1/items"))).toBe(true);
    expect(asked.filter((url) => url.includes("account_keys"))).toEqual([]);
    expect(await keyRowCount(plain.id)).toBe(0);
    expect(contentLines()).toEqual([]);
  });
});

// Since USE-137 a search looks for fingerprints made with the account's key.
describe("a search without the account's key (USE-137)", () => {
  it("finds nothing for an account that has none, and makes none", async () => {
    const plain = await account("no-key", { keyed: false });
    await plant(plain, { ...NOTE, note: "A plain note about a heron" });
    expect(await search(plain, "heron")).toEqual([]);
    expect(await keyRowCount(plain.id)).toBe(0);
  });

  it("fails, and asks the database for no items, with a refused main key or a key that won't open", async () => {
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(input instanceof Request ? input.url : String(input));
      return realFetch(input, init);
    });
    const failed = async (user: Account) => {
      const reply = await send(user, "POST", "/api/search", searchRoute as Handler, { body: JSON.stringify({ q: "pelican" }) });
      expect(reply.status).toBe(500);
      expect(await reply.json()).toEqual({ error: "server_error", message: "The search could not be run. Try again." });
    };
    await withMainKey({}, () => failed(a));
    const planted = await account("planted-search", { keyed: false });
    const [row] = await sql<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${b.id}`;
    await plantKeyRow(planted.id, { kekId: row.kek_id, wrapped: row.wrapped });
    await failed(planted);
    expect(asked.filter((url) => url.includes("search_"))).toEqual([]);
    expect(logged.join("\n")).not.toContain("pelican");
    // With its key, the same search finds the same account's items.
    expect((await search(a, "pelican")).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Corrections and delete
// ---------------------------------------------------------------------------

describe("correcting an item that holds a sealed value (USE-137)", () => {
  it("is saved, sealed, and shown as the page shows it", async () => {
    const id = await plant(a, { ...NOTE, ...OWNED }, "all");
    const reply = await okJson(await send(a, "PATCH", `/api/items/${id}`, correctRoute as Handler, { id, body: JSON.stringify({ tagsAdded: ["new"], tagsRemoved: ["mine"] }) }));
    expect(reply.body).toMatchObject({ result: "saved", item: { id, title: OWNED.ownerTitle, tags: ["new"], summary: NOTE.summary, unreadable: false } });
    const [row] = await sql`select owner_title, owner_tags_added, owner_tags_removed, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed from public.item_content where item_id = ${id}`;
    expect([row.owner_title, row.owner_tags_added, row.owner_tags_removed]).toEqual([null, null, null]);
    const opened = (column: string, value: Buffer) => openContent(a.key, `item_content.${column}`, id, value).toString("utf8");
    expect(opened("owner_title", row.owner_title_sealed)).toBe(OWNED.ownerTitle);
    expect(JSON.parse(opened("owner_tags_added", row.owner_tags_added_sealed))).toEqual(["new"]);
    expect(JSON.parse(opened("owner_tags_removed", row.owner_tags_removed_sealed))).toEqual(["mine", "made-up"]);
    await sql`delete from public.items where id = ${id}`;
  });

  it("is refused when a value won't open, with nothing written", async () => {
    const before = await stored(ids.changedByte);
    const reply = await send(a, "PATCH", `/api/items/${ids.changedByte}`, correctRoute as Handler, { id: ids.changedByte, body: JSON.stringify({ tagsAdded: ["new"] }) });
    expect(reply.status).toBe(500);
    expect(await stored(ids.changedByte)).toBe(before);
    const outcomes = logged.filter((line) => line.includes('"event":"correct"')).map((line) => JSON.parse(line).outcome);
    expect(outcomes).toEqual(["unreadable"]);
  });

  it("still corrects a plain item, and answers with it as the page shows it", async () => {
    const reply = await okJson(await send(a, "PATCH", `/api/items/${ids.toCorrect}`, correctRoute as Handler, { id: ids.toCorrect, body: JSON.stringify({ title: "A corrected title" }) }));
    expect(reply.body).toMatchObject({ result: "saved", item: { id: ids.toCorrect, title: "A corrected title", titleChanged: true, unreadable: false } });
  });
});

describe("deleting an item that can't be read (USE-136)", () => {
  it("works: the item is gone and its tombstone kept", async () => {
    const reply = await okJson(await send(a, "DELETE", `/api/items/${ids.toDelete}`, deleteRoute as Handler, { id: ids.toDelete, body: "{}" }));
    expect(reply.body).toEqual({ result: "deleted", owner: a.id });
    const [{ items, tombstones }] = await sql<{ items: number; tombstones: number }[]>`
      select (select count(*)::int from public.items where id = ${ids.toDelete}) as items,
             (select count(*)::int from public.item_deletions where item_id = ${ids.toDelete}) as tombstones`;
    expect({ items, tombstones }).toEqual({ items: 0, tombstones: 1 });
    // Deleting opened nothing.
    expect(contentLines()).toEqual([]);
  });
});
