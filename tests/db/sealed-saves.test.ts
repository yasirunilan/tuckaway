import { randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from "vitest";

import { authenticate } from "@/lib/capture/authenticate";
import { sessionContext } from "@/lib/capture/context";
import { handleCapture, handleUpload, type CaptureDeps } from "@/lib/capture/handlers";
import { createCaptureLogger } from "@/lib/capture/log";
import { openTokenContext } from "@/lib/capture/token-context";
import { readItemsPage } from "@/lib/export/read";
import { loadItem, openItem, toItemDetail } from "@/lib/items/detail";
import { listItems } from "@/lib/items/list";
import { isUnreadable, readKeyOnce } from "@/lib/items/sealed-read";
import { TOKENIZER_VERSION } from "@/lib/search/words";
import { generateToken, hashToken } from "@/lib/tokens/format";
import { makePng } from "@/lib/worker/enrichers/image-samples";

import { openContent } from "../sealed";
import { admin } from "./helpers";
import { accountKeyOf, foundByWords, openedItem, readableColumnsOf } from "./opened";
import { createSearchUser, deleteSearchUser, type SearchUser } from "./search-helpers";

// Links and notes stored sealed on every way of saving (USE-137, part 2,
// threats 217 and 223): the capture endpoints' own handlers, as a signed-in
// session and as a capture token, against the local database and storage.
// What the worker makes of such an item is in sealed-descriptions.test.ts,
// and the routes behind the proxy in capture.test.ts and
// token-capture.test.ts. The add button and the Android share send the
// session's requests. Every account and text is made up.

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

type Account = SearchUser & { token: string; tokenHash: string };
type Via = "session" | "token";

let a: Account;
let b: Account;
let lines: string[];

async function account(name: string): Promise<Account> {
  const user = await createSearchUser(name);
  const token = generateToken();
  const tokenHash = hashToken(token);
  const { error } = await admin.rpc("create_capture_token", { p_user_id: user.id, p_token_hash: tokenHash, p_label: "phone" });
  if (error) throw new Error(`token: ${error.message}`);
  // Its content key, made as its first save would make it.
  await sessionContext(user.id, user.client).accountKey();
  return { ...user, token, tokenHash };
}

beforeEach(async () => {
  lines = [];
  [a, b] = await Promise.all([account("saves-alice"), account("saves-bob")]);
});

afterEach(async () => {
  // Deleting an account takes its items, their jobs and its files with it.
  await Promise.all([deleteSearchUser(a), deleteSearchUser(b)]);
});

afterAll(async () => {
  await sql.end();
});

// ---------------------------------------------------------------------------
// Saving and reading
// ---------------------------------------------------------------------------

type Call = { name: string; args?: Record<string, unknown> };

/** The client, with every table and function it is asked for recorded. */
function watched(client: SupabaseClient, calls: Call[]): SupabaseClient {
  return new Proxy(client, {
    get(target, name) {
      if (name === "rpc") {
        return (fn: string, args?: Record<string, unknown>) => {
          calls.push({ name: fn, args });
          return target.rpc(fn, args);
        };
      }
      if (name === "from") {
        return (table: string) => {
          calls.push({ name: `from ${table}` });
          return target.from(table);
        };
      }
      return Reflect.get(target, name, target);
    },
  });
}

const HOST = "tuckaway.example";

/** A request of the account's to one of the two endpoints, and what they asked of the database for it. */
async function send(user: Account, via: Via, path: "capture" | "capture/upload", body: BodyInit, contentType: string, query = "") {
  const calls: Call[] = [];
  const headers = new Headers({ host: HOST, "content-type": contentType });
  if (via === "token") headers.set("authorization", `Bearer ${user.token}`);
  else headers.set("origin", `https://${HOST}`);
  const deps: CaptureDeps = {
    authenticate: (request) =>
      authenticate(request, {
        session: async () => sessionContext(user.id, watched(user.client, calls)),
        token: (hash) => openTokenContext(hash, { client: watched(admin, calls), dailyCap: 1_000, requestLimit: { perMinute: 9_999_999, perDay: 9_999_999 } }),
      }),
    log: createCaptureLogger((line) => lines.push(line)),
    now: Date.now,
  };
  const request = new Request(`https://${HOST}/api/${path}${query}`, { method: "POST", headers, body });
  const response = await (path === "capture" ? handleCapture : handleUpload)(request, deps);
  return { status: response.status, body: (await response.json()) as { id?: string; error?: string }, calls };
}

const capture = (user: Account, via: Via, body: unknown) => send(user, via, "capture", JSON.stringify(body), "application/json");
const upload = (user: Account, via: Via, id: string) => send(user, via, "capture/upload", makePng({ seed: randomBytes(24) }) as BodyInit, "image/png", `?id=${id}`);

type Way = { via: Via; kind: "note" | "link" | "image"; note?: string; url?: string; imported?: true };

/** Save one item the way `way` says, and the calls its save made. */
async function save(user: Account, { via, imported, ...item }: Way, skipAi?: true): Promise<{ id: string; calls: Call[] }> {
  const id = randomUUID();
  const body: Record<string, unknown> = { id, ...item };
  if (skipAi && !imported) body.skipAi = true;
  if (item.kind === "image") {
    body.contentType = "image/png";
    expect((await upload(user, via, id)).status).toBe(201);
  }
  if (imported) {
    body.importId = randomUUID();
    const made = await user.client.from("imports").insert({ id: body.importId as string, skip_ai: skipAi === true });
    if (made.error) throw new Error(`import: ${made.error.message}`);
  }
  const { status, body: reply, calls } = await capture(user, via, body);
  expect([status, reply.id]).toEqual([201, id]);
  return { id, calls };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as the database API types every row
async function rowOf(id: string): Promise<Record<string, any>> {
  const { data, error } = await admin.from("items").select("*").eq("id", id).single();
  if (error) throw new Error(`item: ${error.message}`);
  return data;
}

const keyRow = async (user: Account) => JSON.stringify(await sql`select kek_id, encode(wrapped, 'hex') as wrapped, created_at from public.account_keys where user_id = ${user.id}`);
const itemCount = async (user: Account) => (await sql`select count(*)::int as n from public.items where user_id = ${user.id}`)[0].n as number;
const filesOf = async (user: Account) => (await admin.storage.from("items").list(user.id)).data!.map((file) => file.name);

const reasonsFor = async (user: Account, word: string) => (await foundByWords(user, word)).map((row) => ({ id: row.id, in: row.match.in }));

/** The item page's item, read with the account's own session. */
async function pageOf(user: Account, id: string) {
  const row = await loadItem(user.client, user.id, id);
  if (!row) return null;
  const opened = await openItem(row, readKeyOnce(user.client, user.id), () => {});
  return isUnreadable(opened) ? opened.unreadable : toItemDetail(opened, user.id);
}

// ---------------------------------------------------------------------------
// Every way of saving
// ---------------------------------------------------------------------------

const NOTE = "Zanzibar lantern\nfestival";
const URL_ = "https://orchard.example/tamarind?x=1";

const WAYS: [string, Way][] = [
  ["a note, in the app", { via: "session", kind: "note", note: NOTE }],
  ["a link, in the app", { via: "session", kind: "link", url: URL_ }],
  ["a link with a note, in the app", { via: "session", kind: "link", url: URL_, note: NOTE }],
  ["an image with a note, in the app", { via: "session", kind: "image", note: NOTE }],
  ["an image of an import", { via: "session", kind: "image", imported: true }],
  ["a note, with a token", { via: "token", kind: "note", note: NOTE }],
  ["a link, with a token", { via: "token", kind: "link", url: URL_ }],
  ["a link with a note, with a token", { via: "token", kind: "link", url: URL_, note: NOTE }],
  ["an image with a note, with a token", { via: "token", kind: "image", note: NOTE }],
];

describe("every way of saving", () => {
  it.each(WAYS)("%s: stored sealed only, found by its words at once, and shown exactly", async (_name, way) => {
    const saved = { analyzed: (await save(a, way)).id, quiet: (await save(a, way, true)).id };
    const both = new Set(Object.values(saved));
    expect([await rowOf(saved.analyzed), await rowOf(saved.quiet)].map((row) => [row.status, row.skip_ai])).toEqual([["pending", false], ["ready", true]]);

    for (const id of both) {
      const row = await rowOf(id);
      expect(await readableColumnsOf(id)).toEqual([]);
      for (const [column, value] of [["source_url_sealed", way.url], ["user_note_sealed", way.note]] as const) {
        if (value === undefined) expect(row[column], column).toBeNull();
        else expect(row[column], column).toMatch(/^\\x01[0-9a-f]{56,}$/);
      }
      // Nothing the database holds of it says what was saved.
      expect(JSON.stringify(row)).not.toMatch(/zanzibar|lantern|orchard|tamarind/i);
      expect(row.words_version).toBe(TOKENIZER_VERSION);
      if (way.note || way.url) expect(row.own_words.length).toBeGreaterThan(0);
      else expect(row.own_words).toEqual([]);
      // Opened with the account's own key, bound to this item and each field.
      expect(await openedItem(id)).toMatchObject({ user_id: a.id, source_url: way.url ?? null, user_note: way.note ?? null, final_url: null });
    }

    // No worker has run.
    const reasons = new Map<string, string>();
    if (way.note) for (const word of ["zanzibar", "lanterns", "festival", "zanz"]) reasons.set(word, "note");
    if (way.url) for (const word of ["orchard", "tamarind"]) reasons.set(word, "link");
    for (const [word, reason] of reasons) {
      const rows = await reasonsFor(a, word);
      expect(new Set(rows.map((row) => row.id)), word).toEqual(both);
      for (const row of rows) expect(row.in, word).toEqual([reason]);
      expect(await reasonsFor(b, word), word).toEqual([]);
    }

    const home = await listItems(a.client, a.id, null, 50);
    const title = way.kind === "note" ? "Zanzibar lantern festival" : way.kind === "link" ? "orchard.example/tamarind?x=1" : "Image";
    // An import's images waiting to be read are not listed yet.
    const listed = home.items.filter((row) => both.has(row.id));
    expect(listed.length).toBe(way.imported ? 1 : 2);
    for (const row of listed) expect([row.title, row.site, row.unreadable]).toEqual([title, way.url ? "orchard.example" : null, false]);
    const exported = await readItemsPage(a.client, a.id, new Date(Date.now() + 60_000).toISOString(), null);
    for (const id of both) {
      expect(await pageOf(a, id)).toMatchObject({ url: way.url ?? null, note: way.note ?? null, unreadable: false });
      expect(exported.items.find((row) => row.id === id)).toMatchObject({ url: way.url ?? null, note: way.note ?? null, unreadable: false });
    }
    // And no line of the log says what was saved.
    expect(lines.join("\n")).not.toMatch(/zanzibar|lantern|orchard|tamarind/i);
  });

  it("a repeat keeps the first save's bytes and words", async () => {
    for (const via of ["session", "token"] as const) {
      const id = randomUUID();
      expect((await capture(a, via, { kind: "note", id, note: "The first" })).status).toBe(201);
      const first = await rowOf(id);
      expect((await capture(a, via, { kind: "note", id, note: "The second" })).status).toBe(200);
      const { user_note_sealed, own_words } = await rowOf(id);
      expect({ user_note_sealed, own_words }).toEqual({ user_note_sealed: first.user_note_sealed, own_words: first.own_words });
      expect(await openedItem(id)).toMatchObject({ user_note: "The first" });
    }
  });
});

// The app's checks are the only ones on what a link or a note says.
describe("a bad value", () => {
  const id = randomUUID();
  const long = "x".repeat(10_001);
  const BAD: [string, Record<string, unknown>, string][] = [
    ["an ftp link", { kind: "link", url: "ftp://example.com/x" }, "unsupported_url_scheme"],
    ["a link of 2,049 characters", { kind: "link", url: "https://example.com/".padEnd(2049, "a") }, "url_too_long"],
    ["a link that prints longer than 2,048", { kind: "link", url: `https://example.com/${"é".repeat(400)}` }, "url_too_long"],
    ["a password in the link", { kind: "link", url: "https://user:secret@example.com/" }, "url_has_credentials"],
    ["a note of 10,001 characters", { kind: "note", note: long }, "note_too_long"],
    ["one on a link", { kind: "link", url: "https://example.com/", note: long }, "note_too_long"],
    ["one on an image", { kind: "image", id, contentType: "image/png", note: long }, "note_too_long"],
    ["a blank note", { kind: "note", note: " \n" }, "empty_note"],
    ["a NUL in a note", { kind: "note", note: "a\u0000b" }, "invalid_note"],
  ];

  it.each((["session", "token"] as const).flatMap((via) => BAD.map(([name, body, code]) => [name, via, body, code] as const)))("%s, by %s, is refused as before, and nothing is stored", async (_name, via, body, code) => {
    const { status, body: reply } = await capture(a, via, body);
    expect([status, reply.error]).toEqual([400, code]);
    expect([await itemCount(a), await filesOf(a)]).toEqual([0, []]);
  });

  it("but the longest of each is saved, by both", async () => {
    const wide = "\u{1F600}".repeat(10_000);
    const url = "https://example.com/".padEnd(2048, "a");
    for (const via of ["session", "token"] as const) {
      const { id: link } = await save(a, { via, kind: "link", url, note: wide });
      expect(await openedItem(link)).toMatchObject({ source_url: url, user_note: wide });
    }
  });
});

// ---------------------------------------------------------------------------
// Two accounts
// ---------------------------------------------------------------------------

describe("two accounts", () => {
  /** Every sealed value of the item opens with its owner's key, and with nothing else of these two accounts'. */
  async function opensForOwnerOnly(id: string, owner: Account, other: Account) {
    const row = await rowOf(id);
    const [own, others] = [(await accountKeyOf(owner.id))!, (await accountKeyOf(other.id))!];
    const sealed = (["source_url", "user_note"] as const).filter((column) => row[`${column}_sealed`] !== null);
    for (const column of sealed) {
      const bytes = Buffer.from(row[`${column}_sealed`].slice(2), "hex");
      expect(openContent(own, `items.${column}`, id, bytes).toString(), column).toBe(column === "source_url" ? URL_ : NOTE);
      expect(() => openContent(others, `items.${column}`, id, bytes), column).toThrow();
      expect(() => openContent({ ...others, userId: owner.id }, `items.${column}`, id, bytes), column).toThrow();
    }
    return sealed.length;
  }

  const MINE: [string, Omit<Way, "via">, number][] = [
    ["a note", { kind: "note", note: NOTE }, 1],
    ["a link with a note", { kind: "link", url: URL_, note: NOTE }, 2],
    ["an image with a note", { kind: "image", note: NOTE }, 1],
  ];

  it.each(MINE)("a token's save of %s asks for its own account's key alone, by the token's hash, and seals with it", async (_name, item, values) => {
    const before = [await keyRow(a), await keyRow(b)];
    const { id, calls } = await save(a, { via: "token", ...item });
    expect(calls.map((call) => call.name)).toEqual(["verify_capture_token", "token_account_key", "capture_with_token"]);
    for (const { args } of calls) {
      expect(args!.p_token_hash).toBe(a.tokenHash);
      // No call names an account: the database finds it from the hash.
      for (const other of [a.id, b.id, b.tokenHash]) expect(JSON.stringify({ ...args, p_file_path: null })).not.toContain(other);
    }
    expect((await rowOf(id)).user_id).toBe(a.id);
    expect(await opensForOwnerOnly(id, a, b)).toBe(values);
    expect([await keyRow(a), await keyRow(b)]).toEqual(before);
    expect(await itemCount(b)).toBe(0);
  });

  it.each(MINE)("a session's save of %s reads its own key row alone, and seals with it", async (_name, item, values) => {
    const before = [await keyRow(a), await keyRow(b)];
    const { id, calls } = await save(a, { via: "session", ...item });
    // USE-166: a session's analyzed image save then asks for its own image allowance, with no argument, for the share page's line.
    const asked = item.kind === "image" ? ["take_request", "from account_keys", "from items", "data_budget_for_me"] : ["take_request", "from account_keys", "from items"];
    expect(calls.map((call) => call.name)).toEqual(asked);
    expect(await opensForOwnerOnly(id, a, b)).toBe(values);
    expect([await keyRow(a), await keyRow(b)]).toEqual(before);
    expect(await itemCount(b)).toBe(0);
  });

  it("with B's wrapped key planted in A's key row, A saves nothing by either way, and B saves as normal", async () => {
    await sql`update public.account_keys set (kek_id, wrapped) = (select kek_id, wrapped from public.account_keys where user_id = ${b.id}) where user_id = ${a.id}`;
    for (const via of ["session", "token"] as const) {
      lines = [];
      const tries = [await capture(a, via, { kind: "note", note: NOTE }), await capture(a, via, { kind: "link", url: URL_ }), await upload(a, via, randomUUID())];
      expect(tries.map(({ status, body }) => [status, body.error]), via).toEqual(Array(3).fill([500, "server_error"]));
      expect(lines.map((line) => JSON.parse(line).outcome), via).toEqual(Array(3).fill("account_key"));
      expect([await itemCount(a), await filesOf(a)], via).toEqual([0, []]);
      const { id } = await save(b, { via, kind: "link", url: URL_, note: NOTE });
      expect(await openedItem(id)).toMatchObject({ user_id: b.id, source_url: URL_, user_note: NOTE });
    }
  });
});
