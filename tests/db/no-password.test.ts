import { randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { admin, anon, createAccount, signInWithCode } from "./helpers";
import { mailAfter } from "./mail";

// Threat 12: a Tuckaway account never has a password or a phone number. The
// sign-in service refuses both through its settings (a minimum password
// length above its maximum, and a Send SMS hook that refuses every message);
// a trigger on auth.users backs that up. These tests cover the database side,
// the service key, and one account's attempts against another's row. The
// session's own refusals are in auth.test.ts.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const created: string[] = [];

type Account = { id: string; email: string };

async function account(name: string): Promise<Account> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  created.push(id);
  return { id, email };
}

/** The whole stored row, as text, so that any change to any column shows. */
async function rowOf(id: string): Promise<string> {
  const rows = await sql`select row_to_json(u)::text as row from auth.users u where id = ${id}`;
  if (rows.length !== 1) throw new Error("row: account not found");
  return rows[0].row as string;
}

async function storedPassword(id: string): Promise<string> {
  const rows = await sql`select coalesce(encrypted_password, '') as password from auth.users where id = ${id}`;
  return rows[0].password as string;
}

async function passwordSignInFails(email: string, password: string) {
  const { data, error } = await createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } }).auth.signInWithPassword({ email, password });
  expect(error).not.toBeNull();
  expect(data.session).toBeNull();
}

/** Shaped like a stored bcrypt hash, built here so the repository holds none. */
function bcryptShaped(): string {
  const alphabet = "./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const body = [...randomBytes(53)].map((byte) => alphabet[byte % 64]).join("");
  return ["", "2a", "10", body].join("$");
}

