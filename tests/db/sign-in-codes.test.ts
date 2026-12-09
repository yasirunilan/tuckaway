import { randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { CODE_SENT_MESSAGE } from "@/lib/auth/sign-in-state";

import { admin, anon, createAccount, signInWithCode } from "./helpers";
import { mailAfter, waitForMail, type Mail } from "./mail";

// USE-31 and USE-119, threat 36: a stranger who knows the owner's address
// cannot keep the owner from signing in by asking for codes or password resets.
//
// The local sign-in service runs with supabase/config.toml: codes of 10 digits
// that live 10 minutes, and 60 seconds between codes for one address (decided
// by the owner on 9 December 2026, replacing decision 74). Within that minute,
// every request for the address is refused before anything is made or sent.
// After it, a request makes a new code that replaces the old one, and the new
// code goes to the owner's own inbox. Requests sent at the same moment can
// each send a code, and only one of them works (threat 149). Each request that
// is not refused sends real local mail, so these tests make few, and stand in
// for time passing by moving back when the last code was sent.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const created: string[] = [];

// The browser module asks the service with the deployment's public settings.
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { requestCode } = await import("@/lib/auth/request-code");

type Account = { id: string; email: string };

async function account(name: string): Promise<Account> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  created.push(id);
  return { id, email };
}

/** Anyone holding the public key, calling the sign-in service directly. */
function stranger(): SupabaseClient {
  return createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

const askForCode = (email: string) => stranger().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
const askForReset = (email: string) => stranger().auth.resetPasswordForEmail(email);

/** Who a code signs in, if anyone, on a client of its own. */
async function signsIn(email: string, token: string): Promise<string | null> {
  const { data } = await stranger().auth.verifyOtp({ email, token, type: "email" });
  return data.session?.user.id ?? null;
}

function codeIn(mail: Mail): string {
  const codes = mail.text.match(/\b\d{10}\b/g);
  expect(codes).toHaveLength(1);
  return codes![0];
}

/** What the service keeps about an address's code: the code's hash and when it was sent. */
async function codeState(id: string): Promise<{ token: string; sentAt: Date | null }> {
  const rows = await sql`select coalesce(recovery_token, '') as token, recovery_sent_at as "sentAt" from auth.users where id = ${id}`;
  return rows[0] as { token: string; sentAt: Date | null };
}

/** A code made for an existing account without sending mail, as the database tests sign in. */
async function codeWithoutMail(email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error || !data.properties?.email_otp) throw new Error(`generate code: ${error?.message}`);
  return data.properties.email_otp;
}

/** As if `seconds` had passed since the account's last code was sent: the service counts both the interval and the code's life from that time. */
async function sentAgo(id: string, seconds: number): Promise<void> {
  await sql`update auth.users set recovery_sent_at = now() - make_interval(secs => ${seconds}) where id = ${id}`;
}

function expectRefusedBeforeSending(result: { error: { status?: number; code?: string } | null }) {
  expect(result.error?.status).toBe(429);
  expect(result.error?.code).toBe("over_email_send_rate_limit");
}

afterAll(async () => {
  await Promise.all(created.map((id) => admin.auth.admin.deleteUser(id)));
  await sql.end();
});

