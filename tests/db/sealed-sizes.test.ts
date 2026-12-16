import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";
import { ITEMS_PAGE_BYTES, ITEMS_PAGE_ROWS } from "@/lib/export/limits";
import { EXPORT_COLUMNS } from "@/lib/export/record";

import { madeUpAccountKey, scrambleVector, sealContent, sealTags, wrapAccountKey, type TestAccountKey } from "../sealed";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createAccount, deleteAccount, type TestUser } from "./helpers";

// How large the reads of sealed content get (USE-136). The Data API sends a
// bytea as hex, twice its bytes, and the database can no longer cut a sealed
// note for a search row. So the worst export items page (51 rows, every
// column at its cap in four-byte characters) and the worst search (51 notes
// of 10,000 four-byte characters) are planted and read through the real
// routes, and timed. The export page is timed against the same rows read
// straight from the Data API, unopened, in turns in the same run, not against
// the clock alone: since USE-143 no row can be stored readable to compare
// with. The pull request records the times. Values are made-up text sealed
// with a made-up key.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
delete process.env.SUPABASE_SECRET_KEY;

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { GET: planRoute } = await import("@/app/api/export/route");
const { GET: exportItemsRoute } = await import("@/app/api/export/items/route");
const { POST: searchRoute } = await import("@/app/api/search/route");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ROWS = ITEMS_PAGE_ROWS + 1;
// A four-byte character (U+1F600), and one JSON writes as a six-byte escape.
const WIDE = "\u{1F600}";
const ESCAPED = "\u0001";

type Account = { id: string; session: SessionUser; key: TestAccountKey };
let sealedAccount: Account;
let notesAccount: Account;

async function account(name: string): Promise<Account> {
  const id = await createAccount(`sealed-sizes-${name}-${randomUUID()}@example.com`);
  const key = madeUpAccountKey(id);
  const wrapped = wrapAccountKey(key);
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${id}, ${wrapped.kekId}, ${wrapped.wrapped})`;
  return { id, session: await signIn({ id } as TestUser), key };
}

/** Every content field of a link at its cap: the most each column holds. */
function biggest() {
  return {
    url: `https://example.com/${WIDE.repeat(2048 - 20)}`,
    finalUrl: `https://example.com/${"x".repeat(2048 - 20)}`,
    note: WIDE.repeat(10_000),
    title: WIDE.repeat(500),
    summary: WIDE.repeat(4000),
    type: WIDE.repeat(50),
    tags: Array.from({ length: 20 }, () => ESCAPED.repeat(40)),
    text: WIDE.repeat(200_000),
    ownerTitle: WIDE.repeat(200),
    added: Array.from({ length: 20 }, (_, n) => `${"ß".repeat(38)}${String(n).padStart(2, "0")}`),
    removed: Array.from({ length: 40 }, () => ESCAPED.repeat(40)),
  };
}

/** One link of `owner`'s with every field at its cap, sealed, described and corrected; no job queued. */
async function plantBiggest(owner: Account) {
  const id = randomUUID();
  const value = biggest();
  const text = (field: string, plain: string) => ({ [`${field.split(".")[1]}_sealed`]: sealContent(owner.key, field, id, plain) });
  const list = (field: string, plain: string[]) => ({ [`${field.split(".")[1]}_sealed`]: sealTags(owner.key, field, id, plain) });
  const items = { id, user_id: owner.id, kind: "link", skip_ai: true, ...text("items.source_url", value.url), ...text("items.final_url", value.finalUrl), ...text("items.user_note", value.note) };
  const content = {
    item_id: id,
    user_id: owner.id,
    model: "fake/describe-v1",
    owner_changed_at: new Date(),
    ...text("item_content.title", value.title),
    ...text("item_content.summary", value.summary),
    ...text("item_content.item_type", value.type),
    ...list("item_content.tags", value.tags),
    ...text("item_content.extracted_text", value.text),
    ...text("item_content.owner_title", value.ownerTitle),
    ...list("item_content.owner_tags_added", value.added),
    ...list("item_content.owner_tags_removed", value.removed),
  };
  await sql.begin(async (tx) => {
    await tx`insert into public.items ${tx(items)}`;
    await tx`update public.items set skip_ai = false, status = 'ready' where id = ${id}`;
    await tx`insert into public.item_content ${tx(content)}`;
  });
}

