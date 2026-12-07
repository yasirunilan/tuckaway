import { randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { CODE_SENT_MESSAGE } from "@/lib/auth/sign-in-state";

import { admin, anon, createAccount, signInWithCode } from "./helpers";
import { mailAfter, waitForMail, type Mail } from "./mail";

// USE-31, threat 36: a stranger who knows the owner's address cannot keep the
// owner from signing in by asking for codes or password resets.
//
// The local sign-in service runs with supabase/config.toml: codes of 10 digits
// that live 60 minutes, and 60 minutes between codes for one address, so an
// address has at most one live code. Every request for an address with a live
// code is refused before anything is made or sent, and a trigger on
// auth.users reopens the interval when a code is used. Requests sent at the
// same moment can each send a code, and only one of them works (threat 149).
// Each request that is not refused sends real local mail, so these tests make
// few.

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

function expectRefusedBeforeSending(result: { error: { status?: number; code?: string } | null }) {
  expect(result.error?.status).toBe(429);
  expect(result.error?.code).toBe("over_email_send_rate_limit");
}

afterAll(async () => {
  await Promise.all(created.map((id) => admin.auth.admin.deleteUser(id)));
  await sql.end();
});

describe("a stranger asking for codes for the owner's address", () => {
  it("sends the owner one email for five code and reset requests in a row, and its code still signs the owner in", async () => {
    const owner = await account("owner");

    expect((await askForCode(owner.email)).error).toBeNull();
    const [first] = await waitForMail(owner.email);
    const code = codeIn(first);
    const live = await codeState(owner.id);
    expect(live.token).not.toBe("");
    expect(live.sentAt).not.toBeNull();

    // While that code is live, each request is refused before anything is
    // made or sent: the code and its time stay as they were.
    for (const ask of [askForReset, askForCode, askForReset, askForCode]) {
      expectRefusedBeforeSending(await ask(owner.email));
    }
    expect(await codeState(owner.id)).toEqual(live);
    expect(await mailAfter(owner.email, 1000)).toHaveLength(1);

    expect(await signsIn(owner.email, code)).toBe(owner.id);
  });

  it("leaves another account's code and interval alone, and each code signs in only its own account", async () => {
    const [a, b] = await Promise.all([account("alice"), account("bob")]);

    // Each asks from the sign-in page, which calls the service from the browser.
    expect(await requestCode(a.email)).toEqual({ step: "code", email: a.email, message: CODE_SENT_MESSAGE });
    expect(await requestCode(b.email)).toEqual({ step: "code", email: b.email, message: CODE_SENT_MESSAGE });
    const [codeA, codeB] = await Promise.all([a, b].map(async (who) => codeIn((await waitForMail(who.email))[0])));

    expect(await signsIn(b.email, codeA)).toBeNull();
    expect(await signsIn(a.email, codeB)).toBeNull();

    // A signs in. A's interval reopens at once; B's does not move.
    const bLive = await codeState(b.id);
    expect(await signsIn(a.email, codeA)).toBe(a.id);
    expect(await codeState(a.id)).toEqual({ token: "", sentAt: null });
    expect(await codeState(b.id)).toEqual(bLive);

    // So A's second device gets a new code straight away, and it works.
    expect((await askForCode(a.email)).error).toBeNull();
    const mailA = await waitForMail(a.email, 2);
    const codeA2 = mailA.map(codeIn).find((code) => code !== codeA)!;
    expect(codeA2).toMatch(/^\d{10}$/);
    // A stranger asking for A while that code is live changes nothing of B's either.
    expectRefusedBeforeSending(await askForReset(a.email));
    expect(await codeState(b.id)).toEqual(bLive);
    expect(await signsIn(a.email, codeA2)).toBe(a.id);

    // B's own interval still runs: no new email, and B's first code still works.
    expect(await requestCode(b.email)).toEqual({ step: "code", email: b.email, message: CODE_SENT_MESSAGE });
    expectRefusedBeforeSending(await askForCode(b.email));
    expect(await mailAfter(b.email, 1000)).toHaveLength(1);
    expect(await codeState(b.id)).toEqual(bLive);
    expect(await signsIn(b.email, codeB)).toBe(b.id);
    expect(await mailAfter(a.email, 0)).toHaveLength(2);
  });

  it("is refused for the code's whole 60 minutes, and gets a new code once the old one has expired", async () => {
    const owner = await account("owner");
    const old = await codeWithoutMail(owner.email);

    // 59 minutes on, the code is still live: nothing is sent.
    await sql`update auth.users set recovery_sent_at = now() - interval '59 minutes' where id = ${owner.id}`;
    expectRefusedBeforeSending(await askForCode(owner.email));
    expect(await mailAfter(owner.email, 500)).toEqual([]);

    // 61 minutes on, it has expired, and the interval is over.
    await sql`update auth.users set recovery_sent_at = now() - interval '61 minutes' where id = ${owner.id}`;
    expect(await signsIn(owner.email, old)).toBeNull();
    expect((await askForCode(owner.email)).error).toBeNull();
    const fresh = codeIn((await waitForMail(owner.email))[0]);
    expect(fresh).not.toBe(old);
    expect(await signsIn(owner.email, fresh)).toBe(owner.id);
  });

  // Threat 149, accepted by the owner on 7 December 2026 (decision 74).
  // Requests sent at the same moment, while no code is live, can each pass
  // the service's check before any of them saves its code, so each can send
  // an email. The service saves a code only after its email is accepted, so
  // the one code that works is always in one of them. The screen and both
  // emails say to try the newest first, then any that arrived at the same time.
  it("puts a working code in exactly one email when several requests arrive at once", async () => {
    const owner = await account("owner");
    const asks = [askForCode, askForReset, askForCode];

    await Promise.all(asks.map((ask) => ask(owner.email)));
    await waitForMail(owner.email);
    const mail = await mailAfter(owner.email, 1000);
    expect(mail.length).toBeGreaterThanOrEqual(1);
    expect(mail.length).toBeLessThanOrEqual(asks.length);
    for (const each of mail) expect(each.subject).toBe("Your Tuckaway sign-in code");

    // Once they are done, a code is live, and the next request sends nothing.
    expectRefusedBeforeSending(await askForCode(owner.email));
    expect(await mailAfter(owner.email, 500)).toHaveLength(mail.length);

    const signedIn: (string | null)[] = [];
    for (const code of mail.map(codeIn)) signedIn.push(await signsIn(owner.email, code));
    expect(signedIn.filter((id) => id !== null)).toEqual([owner.id]);
  });
});

describe("the trigger that reopens the interval", () => {
  const T = new Date("2026-12-01T10:00:00Z");
  const T2 = new Date("2026-12-01T10:05:00Z");
  // The column is unique across accounts, so every code here is new.
  const hash = () => randomBytes(28).toString("hex");

  /** Runs `change` on the account's row in a transaction that is always rolled back, and returns what it left. */
  async function after(id: string, start: { token: string | null; sentAt: Date }, change: (tx: postgres.TransactionSql) => Promise<unknown>) {
    const rollback = new Error("rollback");
    let left: { token: string | null; sentAt: Date | null } | undefined;
    await sql
      .begin(async (tx) => {
        await tx`update auth.users set recovery_token = ${start.token}, recovery_sent_at = ${start.sentAt} where id = ${id}`;
        await change(tx);
        const rows = await tx`select recovery_token as token, recovery_sent_at as "sentAt" from auth.users where id = ${id}`;
        left = rows[0] as typeof left;
        throw rollback;
      })
      .catch((error) => {
        if (error !== rollback) throw error;
      });
    return left!;
  }

  it("clears the time when a code is cleared, as using it does", async () => {
    const owner = await account("owner");
    for (const cleared of ["", null]) {
      const left = await after(owner.id, { token: hash(), sentAt: T }, (tx) => tx`update auth.users set recovery_token = ${cleared} where id = ${owner.id}`);
      expect(left.sentAt, String(cleared)).toBeNull();
    }
  });

  it("keeps the time for a new code over an old one, a new code over none, an empty code set again, and any other change", async () => {
    const owner = await account("owner");
    const kept = [
      // A new code over an old one, with its own new time, as the service writes it.
      [{ token: hash(), sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = ${hash()}, recovery_sent_at = ${T2} where id = ${owner.id}`, T2],
      // A new code over an old one, written without a time.
      [{ token: hash(), sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = ${hash()} where id = ${owner.id}`, T],
      // A new code over none.
      [{ token: "", sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = ${hash()} where id = ${owner.id}`, T],
      // No code, cleared again: nothing was used.
      [{ token: null, sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = '' where id = ${owner.id}`, T],
      [{ token: "", sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = '' where id = ${owner.id}`, T],
      // The same code written again.
      [{ token: hash(), sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set recovery_token = recovery_token where id = ${owner.id}`, T],
      // Another column.
      [{ token: hash(), sentAt: T }, (tx: postgres.TransactionSql) => tx`update auth.users set raw_user_meta_data = '{"probe": true}' where id = ${owner.id}`, T],
    ] as const;
    for (const [start, change, sentAt] of kept) {
      const left = await after(owner.id, start, change);
      expect(left.sentAt).toEqual(sentAt);
    }
  });

  it("changes only the row being updated", async () => {
    const [a, b] = await Promise.all([account("alice"), account("bob")]);
    const tokenB = hash();
    const rollback = new Error("rollback");
    let bLeft: { token: string; sentAt: Date } | undefined;
    await sql
      .begin(async (tx) => {
        await tx`update auth.users set recovery_token = ${hash()}, recovery_sent_at = ${T} where id = ${a.id}`;
        await tx`update auth.users set recovery_token = ${tokenB}, recovery_sent_at = ${T} where id = ${b.id}`;
        await tx`update auth.users set recovery_token = '' where id = ${a.id}`;
        const rows = await tx`select recovery_token as token, recovery_sent_at as "sentAt" from auth.users where id = ${b.id}`;
        bLeft = rows[0] as typeof bLeft;
        throw rollback;
      })
      .catch((error) => {
        if (error !== rollback) throw error;
      });
    expect(bLeft).toEqual({ token: tokenB, sentAt: T });
  });

  it("runs for the sign-in service only", async () => {
    const rows = await sql`
      select r.rolname, has_function_privilege(r.rolname, 'private.reopen_code_window()'::regprocedure, 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin')
      order by r.rolname`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { rolname: "anon", allowed: false },
      { rolname: "authenticated", allowed: false },
      { rolname: "service_role", allowed: false },
      { rolname: "supabase_auth_admin", allowed: true },
    ]);
  });

  it("cannot be reached through the database API, signed out, signed in or with the service key", async () => {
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