describe("a stranger asking for codes for the owner's address", () => {
  it("sends the owner one email for five code and reset requests within a minute, and its code still signs the owner in", async () => {
    const owner = await account("owner");

    expect((await askForCode(owner.email)).error).toBeNull();
    const [first] = await waitForMail(owner.email);
    const code = codeIn(first);
    const live = await codeState(owner.id);
    expect(live.token).not.toBe("");
    expect(live.sentAt).not.toBeNull();

    // Within the minute, each request is refused before anything is made or
    // sent: the code and its time stay as they were.
    for (const ask of [askForReset, askForCode, askForReset, askForCode]) {
      expectRefusedBeforeSending(await ask(owner.email));
    }
    expect(await codeState(owner.id)).toEqual(live);
    expect(await mailAfter(owner.email, 1000)).toHaveLength(1);

    expect(await signsIn(owner.email, code)).toBe(owner.id);
  });

  it("is refused for 59 seconds, and after a minute sends a new code that replaces the old one", async () => {
    const owner = await account("owner");
    const old = await codeWithoutMail(owner.email);

    await sentAgo(owner.id, 59);
    for (const ask of [askForCode, askForReset]) expectRefusedBeforeSending(await ask(owner.email));
    expect(await mailAfter(owner.email, 500)).toEqual([]);

    // A minute on, the old code still has 9 minutes to live, but a request
    // replaces it: the new code reaches the owner's own inbox, and only it works.
    await sentAgo(owner.id, 61);
    expect((await askForCode(owner.email)).error).toBeNull();
    const fresh = codeIn((await waitForMail(owner.email))[0]);
    expect(fresh).not.toBe(old);
    expect(await signsIn(owner.email, old)).toBeNull();
    expect(await signsIn(owner.email, fresh)).toBe(owner.id);
  });

  it("keeps a code working for 10 minutes and no longer", async () => {
    const owner = await account("owner");

    const fresh = await codeWithoutMail(owner.email);
    await sentAgo(owner.id, 9 * 60 + 30);
    expect(await signsIn(owner.email, fresh)).toBe(owner.id);

    const stale = await codeWithoutMail(owner.email);
    await sentAgo(owner.id, 10 * 60 + 30);
    expect(await signsIn(owner.email, stale)).toBeNull();
    // Nor anywhere in the 60 minutes that decision 74 allowed.
    await sentAgo(owner.id, 30 * 60);
    expect(await signsIn(owner.email, stale)).toBeNull();
  });

  it("leaves another account's code and interval alone, and each code signs in only its own account", async () => {
    const [a, b] = await Promise.all([account("alice"), account("bob")]);

    // Each asks from the sign-in page, which calls the service from the browser.
    expect(await requestCode(a.email)).toEqual({ step: "code", email: a.email, message: CODE_SENT_MESSAGE });
    expect(await requestCode(b.email)).toEqual({ step: "code", email: b.email, message: CODE_SENT_MESSAGE });
    const [codeA, codeB] = await Promise.all([a, b].map(async (who) => codeIn((await waitForMail(who.email))[0])));

    expect(await signsIn(b.email, codeA)).toBeNull();
    expect(await signsIn(a.email, codeB)).toBeNull();

    // A signs in. The code is gone but its time stays, so A's minute runs on
    // and a second device asking at once gets nothing. B's state does not move.
    const aLive = await codeState(a.id);
    const bLive = await codeState(b.id);
    expect(await signsIn(a.email, codeA)).toBe(a.id);
    expect(await codeState(a.id)).toEqual({ token: "", sentAt: aLive.sentAt });
    expect(await codeState(b.id)).toEqual(bLive);
    expectRefusedBeforeSending(await askForCode(a.email));

    // Once A's minute is over, A's second device gets a new code, and it works.
    await sentAgo(a.id, 61);
    expect((await askForCode(a.email)).error).toBeNull();
    const mailA = await waitForMail(a.email, 2);
    const codeA2 = mailA.map(codeIn).find((code) => code !== codeA)!;
    expect(codeA2).toMatch(/^\d{10}$/);
    // A stranger asking for A within that new minute changes nothing of B's either.
    expectRefusedBeforeSending(await askForReset(a.email));
    expect(await codeState(b.id)).toEqual(bLive);
    expect(await signsIn(a.email, codeA2)).toBe(a.id);

    // B's own minute still runs: no new email, and B's first code still works.
    expect(await requestCode(b.email)).toEqual({ step: "code", email: b.email, message: CODE_SENT_MESSAGE });
    expectRefusedBeforeSending(await askForCode(b.email));
    expect(await mailAfter(b.email, 1000)).toHaveLength(1);
    expect(await codeState(b.id)).toEqual(bLive);
    expect(await signsIn(b.email, codeB)).toBe(b.id);
    expect(await mailAfter(a.email, 0)).toHaveLength(2);
  });

  // Threat 149, accepted by the owner on 7 December 2026 (decision 74) and
  // kept with the settings of 9 December 2026. Requests sent at the same
  // moment, outside the minute, can each pass the service's check before any
  // of them saves its code, so each can send an email. The service saves a
  // code only after its email is accepted, so the one code that works is
  // always in one of them. The screen and both emails say to try the newest
  // first, then any that arrived at the same time.
  it("puts a working code in exactly one email when several requests arrive at once", async () => {
    const owner = await account("owner");
    const asks = [askForCode, askForReset, askForCode];

    await Promise.all(asks.map((ask) => ask(owner.email)));
    await waitForMail(owner.email);
    const mail = await mailAfter(owner.email, 1000);
    expect(mail.length).toBeGreaterThanOrEqual(1);
    expect(mail.length).toBeLessThanOrEqual(asks.length);
    for (const each of mail) expect(each.subject).toBe("Your Tuckaway sign-in code");

    // Once they are done, the minute runs, and the next request sends nothing.
    expectRefusedBeforeSending(await askForCode(owner.email));
    expect(await mailAfter(owner.email, 500)).toHaveLength(mail.length);

    const signedIn: (string | null)[] = [];
    for (const code of mail.map(codeIn)) signedIn.push(await signsIn(owner.email, code));
    expect(signedIn.filter((id) => id !== null)).toEqual([owner.id]);
  });
});