async function send(user: Account, method: string, path: string, handler: (request: NextRequest) => Promise<Response>, body?: string): Promise<Response> {
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id, cookie: cookieHeader(user.session.jar) });
  if (method !== "GET") {
    headers.set("origin", SITE);
    headers.set("content-type", "application/json");
  }
  const request = new NextRequest(`${SITE}${path}`, { method, headers, body });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar(user.session.jar, () => handler(request), Object.fromEntries(headers));
}

/** When `user`'s export starts, from its plan. */
async function exportStart(user: Account): Promise<string> {
  const plan = await send(user, "GET", "/api/export", planRoute);
  expect(plan.status).toBe(200);
  return (await plan.json()).asOf;
}

/** The same rows as `user`'s first export items page, read straight from the Data API and not opened: how long it took, and the reply. */
async function readRawRows(user: Account): Promise<{ ms: number; reply: string }> {
  const started = performance.now();
  const { data, error } = await admin.from("items").select(EXPORT_COLUMNS).eq("user_id", user.id).order("created_at").order("id").limit(ROWS);
  const reply = JSON.stringify(data);
  const ms = performance.now() - started;
  expect(error).toBeNull();
  expect(data).toHaveLength(ROWS);
  return { ms, reply };
}

/** One read of `user`'s first export items page: how long it took, and the reply. */
async function readFirstPage(user: Account, asOf: string): Promise<{ ms: number; reply: string }> {
  const started = performance.now();
  const response = await send(user, "GET", `/api/export/items?asOf=${encodeURIComponent(asOf)}`, exportItemsRoute);
  const reply = await response.text();
  const ms = performance.now() - started;
  expect(response.status).toBe(200);
  return { ms, reply };
}

// The sealed page may take at most this many times as long as reading the
// same rows from the Data API without opening them, in turns with it in the
// same run. The plan's bound for the local stack, 2.5 s before
// ITEMS_PAGE_ROWS comes down, was set when the readable page took about 0.5 s
// on a quiet machine: five times. Until USE-143 the comparison was with the
// same page stored readable, which can no longer be stored; the rows read
// unopened carry the same hex the page reads. Measured so, a busy machine
// slows both alike and fails neither (USE-158), while a sealed read made slow
// by the code still fails.
const SEALED_PAGE_FACTOR = 5;

beforeAll(async () => {
  [sealedAccount, notesAccount] = await Promise.all([account("sealed"), account("notes")]);
  for (let n = 0; n < ROWS; n += 1) await plantBiggest(sealedAccount);
  for (let n = 0; n < ROWS; n += 1) {
    const id = randomUUID();
    await sql.begin(async (tx) => {
      await tx`insert into public.items (id, user_id, kind, skip_ai, user_note_sealed) values (${id}, ${notesAccount.id}, 'note', true, ${sealContent(notesAccount.key, "items.user_note", id, WIDE.repeat(10_000))})`;
      await tx`insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
               values (${id}, ${notesAccount.id}, 'fake/embed-v2', 64, ${`[${scrambleVector(notesAccount.key, fakeEmbedding("lighthouse keeper")).join(",")}]`}::extensions.vector)`;
    });
  }
}, 300_000);

afterAll(async () => {
  for (const user of [sealedAccount, notesAccount]) if (user) await deleteAccount(user.id);
  await sql.end();
});

