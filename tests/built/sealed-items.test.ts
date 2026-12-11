import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";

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
// page or the server's log. Needs `pnpm build` and the local stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const OPENS = "A sealed made-up note that opens";
const MARKER = "built-marker-never-shown";
const STATE = "This item can&#x27;t be shown";

type Reply = { status: number; body: string };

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
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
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