/** Run a statement as the database owner in a transaction that is always rolled back, and return its error. */
async function failsInRolledBackTransaction(run: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<{ code?: string; message: string } | null> {
  const rollback = new Error("rollback");
  let failure: { code?: string; message: string } | null = null;
  await sql
    .begin(async (tx) => {
      try {
        await tx.savepoint(run);
      } catch (error) {
        failure = error as { code?: string; message: string };
      }
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
  return failure;
}

/** The parts of a refusal that say what kind it is. */
function refusal(result: { error: { status?: number; code?: string; message: string } | null }) {
  return result.error ? { status: result.error.status, code: result.error.code, message: result.error.message } : null;
}

// Each refusal as the sign-in service gives it with these settings. A 500
// from the trigger carries no code.
const TOO_SHORT = { status: 422, code: "weak_password", message: "Password should be at least 73 characters." };
const TOO_LONG = { status: 400, code: "validation_failed", message: "Password cannot be longer than 72 characters" };
const NO_SMS = { status: 422, code: "unknown", message: "Tuckaway accounts do not use phone numbers." };
const CREATE_REFUSED = { status: 500, code: undefined, message: "Database error creating new user" };
const UPDATE_REFUSED = { status: 500, code: undefined, message: "Error updating user" };
const INVITE_REFUSED = { status: 500, code: undefined, message: "Error storing password" };

afterAll(async () => {
  await Promise.all(created.map((id) => admin.auth.admin.deleteUser(id)));
  await sql.end();
});

describe("no account has a password or a phone number", () => {
  it("holds for every account in the database", async () => {
    // Positive case: there are accounts to look at.
    await account("invariant");
    const all = await sql`select count(*)::int as n from auth.users`;
    expect(all[0].n).toBeGreaterThan(0);
    const offenders = await sql`
      select count(*)::int as n from auth.users
      where coalesce(encrypted_password, '') <> '' or phone is not null`;
    expect(offenders[0].n).toBe(0);
  });

  it("still lets an account be made by invitation and confirmed, and signed in to with a code", async () => {
    const owner = await account("invited");
    const rows = await sql`select coalesce(encrypted_password, '') as password, email_confirmed_at from auth.users where id = ${owner.id}`;
    expect(rows[0].password).toBe("");
    expect(rows[0].email_confirmed_at).not.toBeNull();
    const client = await signInWithCode(owner.email);
    const { data } = await client.auth.getUser();
    expect(data.user?.id).toBe(owner.id);
  });
});

describe("one account's session, trying to set a password or a phone number", () => {
  let alice: Account;
  let bob: Account;
  let asAlice: SupabaseClient;
  let bobBefore: string;

  beforeAll(async () => {
    [alice, bob] = await Promise.all([account("alice"), account("bob")]);
    asAlice = await signInWithCode(alice.email);
    bobBefore = await rowOf(bob.id);
  });

  it("changes nothing on either account, and leaves the other account working", async () => {
    // Positive case: alice's session can change her own profile data.
    expect((await asAlice.auth.updateUser({ data: { probe: true } })).error).toBeNull();

    const password = randomUUID();
    expect(refusal(await asAlice.auth.updateUser({ password }))).toEqual(TOO_SHORT);
    expect(refusal(await asAlice.auth.updateUser({ phone: "+15005550006" }))).toEqual(NO_SMS);
    expect(refusal(await asAlice.auth.updateUser({ phone: "+15005550006", password }))).toEqual(TOO_SHORT);

    expect(await rowOf(bob.id)).toBe(bobBefore);
    expect(await storedPassword(alice.id)).toBe("");
    const aliceRow = await sql`select phone, coalesce(phone_change, '') as pending from auth.users where id = ${alice.id}`;
    expect(aliceRow[0]).toMatchObject({ phone: null, pending: "" });

    await passwordSignInFails(alice.email, password);
    await passwordSignInFails(bob.email, password);
    expect(await mailAfter(alice.email, 1500)).toEqual([]);
    expect(await mailAfter(bob.email, 0)).toEqual([]);

    // Bob still signs in the only way there is.
    const asBob = await signInWithCode(bob.email);
    expect((await asBob.auth.getUser()).data.user?.id).toBe(bob.id);
  });
});

describe("the service key", () => {
  it("cannot set a password on an existing account", async () => {
    const owner = await account("owner");
    const before = await rowOf(owner.id);

    const refused = await admin.auth.admin.updateUserById(owner.id, { password: randomUUID() });
    expect(refusal(refused)).toEqual(TOO_SHORT);
    expect(await rowOf(owner.id)).toBe(before);

    // Positive case: the same call without a password goes through.
    const allowed = await admin.auth.admin.updateUserById(owner.id, { user_metadata: { probe: true } });
    expect(allowed.error).toBeNull();
  });

  // Since sign-in service v2.199.0 (Supabase CLI 3.5's, and the hosted
  // project's) this call checks the length as the others do, so no password
  // of any length gets as far as the trigger; v2.188 did not check it here and
  // the trigger answered with a 500. The trigger itself is tested below, with
  // writes straight to the table.
  it.each([
    ["too short", 36, TOO_SHORT],
    ["too long", 73, TOO_LONG],
  ])("cannot make an account with a password %s", async (_what, length, expected) => {
    const email = `withpassword-${randomUUID()}@example.test`;
    const refused = await admin.auth.admin.createUser({ email, password: randomBytes(length).toString("base64").slice(0, length), email_confirm: true });
    // Cleaned up before any check, so that a regression cannot leave the account on a shared stack.
    if (refused.data.user) created.push(refused.data.user.id);
    expect(refusal(refused)).toEqual(expected);
    const rows = await sql`select count(*)::int as n from auth.users where email = ${email}`;
    expect(rows[0].n).toBe(0);
  });

  // The plain "create user" call, which the dashboard's form also makes,
  // stores the hash of a random password. The trigger refuses it, so the
  // only way to make an account is the invitation the owner script uses.
  it("cannot make an account with the plain create-user call, even without a password", async () => {
    const email = `nopassword-${randomUUID()}@example.test`;
    const refused = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (refused.data.user) created.push(refused.data.user.id);
    expect(refusal(refused)).toEqual(CREATE_REFUSED);
    const rows = await sql`select count(*)::int as n from auth.users where email = ${email}`;
    expect(rows[0].n).toBe(0);
  });

  it("cannot attach a phone number to an account", async () => {
    const owner = await account("owner");
    const before = await rowOf(owner.id);
    const refused = await admin.auth.admin.updateUserById(owner.id, { phone: "+15005550006", phone_confirm: true });
    expect(refusal(refused)).toEqual(UPDATE_REFUSED);
    expect(await rowOf(owner.id)).toBe(before);
  });

  // Accepting an invitation through the sign-in service (the link or code of
  // the dashboard's "Invite user" button) makes the service write a random
  // password, which the trigger refuses. Only the owner script's path, an
  // invitation confirmed with the service key, gives a usable account.
  it("cannot be used to accept an invitation through the sign-in service", async () => {
    const email = `invited-${randomUUID()}@example.test`;
    const invited = await admin.auth.admin.generateLink({ type: "invite", email });
    if (invited.data.user) created.push(invited.data.user.id);
    const code = invited.data.properties?.email_otp;
    if (!code) throw new Error(`invite: ${invited.error?.message}`);

    const accepted = await anon.auth.verifyOtp({ email, token: code, type: "invite" });
    expect(refusal(accepted)).toEqual(INVITE_REFUSED);
    expect(accepted.data.session).toBeNull();
    const rows = await sql`select coalesce(encrypted_password, '') as password, email_confirmed_at from auth.users where email = ${email}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ password: "", email_confirmed_at: null });
  });
});

describe("the trigger on auth.users", () => {
  it("refuses a password hash or a phone number written straight into the table, even by the database owner", async () => {
    const owner = await account("owner");
    const before = await rowOf(owner.id);

    const password = await failsInRolledBackTransaction((tx) => tx`update auth.users set encrypted_password = ${bcryptShaped()} where id = ${owner.id}`);
    expect(password?.code).toBe("23514");
    const phone = await failsInRolledBackTransaction((tx) => tx`update auth.users set phone = '15005550006' where id = ${owner.id}`);
    expect(phone?.code).toBe("23514");
    const inserted = await failsInRolledBackTransaction(
      (tx) => tx`insert into auth.users (id, instance_id, aud, role, email, encrypted_password) values (${randomUUID()}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`direct-${randomUUID()}@example.test`}, ${bcryptShaped()})`,
    );
    expect(inserted?.code).toBe("23514");

    // Positive case: a write that sets neither goes through, in the same kind of transaction.
    const allowed = await failsInRolledBackTransaction((tx) => tx`update auth.users set raw_user_meta_data = '{"probe": true}' where id = ${owner.id}`);
    expect(allowed).toBeNull();
    expect(await rowOf(owner.id)).toBe(before);
  });
});

describe("the two functions behind it", () => {
  const FUNCTIONS = ["private.refuse_account_password()", "private.refuse_sms(jsonb)"];

  it.each(FUNCTIONS)("%s runs for the sign-in service only", async (signature) => {
    const rows = await sql`
      select r.rolname, has_function_privilege(r.rolname, ${signature}::regprocedure, 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin')
      order by r.rolname`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { rolname: "anon", allowed: false },
      { rolname: "authenticated", allowed: false },
      { rolname: "service_role", allowed: false },
      { rolname: "supabase_auth_admin", allowed: true },
    ]);
  });

  it("refuses every text message with a fixed answer that quotes nothing from the request", async () => {
    const event = { user: { id: randomUUID(), phone: "15005550006" }, sms: { otp: "123456" } };
    const rows = await sql`select private.refuse_sms(${sql.json(event)}) as answer`;
    expect(rows[0].answer).toEqual({ error: { http_code: 422, message: "Tuckaway accounts do not use phone numbers." } });
  });

  it("cannot be reached through the database API, signed out, signed in or with the service key", async () => {
    const owner = await account("owner");
    const asOwner = await signInWithCode(owner.email);
    for (const client of [anon, asOwner, admin]) {
      for (const name of ["refuse_sms", "refuse_account_password"]) {
        const inPublic = await client.rpc(name, { event: {} });
        expect(inPublic.error, name).not.toBeNull();
        const inPrivate = await client.schema("private").rpc(name, { event: {} });
        expect(inPrivate.error, name).not.toBeNull();
      }
    }
    // Positive case: the signed-in client does reach the API.
    expect((await asOwner.from("items").select("id")).error).toBeNull();
  });
});
