import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";

import { generateToken, hashToken } from "@/lib/tokens/format";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { madeUpAccountKey, sealContent, wrapAccountKey } from "../sealed";
import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createAccount, deleteAccount, type TestUser } from "../db/helpers";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Sealed content on the real server (USE-136). The server here runs with the
// run's made-up main key, so the account key planted for the account opens
// there. Home and two item pages are drawn by the built app for an account
// with one sealed note that opens and one that doesn't: the first shows its
// text, the second the fixed state, and nothing of what it holds reaches the
// page or the server's log. Since USE-137, part 2, a note and a link saved
// through the server, by session and by token, are stored sealed only. Needs
// `pnpm build` and the local stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const OPENS = "A sealed made-up note that opens";
const MARKER = "built-marker-never-shown";
const SAVED_NOTE = "Quokka harbour, saved on the built app";
const SAVED_LINK = "https://orchard.example/tamarind";
const STATE = "This item can&#x27;t be shown";

type Reply = { status: number; body: string };

/** One POST of JSON to the server. */
function post(base: string, pathname: string, body: unknown, headers: Record<string, string>): Promise<Reply> {
  const text = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base);
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(text);
  });
}

function get(base: string, pathname: string, cookie: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base);
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "GET", headers: { cookie } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

let app: BuiltApp;
let user: SessionUser;
let opens: string;
let broken: string;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const id = await createAccount(`built-sealed-${randomUUID()}@example.com`);
  user = await signIn({ id } as TestUser, { secure: true });
  const key = madeUpAccountKey(id);
  const wrapped = wrapAccountKey(key);
  await sql`insert into public.account_keys (user_id, kek_id, wrapped) values (${id}, ${wrapped.kekId}, ${wrapped.wrapped})`;
  // Saved "don't analyze", so no job is queued.
  opens = randomUUID();
  broken = randomUUID();
  await sql`insert into public.items (id, user_id, kind, skip_ai, user_note_sealed) values (${opens}, ${id}, 'note', true, ${sealContent(key, "items.user_note", opens, OPENS)})`;
  // Sealed with another account's key: it never opens for this one.
  await sql`insert into public.items (id, user_id, kind, skip_ai, user_note_sealed)
            values (${broken}, ${id}, 'note', true, ${sealContent(madeUpAccountKey(randomUUID()), "items.user_note", broken, MARKER)})`;
}, 90_000);

afterAll(async () => {
  app?.stop();
  if (user) await deleteAccount(user.id);
  await sql.end();
});

describe("sealed content on the built app", () => {
  it("draws home with the note that opens, and the fixed state for the one that doesn't", async () => {
    const home = await get(app.base, "/", cookieHeader(user.jar));
    expect(home.status).toBe(200);
    expect(home.body).toContain(OPENS);
    expect(home.body).toContain(STATE);
    expect(home.body).not.toContain(MARKER);
  });

  it("draws each item page: the note that opens, and for the other the fixed state with Delete and nothing else", async () => {
    const shown = await get(app.base, `/items/${opens}`, cookieHeader(user.jar));
    expect(shown.status).toBe(200);
    expect(shown.body).toContain(OPENS);
    expect(shown.body).not.toContain(STATE);
    const unreadable = await get(app.base, `/items/${broken}`, cookieHeader(user.jar));
    expect(unreadable.status).toBe(200);
    expect(unreadable.body).toContain(STATE);
    expect(unreadable.body).toContain("Delete item");
    expect(unreadable.body).not.toContain("Edit title and tags");
    expect(unreadable.body).not.toContain(MARKER);
  });

  it("stores a note and a link saved through it, by session and by token, sealed only, and draws them on home (USE-137)", async () => {
    const token = generateToken();
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hashToken(token)}, 'built phone')`;
    const page = { cookie: cookieHeader(user.jar), origin: app.base, "sec-fetch-site": "same-origin" };
    // "Don't analyze", so no job is queued.
    const saves = [
      await post(app.base, "/api/capture", { kind: "note", note: SAVED_NOTE, skipAi: true }, page),
      await post(app.base, "/api/capture", { kind: "link", url: SAVED_LINK, skipAi: true }, page),
      await post(app.base, "/api/capture", { kind: "note", note: SAVED_NOTE, skipAi: true }, { authorization: `Bearer ${token}` }),
      await post(app.base, "/api/capture", { kind: "link", url: SAVED_LINK, skipAi: true }, { authorization: `Bearer ${token}` }),
    ];
    expect(saves.map((reply) => reply.status)).toEqual([201, 201, 201, 201]);
    const ids = saves.map((reply) => JSON.parse(reply.body).id as string);
    const rows = await sql`
      select kind, source_url, user_note, encode(substring(coalesce(user_note_sealed, source_url_sealed) from 1 for 1), 'hex') as first_byte,
             cardinality(own_words) > 0 as has_words, capture_token_id is not null as by_token
        from public.items where id in ${sql(ids)} order by capture_token_id nulls first, kind`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { kind: "link", source_url: null, user_note: null, first_byte: "01", has_words: true, by_token: false },
      { kind: "note", source_url: null, user_note: null, first_byte: "01", has_words: true, by_token: false },
      { kind: "link", source_url: null, user_note: null, first_byte: "01", has_words: true, by_token: true },
      { kind: "note", source_url: null, user_note: null, first_byte: "01", has_words: true, by_token: true },
    ]);
    const home = await get(app.base, "/", cookieHeader(user.jar));
    expect(home.body).toContain(SAVED_NOTE);
    expect(home.body).toContain("orchard.example");
    expect(readFileSync(app.log, "utf8")).not.toMatch(/Quokka|orchard\.example/);
  });

  // The content line goes to stdout, which start-app.ts does not keep; its
  // shape is tested in tests/db/sealed-reads.test.ts. What the server kept
  // is its error output: no value, and no error from opening, reaches it.
  it("writes nothing of what either note holds, and no error from opening, to the server's error output", () => {
    const log = readFileSync(app.log, "utf8");
    expect(log).not.toContain(MARKER);
    expect(log).not.toContain(OPENS);
    expect(log).not.toMatch(/sealed content can't be read|EnvelopeError|SealedValueError/);
  });
});