describe("the largest reads of sealed content (USE-136)", () => {
  it(
    "an export items page of 51 rows at every column's cap opens in time, and its reply stays under the host's limit",
    async () => {
      const start = await exportStart(sealedAccount);
      const times = { raw: [] as number[], sealed: [] as number[] };
      const replies = { raw: "", sealed: "" };
      // In turns, so that a busy moment falls on both alike.
      for (let round = 0; round < 3; round += 1) {
        for (const form of ["raw", "sealed"] as const) {
          const read = form === "raw" ? await readRawRows(sealedAccount) : await readFirstPage(sealedAccount, start);
          times[form].push(read.ms);
          replies[form] = read.reply;
        }
      }
      const measured = (form: "raw" | "sealed") => ({
        fastest: Math.min(...times[form]),
        slowest: Math.max(...times[form]),
        bytes: Buffer.byteLength(replies[form]),
        body: JSON.parse(replies[form]),
      });
      const raw = measured("raw");
      const sealed = measured("sealed");
      const [{ hex }] = await sql<{ hex: number }[]>`
        select sum(2 * (coalesce(octet_length(i.source_url_sealed), 0) + coalesce(octet_length(i.final_url_sealed), 0) + coalesce(octet_length(i.user_note_sealed), 0)
          + coalesce(octet_length(c.title_sealed), 0) + coalesce(octet_length(c.summary_sealed), 0) + coalesce(octet_length(c.item_type_sealed), 0) + coalesce(octet_length(c.tags_sealed), 0)
          + coalesce(octet_length(c.extracted_text_sealed), 0) + coalesce(octet_length(c.owner_title_sealed), 0) + coalesce(octet_length(c.owner_tags_added_sealed), 0)
          + coalesce(octet_length(c.owner_tags_removed_sealed), 0)))::bigint as hex
        from public.items i join public.item_content c on c.item_id = i.id where i.user_id = ${sealedAccount.id}`;
      // Straight to the run's output, as search-route.test.ts does, so a passing run records it too.
      process.stdout.write(
        `${JSON.stringify({
          measured: "export items page",
          rows: ROWS,
          unopened: { fastestMs: Math.round(raw.fastest), slowestMs: Math.round(raw.slowest), replyBytes: raw.bytes },
          sealed: { fastestMs: Math.round(sealed.fastest), slowestMs: Math.round(sealed.slowest), replyBytes: sealed.bytes, hexReadBytes: Number(hex) },
          times: Number((sealed.fastest / raw.fastest).toFixed(2)),
        })}\n`,
      );
      // Every row of the page opened, to what was sealed. The page holds as
      // many rows as fit its byte limit, so a few of these.
      expect(sealed.body.items.length).toBeGreaterThan(0);
      expect(sealed.body.items.every((item: { unreadable: boolean }) => item.unreadable === false)).toBe(true);
      expect(sealed.body.items[0]).toMatchObject({ note: biggest().note, description: { title: biggest().title }, edited: { title: biggest().ownerTitle } });
      expect(sealed.bytes).toBeLessThan(4_500_000);
      expect(sealed.bytes).toBeGreaterThan(ITEMS_PAGE_BYTES * 0.5);
      // The plan's bound, against the same rows read unopened in this run: over it, ITEMS_PAGE_ROWS comes down.
      expect(sealed.fastest).toBeLessThan(SEALED_PAGE_FACTOR * raw.fastest);
    },
    120_000,
  );

  it(
    "a search of 51 notes of 10,000 four-byte characters, each sent whole, answers within the search's bound",
    async () => {
      process.env.AI_EMBED_PROVIDER = "fake";
      try {
        const times: number[] = [];
        let count = 0;
        for (let round = 0; round < 3; round += 1) {
          const started = performance.now();
          const response = await send(notesAccount, "POST", "/api/search", searchRoute, JSON.stringify({ q: "lighthouse keeper" }));
          const body = await response.json();
          times.push(performance.now() - started);
          expect(response.status).toBe(200);
          count = body.items.length;
          expect(body.items.every((item: { unreadable: boolean; title: string }) => !item.unreadable && item.title.length > 0)).toBe(true);
        }
        process.stdout.write(`${JSON.stringify({ measured: "search of sealed notes", rows: count, slowestMs: Math.round(Math.max(...times)) })}\n`);
        expect(count).toBe(50);
        expect(Math.max(...times)).toBeLessThan(1000);
      } finally {
        delete process.env.AI_EMBED_PROVIDER;
      }
    },
    60_000,
  );
});