// USE-119 dropped the trigger of 20261207050000_reopen_code_window.sql. It
// cleared the time of a used code so that a second device need not wait out
// 60 minutes; with a minute between codes it saved at most that minute.
describe("the trigger that reopened the interval", () => {
  it("is gone, with its function", async () => {
    const functions = await sql`
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname = 'reopen_code_window'`;
    expect(functions).toHaveLength(0);
    expect(await sql`select 1 from pg_trigger where tgname = 'reopen_code_window'`).toHaveLength(0);
    // Positive case: the query does find the trigger that stays on auth.users.
    expect(await sql`select 1 from pg_trigger where tgname = 'refuse_account_password'`).toHaveLength(1);
  });

  it("no longer clears the time when a code is cleared, and changes no other account", async () => {
    const [a, b] = await Promise.all([account("alice"), account("bob")]);
    const sent = new Date("2026-12-01T10:00:00Z");
    const tokenB = randomBytes(28).toString("hex");
    const rollback = new Error("rollback");
    let left: { token: string; sentAt: Date | null }[] = [];
    await sql
      .begin(async (tx) => {
        await tx`update auth.users set recovery_token = ${randomBytes(28).toString("hex")}, recovery_sent_at = ${sent} where id = ${a.id}`;
        await tx`update auth.users set recovery_token = ${tokenB}, recovery_sent_at = ${sent} where id = ${b.id}`;
        await tx`update auth.users set recovery_token = '' where id = ${a.id}`;
        const rows = await tx`
          select recovery_token as token, recovery_sent_at as "sentAt" from auth.users
          where id in (${a.id}, ${b.id}) order by (id = ${b.id})`;
        left = rows.map((row) => ({ token: row.token as string, sentAt: row.sentAt as Date | null }));
        throw rollback;
      })
      .catch((error) => {
        if (error !== rollback) throw error;
      });
    expect(left).toEqual([
      { token: "", sentAt: sent },
      { token: tokenB, sentAt: sent },
    ]);
  });

  it("leaves nothing of it reachable through the database API, signed out, signed in or with the service key", async () => {
    const owner = await account("owner");
    const asOwner = await signInWithCode(owner.email);
    for (const client of [anon, asOwner, admin]) {
      expect((await client.rpc("reopen_code_window")).error).not.toBeNull();
      expect((await client.schema("private").rpc("reopen_code_window")).error).not.toBeNull();
    }
    // Positive case: the signed-in client does reach the API.
    expect((await asOwner.from("items").select("id")).error).toBeNull();
  });
});
