import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { createClient, type AuthResponse, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createWorkerLogger } from "@/lib/worker/log";
import { runOrphanLane } from "@/lib/worker/orphans";
import { createQueue } from "@/lib/worker/queue";

import { TABLES_IT_REACHES } from "../remove-authenticator";
import { linkGoogle, returnSteps, serviceRole, startGoogle, swapFindsAccount, WORKSPACE, type GoogleAccount } from "./google-return";
import { admin, anon, blockedBy, createAccount, createUserWithData, deleteAccount, parkQueuedJobs, signInWithCode, waiterOf, type TestUser } from "./helpers";
import { completeArgs, completeIn, SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";
import { totp } from "./totp";

// USE-105: a person deletes their own account (decision 139, threats 92,
// 233 and 234). public.delete_own_account() takes no argument, needs a
// session an email code opened within the last minute, and deletes the
// account and every row of it in one transaction, in the worker's lock
// order; its files go with the USE-89 sweep.
//
// Runs alone (tests/db/stack-alone.json): it claims from the job queue,
// takes the admission lock, and lists every account's old files.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
// A second connection, for the side of a race that is not `sql`'s, a third for a three-way one, and a
// fourth for a lock held while the others run (USE-181).
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const third = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const fourth = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const SEALED = Buffer.from(SEALED_SHAPE.slice(2), "hex");
const RETRYABLE = new Set(["40P01", "40001"]);

type Claims = Record<string, unknown> & { sub: string; session_id: string; amr: unknown };

// Accounts given a made-up backup record. Their rows outlive the accounts by
// design, so they are forgotten here, as the next backup run would.
const recorded = new Set<string>();

afterAll(async () => {
  if (recorded.size > 0) await sql`delete from private.backup_objects where user_id = any (${[...recorded]}::uuid[])`;
  await Promise.all([sql.end(), other.end(), third.end(), fourth.end()]);
});

/** The claims of the client's access token, as the database reads them. */
async function claimsOf(client: SupabaseClient): Promise<Claims> {
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("no session");
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as Claims;
}

/** delete_own_account() in SQL, as the signed-in user these claims name, without the Data API's pre-request. */
async function deleteAs(conn: postgres.Sql, claims: Claims): Promise<string> {
  return conn.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
    await tx`set local role authenticated`;
    const [row] = await tx`select public.delete_own_account() as answer`;
    return row.answer as string;
  });
}

/** As the app's server function does it: once more after a deadlock or a serialization failure. */
async function deleteWithRetry(conn: postgres.Sql, claims: Claims): Promise<string> {
  try {
    return await deleteAs(conn, claims);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (!code || !RETRYABLE.has(code)) throw error;
    return deleteAs(conn, claims);
  }
}

/**
 * The two tables whose rows of an account are kept after its deletion, each
 * checked on its own below, so it is still known to hold rows and to keep them:
 *
 * - private.sign_in_emails, by the owner's decision of 16 December 2026
 *   (USE-104, decision 138): one row per sign-in email sent, with the
 *   account's id, a time, a kind and whether it had signed in, no address
 *   and no content, kept 40 days so that deleting accounts gives nothing back
 *   to new accounts' share of the emails.
 * - private.backup_objects (USE-47, decision 156, threat 248): the backup's
 *   record of the account's objects in the bucket, names, hashes, sizes and
 *   times, no content. It has no foreign key to the account on purpose: the
 *   next backup run, within a day, hides those names in the bucket, which
 *   starts B2's 30-day removal, and only then forgets the rows
 *   (tests/db/backup.test.ts).
 */
const SIGN_IN_EMAILS = "private.sign_in_emails";
const BACKUP_OBJECTS = "private.backup_objects";
const KEPT_AFTER_DELETION = [SIGN_IN_EMAILS, BACKUP_OBJECTS];

/** Every table in auth, public and private with a `user_id` column, from the catalog, so a new one is covered: all but KEPT_AFTER_DELETION. */
async function userTables(): Promise<string[]> {
  const rows = await sql`
    select format('%I.%I', n.nspname, c.relname) as name
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
     where a.attname = 'user_id' and not a.attisdropped and c.relkind in ('r', 'p')
       and n.nspname in ('auth', 'public', 'private')
     order by 1`;
  const names = rows.map((row) => row.name as string);
  for (const kept of KEPT_AFTER_DELETION) if (!names.includes(kept)) throw new Error(`${kept} is gone: take it out of this file`);
  return names.filter((name) => !KEPT_AFTER_DELETION.includes(name));
}

/** The account's sign-in email rows (USE-104), which its deletion keeps. */
async function sentEmailsOf(id: string): Promise<number> {
  const [row] = await sql.unsafe(`select count(*)::int as n from ${SIGN_IN_EMAILS} t where t.user_id = $1`, [id]);
  return row.n as number;
}

/** The account's rows in the backup's record (USE-47), which its deletion keeps until the next run. */
async function backupRowsOf(id: string): Promise<unknown[]> {
  const [row] = await sql.unsafe(`select coalesce(jsonb_agg(to_jsonb(t) order by t.name), '[]'::jsonb) as rows from ${BACKUP_OBJECTS} t where t.user_id = $1`, [id]);
  return row.rows as unknown[];
}

/** A made-up record of the account's object in the backup, as a run writes it through the service role. */
async function recordBackup(id: string): Promise<void> {
  const hex = () => createHash("sha256").update(randomUUID()).digest("hex");
  const name = `o/${createHash("sha256").update(randomUUID()).digest("hex").slice(0, 52).replace(/[0189]/g, "a")}`;
  const { error } = await admin.rpc("backup_record", {
    p_user_id: id,
    p_put: [{ kind: "account", item_id: null, name, fingerprint: hex(), content_sha256: hex(), version_id: `4_z${randomUUID()}`, size: "1234" }],
    p_forget: [],
    p_checked: true,
  });
  if (error) throw new Error(`backup_record: ${error.code}`);
  recorded.add(id);
}

/** Every row of one account, in every such table, and its auth.users row. */
async function rowsOf(id: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const table of await userTables()) {
    const [row] = await sql.unsafe(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb) as rows from ${table} t where t.user_id::text = $1`, [id]);
    out[table] = row.rows;
  }
  const [user] = await sql`select to_jsonb(u) as row from auth.users u where u.id = ${id}`;
  out["auth.users"] = user?.row ?? null;
  return out;
}

/** How many rows of one account are left, table by table, only those with any. */
async function leftOf(id: string): Promise<Record<string, number>> {
  const left: Record<string, number> = {};
  for (const table of await userTables()) {
    const [row] = await sql.unsafe(`select count(*)::int as n from ${table} t where t.user_id::text = $1`, [id]);
    if (row.n > 0) left[table] = row.n;
  }
  const [user] = await sql`select count(*)::int as n from auth.users where id = ${id}`;
  if (user.n > 0) left["auth.users"] = user.n;
  return left;
}

/** The actions of the sign-in service's log entries that name the account, by its id or its address, in order of action. */
async function auditActionsOf(id: string, email: string): Promise<string[]> {
  const rows = await sql`
    select a.payload ->> 'action' as action from auth.audit_log_entries a
     where a.payload ->> 'actor_id' = ${id} or a.payload -> 'traits' ->> 'user_id' = ${id}
        or lower(a.payload ->> 'actor_username') = lower(${email}) or lower(a.payload -> 'traits' ->> 'user_email') = lower(${email})
     order by 1`;
  return rows.map((row) => row.action as string);
}

/** How many of the sign-in service's log entries name the account. */
async function auditEntriesOf(id: string, email: string): Promise<number> {
  return (await auditActionsOf(id, email)).length;
}

type Full = TestUser & { email: string; tokenHash: string };

/** An account with one of everything: items of all three kinds, a file, jobs, usage, a token, an import, a tombstone, a key, credit events, request counts, a clean-up row, settings and a Google sign-in in progress. */
async function fullAccount(name: string): Promise<Full> {
  const user = await createUserWithData(name);
  const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
  await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${user.id}, 'note', ${SEALED}, false)`;
  await sql`insert into public.usage (user_id, day, captures) values (${user.id}, (now() at time zone 'utc')::date - 1, 3) on conflict do nothing`;
  // The Play test invitation closed (USE-174): the record goes with the row.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default, play_test_notice_closed) values (${user.id}, false, true) on conflict (user_id) do nothing`;
  await sql`insert into public.imports (user_id, skip_ai) values (${user.id}, false)`;
  await sql`insert into public.item_deletions (user_id, item_id) values (${user.id}, ${randomUUID()})`;
  await sql`insert into public.queue_served (user_id, last_served_at) values (${user.id}, now()) on conflict (user_id) do nothing`;
  await sql`insert into public.image_cleanups (item_id, user_id) values (${user.imageItemId}, ${user.id}) on conflict (item_id) do nothing`;
  await sql`select public.record_ai_credit(${user.id}, false)`;
  await sql`insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
            values (${randomUUID()}, ${user.id}, 'google', 'oauth', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
  const taken = await user.client.rpc("take_request", { p_kind: "search", p_per_minute: 100, p_per_day: 1000 });
  if (taken.error) throw new Error(`take_request: ${taken.error.message}`);
  const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
  await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${tokenHash}, 'delete test')`;
  await recordBackup(user.id);
  await parkQueuedJobs(user);
  return { ...user, email, tokenHash };
}

// ---------------------------------------------------------------------------

describe("deleting an account leaves every other account as it was", () => {
  let a: Full | undefined;
  let b: Full | undefined;
  let c: Full | undefined;
  let d: Full | undefined;

  beforeAll(async () => {
    [a, b] = [await fullAccount("delete-a"), await fullAccount("delete-b")];
    [c, d] = [await fullAccount("delete-c"), await fullAccount("delete-d")];
  });

  afterAll(async () => {
    for (const user of [a, b, c, d]) if (user) await deleteAccount(user.id);
  });

  async function deletesAlone(deleter: Full, keeper: Full) {
    const kept = await rowsOf(keeper.id);
    const keptBackup = await backupRowsOf(keeper.id);
    const deleterBackup = await backupRowsOf(deleter.id);
    expect(keptBackup.length).toBeGreaterThan(0);
    expect(deleterBackup.length).toBeGreaterThan(0);
    const keptAudit = await auditEntriesOf(keeper.id, keeper.email);
    const keptFile = await admin.storage.from("items").download(keeper.filePath);
    if (keptFile.error) throw new Error("download");
    // A positive case for every table: both accounts hold rows in each, so the comparison cannot pass on empty tables.
    const before = await leftOf(deleter.id);
    for (const table of await userTables()) {
      if (["auth.mfa_factors", "auth.mfa_recovery_code_sets", "auth.oauth_authorizations", "auth.oauth_consents", "auth.one_time_tokens", "auth.scim_users", "auth.webauthn_challenges", "auth.webauthn_credentials"].includes(table)) continue;
      // The review account (USE-110) can't delete itself, so no account here is it. Its deletion by the owner takes the mark with it (tests/db/review-account.test.ts).
      if (table === "private.review_account") continue;
      expect(before[table], table).toBeGreaterThan(0);
      expect((kept[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    expect(await auditEntriesOf(deleter.id, deleter.email)).toBeGreaterThan(0);
    expect(keptAudit).toBeGreaterThan(0);

    // Through the Data API, with a session a code opened a moment ago, as the app's server function does.
    const fresh = await signInWithCode(deleter.email);
    const { data, error } = await fresh.rpc("delete_own_account");
    expect(error).toBeNull();
    expect(data).toBe("deleted");

    expect(await leftOf(deleter.id)).toEqual({});
    expect(await auditEntriesOf(deleter.id, deleter.email)).toBe(0);
    // The sign-in emails' count is kept, the code just used included (decision 138).
    expect(await sentEmailsOf(deleter.id)).toBeGreaterThan(0);
    // The backup's record is kept as it was, for the next run to hide its names (decision 156).
    expect(await backupRowsOf(deleter.id)).toEqual(deleterBackup);
    expect(await backupRowsOf(keeper.id)).toEqual(keptBackup);
    expect(await rowsOf(keeper.id)).toEqual(kept);
    expect(await auditEntriesOf(keeper.id, keeper.email)).toBe(keptAudit);
    const after = await admin.storage.from("items").download(keeper.filePath);
    expect(Buffer.from(await after.data!.arrayBuffer()).equals(Buffer.from(await keptFile.data.arrayBuffer()))).toBe(true);

    // The keeper's session and capture token still work.
    const items = await keeper.client.from("items").select("id");
    expect(items.error).toBeNull();
    expect(items.data!.length).toBeGreaterThan(0);
    const saved = await admin.rpc("capture_with_token", tokenSaveArgs(keeper.tokenHash));
    expect(saved.data).toBe("created");
    // The deleter's token is gone with the account.
    expect((await admin.rpc("capture_with_token", tokenSaveArgs(deleter.tokenHash))).data).toBe("unauthorized");
  }

  it("A deletes: every row of B, B's file, session and token stay; nothing of A is left in any table with a user_id", async () => {
    await deletesAlone(a!, b!);
  });

  it("and the other way round: D deletes, C stays", async () => {
    await deletesAlone(d!, c!);
  });

  it("leaves the deleted account's file to the USE-89 sweep, which removes it once it is a day old", async () => {
    // A's file is still in storage, and A's folder now has no account.
    const listed = await admin.storage.from("items").list(a!.id);
    expect(listed.data!.map((entry) => entry.name)).toContain(a!.filePath.split("/")[1]);
    await sql`update storage.objects set created_at = now() - interval '25 hours' where bucket_id = 'items' and name = ${a!.filePath}`;
    const [owner] = await sql`select count(*)::int as n from public.orphan_file_owners(50) o where o = ${a!.id}`;
    expect(owner.n).toBe(1);
    const lines: string[] = [];
    await runOrphanLane({ queue: createQueue(admin), log: createWorkerLogger((line) => void lines.push(line)), now: Date.now }, { open: () => true }, { orphansRemoved: 0, orphansNotRemoved: 0 });
    expect((await admin.storage.from("items").list(a!.id)).data).toEqual([]);
    // B's file is untouched.
    expect((await admin.storage.from("items").download(b!.filePath)).error).toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("who can delete", () => {
  let a: Full | undefined;
  let b: Full | undefined;

  beforeAll(async () => {
    [a, b] = [await fullAccount("delete-who-a"), await fullAccount("delete-who-b")];
  });

  afterAll(async () => {
    for (const user of [a, b]) if (user) await deleteAccount(user.id);
  });

  it("takes no argument: a call that names another account is refused and changes nothing", async () => {
    const before = await rowsOf(b!.id);
    const named = await a!.client.rpc("delete_own_account", { p_user_id: b!.id });
    expect(named.error).not.toBeNull();
    const [args] = await sql`select pg_get_function_identity_arguments('public.delete_own_account'::regproc) as args`;
    expect(args.args).toBe("");
    expect(await rowsOf(b!.id)).toEqual(before);
    expect(await leftOf(a!.id)).not.toEqual({});
  });

  it("cannot be run by a visitor or with the service key, and the private functions by no API role", async () => {
    expect((await anon.rpc("delete_own_account")).error).not.toBeNull();
    expect((await admin.rpc("delete_own_account")).error?.code).toBe("42501");
    const rows = await sql`
      select p.oid::regprocedure::text as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('delete_account_now', 'delete_account', 'forget_sign_in_records')
       order by p.proname`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "private.delete_account(text)", anon: false, authenticated: false, service_role: false },
      { name: "private.delete_account_now(uuid)", anon: false, authenticated: false, service_role: false },
      { name: "private.forget_sign_in_records(uuid,text)", anon: false, authenticated: false, service_role: false },
    ]);
    const [own] = await sql`
      select has_function_privilege('anon', 'public.delete_own_account()', 'execute') as anon,
             has_function_privilege('service_role', 'public.delete_own_account()', 'execute') as service_role,
             has_function_privilege('authenticated', 'public.delete_own_account()', 'execute') as authenticated`;
    expect({ ...own }).toEqual({ anon: false, service_role: false, authenticated: true });
    expect(await leftOf(a!.id)).not.toEqual({});
  });

  it("names the email-code method the local sign-in writes `otp`, the word the function looks for", async () => {
    const claims = await claimsOf(a!.client);
    expect(claims.amr).toEqual([{ method: "otp", timestamp: expect.any(Number) }]);
  });

  describe("needs an email code from the last minute", () => {
    const now = () => Math.floor(Date.now() / 1000);
    const cases: [string, unknown][] = [
      ["a code 11 minutes old", [{ method: "otp", timestamp: now() - 660 }]],
      // QA's finding on USE-105: the browser's own session, 8 minutes after signing in with a code.
      ["a code 8 minutes old", [{ method: "otp", timestamp: now() - 480 }]],
      ["a code 2 minutes old", [{ method: "otp", timestamp: now() - 120 }]],
      ["a Google sign-in only", [{ method: "oauth", timestamp: now() }]],
      ["an app code only", [{ method: "totp", timestamp: now() }]],
      ["no amr", null],
      ["an amr that is a string", "otp"],
      ["a timestamp that is text", [{ method: "otp", timestamp: String(now()) }]],
      ["an entry that is not an object", [1, "otp"]],
    ];

    it.each(cases)("answers too_old for %s, without an error, and deletes nothing", async (_name, amr) => {
      const claims = { ...(await claimsOf(a!.client)), amr };
      const before = await rowsOf(a!.id);
      expect(await deleteAs(sql, claims)).toBe("too_old");
      expect(await rowsOf(a!.id)).toEqual(before);
    });
  });

  it("refuses a session opened 8 minutes ago, even with a sign-in code from a moment ago in its token, and deletes with a new one", async () => {
    const email = `delete-old-session-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const client = await signInWithCode(email);
      const claims = await claimsOf(client);
      // The code in the token is fresh: only the session's own age refuses it.
      expect(Math.floor(Date.now() / 1000) - (claims.amr as { timestamp: number }[])[0].timestamp).toBeLessThan(30);
      await sql`update auth.sessions set created_at = now() - interval '8 minutes' where id = ${claims.session_id}`;
      const before = await rowsOf(id);
      expect((await client.rpc("delete_own_account")).data).toBe("too_old");
      expect(await deleteAs(sql, claims)).toBe("too_old");
      expect(await rowsOf(id)).toEqual(before);

      // A session opened by a new code a moment ago deletes, so the refusal is the session's age.
      expect((await (await signInWithCode(email)).rpc("delete_own_account")).data).toBe("deleted");
      expect(await leftOf(id)).toEqual({});
    } finally {
      await deleteAccount(id);
    }
  });

  it("refuses an ended session", async () => {
    const email = `delete-ended-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const client = await signInWithCode(email);
      const claims = await claimsOf(client);
      expect((await client.auth.signOut({ scope: "local" })).error).toBeNull();
      expect((await client.rpc("delete_own_account")).error).not.toBeNull();
      await expect(deleteAs(sql, claims)).rejects.toMatchObject({ code: "42501" });
      expect(await leftOf(id)).not.toEqual({});
    } finally {
      await deleteAccount(id);
    }
  });

  it("on an account with an authenticator app, refuses a session that gave only the email code, and deletes with one that gave both", async () => {
    const email = `delete-app-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const withApp = await signInWithCode(email);
      const enrolled = await withApp.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
      if (enrolled.error) throw enrolled.error;
      expect((await withApp.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) })).error).toBeNull();

      const emailOnly = await signInWithCode(email);
      const refused = await emailOnly.rpc("delete_own_account");
      expect(refused.error?.code).toBe("second_factor_required");
      await expect(deleteAs(sql, await claimsOf(emailOnly))).rejects.toMatchObject({ code: "42501" });
      expect(await leftOf(id)).not.toEqual({});

      // Both codes, the email code a moment ago: the account goes, its authenticator with it.
      const both = await signInWithCode(email);
      expect((await both.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret, Date.now(), 1) })).error).toBeNull();
      expect((await both.rpc("delete_own_account")).data).toBe("deleted");
      expect(await leftOf(id)).toEqual({});
    } finally {
      await deleteAccount(id);
    }
  });
});

// ---------------------------------------------------------------------------

describe("after deleting", () => {
  it("signs out every other session, and the address finds no account", async () => {
    const email = `delete-after-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const elsewhere = await signInWithCode(email);
      expect((await elsewhere.from("items").select("id")).error).toBeNull();
      const here = await signInWithCode(email);
      expect((await here.rpc("delete_own_account")).data).toBe("deleted");

      // The other device's still-signed token is refused at once (threats 89 and 121).
      expect((await elsewhere.from("items").select("id")).error?.code).toBe("session_ended");
      const refreshed = await elsewhere.auth.refreshSession();
      expect(refreshed.error).not.toBeNull();

      // With sign-ups closed, a code request for the address gets what an unknown address gets.
      const ask = async (address: string) => {
        const response = await fetch(`${local.url}/auth/v1/otp`, {
          method: "POST",
          headers: { apikey: local.anonKey, "content-type": "application/json" },
          body: JSON.stringify({ email: address, create_user: false }),
        });
        return { status: response.status, body: await response.json() };
      };
      expect(await ask(email)).toEqual(await ask(`delete-nobody-${randomUUID()}@example.test`));

      // Made again (as sign-up or the owner makes accounts): a new, empty account with a new id.
      const again = await createAccount(email);
      expect(again).not.toBe(id);
      expect(await leftOf(again)).toEqual({ "auth.identities": 1, "auth.users": 1 });
      await deleteAccount(again);
    } finally {
      await deleteAccount(id);
    }
  });

  it("removes an unclaimed sign-up's log entries with it, which hold the address", async () => {
    const email = `delete-unclaimed-${randomUUID()}@example.test`;
    const invited = await admin.auth.admin.generateLink({ type: "invite", email, options: { data: { tuckaway_sign_up: "2026-12-16" } } });
    const id = invited.data.user!.id;
    try {
      expect((await admin.auth.admin.updateUserById(id, { email_confirm: true })).error).toBeNull();
      await sql`update auth.users set created_at = now() - interval '25 hours' where id = ${id}`;
      expect(await auditEntriesOf(id, email)).toBeGreaterThan(0);
      expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: id })).data).toBe(true);
      expect(await leftOf(id)).toEqual({});
      expect(await auditEntriesOf(id, email)).toBe(0);
    } finally {
      await deleteAccount(id);
    }
  });
});

// ---------------------------------------------------------------------------

describe("the owner's path for a request by email, private.delete_account", () => {
  it("deletes exactly the one account with the address, whatever its case and spaces", async () => {
    const keeper = await fullAccount("delete-owner-keeper");
    const email = `delete-owner-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    try {
      const kept = await rowsOf(keeper.id);
      const [row] = await sql`select private.delete_account(${`  ${email.toUpperCase()} `}) as answer`;
      expect(row.answer).toBe("deleted");
      expect(await leftOf(id)).toEqual({});
      expect(await rowsOf(keeper.id)).toEqual(kept);
    } finally {
      await deleteAccount(id);
      await deleteAccount(keeper.id);
    }
  });

  it("changes nothing for an unknown address, or one that more than one account has", async () => {
    const email = `delete-twice-${randomUUID()}@example.test`;
    const id = await createAccount(email);
    const twin = randomUUID();
    try {
      const [unknown] = await sql`select private.delete_account(${`delete-nobody-${randomUUID()}@example.test`}) as answer`;
      expect(unknown.answer).toBe("not_found");
      // A second row with the address, as single sign-on would make one.
      await sql`insert into auth.users (instance_id, id, aud, role, email, is_sso_user, created_at, updated_at)
                values ('00000000-0000-0000-0000-000000000000', ${twin}, 'authenticated', 'authenticated', ${email}, true, now(), now())`;
      const [ambiguous] = await sql`select private.delete_account(${email}) as answer`;
      expect(ambiguous.answer).toBe("ambiguous");
      const [count] = await sql`select count(*)::int as n from auth.users where id in (${id}, ${twin})`;
      expect(count.n).toBe(2);
    } finally {
      await sql`delete from auth.users where id = ${twin}`;
      await deleteAccount(id);
    }
  });
});

// ---------------------------------------------------------------------------
// Threat 92: deleting while the worker reads one of the account's items.

const ROUNDS = 25;

type Racer = { id: string; email: string; claims: Claims; itemId: string; jobId: string; lockToken: string; imageItemId: string; cleanupToken: string; tokenHash: string };

/** An account with a note whose job a worker holds now (running, with a lock token), an image whose clean-up a worker holds, a queued note, settings and a capture token. */
async function racer(jobKind: "enrich" | "reindex" = "enrich"): Promise<Racer> {
  const email = `delete-race-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  const claims = await claimsOf(await signInWithCode(email));
  const lockToken = randomUUID();
  const cleanupToken = randomUUID();
  // "Don't analyze" at insert queues no job; the job below is the worker's.
  const [item] = await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${id}, 'note', ${SEALED}, true) returning id`;
  await sql`update public.items set skip_ai = false, status = ${jobKind === "reindex" ? "ready" : "pending"} where id = ${item.id}`;
  const [job] = await sql`
    insert into public.jobs (user_id, item_id, kind, priority, status, attempts, lock_token, locked_at, claimed_at)
    values (${id}, ${item.id}, ${jobKind}, ${jobKind === "reindex" ? 1 : 0}, 'running', 1, ${lockToken}, now(), now()) returning id`;
  const imageItemId = randomUUID();
  await sql`insert into public.items (id, user_id, kind, file_path, skip_ai) values (${imageItemId}, ${id}, 'image', ${`${id}/${imageItemId}.png`}, true)`;
  // The image's own clean-up row, as a worker holds it.
  await sql`insert into public.image_cleanups (item_id, user_id, status, locked_at, lock_token) values (${imageItemId}, ${id}, 'running', now(), ${cleanupToken})
            on conflict (item_id) do update set status = 'running', locked_at = now(), lock_token = excluded.lock_token`;
  // A queued note for a claim to find.
  await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${id}, 'note', ${SEALED}, false)`;
  await sql`insert into public.usage (user_id, day) values (${id}, (now() at time zone 'utc')::date) on conflict do nothing`;
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, false)`;
  const tokenHash = createHash("sha256").update(randomUUID()).digest("hex");
  await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${id}, ${tokenHash}, 'race')`;
  return { id, email, claims, itemId: item.id, jobId: job.id, lockToken, imageItemId, cleanupToken, tokenHash };
}

type WorkerCall = { name: string; kind?: "enrich" | "reindex"; run: (tx: postgres.TransactionSql, r: Racer) => Promise<string> };

const WORKER_CALLS: WorkerCall[] = [
  {
    name: "claim_jobs",
    run: async (tx) => {
      const rows = await tx`select job_id from public.claim_jobs(5, 5, 5, 300, array['note'])`;
      return `claimed:${rows.length}`;
    },
  },
  {
    name: "complete_enrich_job",
    run: (tx, r) => completeIn(tx, completeArgs({ job_id: r.jobId, user_id: r.id, lock_token: r.lockToken }, { p_embedding: null, p_embedding_model: null })),
  },
  {
    name: "finish_embed_job",
    kind: "reindex",
    run: async (tx, r) => {
      const [row] = await tx`select public.finish_embed_job(${r.jobId}, ${r.id}, ${r.lockToken}, 'fail', 'ai_error', 0, false, null, null, 5) as answer`;
      return String(row.answer);
    },
  },
  {
    name: "finish_image_cleanup",
    run: async (tx, r) => {
      const [row] = await tx`select public.finish_image_cleanup(${r.imageItemId}, ${r.id}, ${r.cleanupToken}, ${`${r.id}/${r.imageItemId}.png`}, null, false) as answer`;
      return String(row.answer);
    },
  },
  {
    name: "record_ai_credit",
    run: async (tx, r) => {
      await tx`select public.record_ai_credit(${r.id}, true)`;
      return "recorded";
    },
  },
  {
    name: "record_ai_quota",
    run: async (tx, r) => {
      await tx`select public.record_ai_quota(${r.id})`;
      return "recorded";
    },
  },
  {
    name: "job_account_key",
    run: async (tx, r) => {
      const rows = await tx`select kek_id from public.job_account_key(${r.jobId}, ${r.id}, ${r.lockToken}, 'k0', ${Buffer.concat([Buffer.from([1]), Buffer.alloc(60)])})`;
      return `keys:${rows.length}`;
    },
  },
  {
    name: "ai_admit_job",
    run: async (tx, r) => {
      const [row] = await tx`select public.ai_admit_job(${r.id}, ${r.jobId}, ${r.lockToken}, 1000, 100, 10, 0.1, 0.5, 0.02, 1000, 1000, 0.036) as answer`;
      return String(row.answer);
    },
  },
  // Not the worker's, but writers of the account's rows that take a row before the account's lock.
  {
    name: "capture_with_token",
    run: async (tx, r) => {
      const args = tokenSaveArgs(r.tokenHash);
      const [row] = await tx`
        select public.capture_with_token(${args.p_token_hash}, ${args.p_id}, 'note', null, null, ${SEALED}, ${args.p_own_words}::int4[], ${args.p_words_version}::smallint, false, 500) as answer`;
      return String(row.answer);
    },
  },
  {
    name: "a setting change",
    run: async (tx, r) => {
      await tx`update public.user_settings set skip_ai_by_default = true where user_id = ${r.id}`;
      return "changed";
    },
  },
];

/** Run and keep the error code instead of throwing. */
const outcome = (run: Promise<string>) => run.catch((error: { code?: string }) => `error:${error.code ?? "unknown"}`);

/**
 * Open a transaction on `conn`, run `lock` in it, and keep it open until
 * `commit` is called. Resolves once `lock` has run.
 */
async function holdOpen(conn: postgres.Sql, lock: (tx: postgres.TransactionSql) => Promise<string>) {
  let commit!: () => void;
  const gate = new Promise<void>((resolve) => (commit = resolve));
  let held!: (value: string) => void;
  const ready = new Promise<string>((resolve) => (held = resolve));
  const done = outcome(
    conn.begin(async (tx) => {
      const value = await lock(tx);
      held(value);
      await gate;
      return value;
    }),
  );
  const value = await Promise.race([ready, done]);
  return { value, commit: () => (commit(), done) };
}

/** As deleteAs, inside a transaction held open. */
async function deleteIn(tx: postgres.TransactionSql, claims: Claims): Promise<string> {
  await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
  await tx`set local role authenticated`;
  const [row] = await tx`select public.delete_own_account() as answer`;
  await tx`reset role`;
  return row.answer as string;
}

const tally = (outcomes: Record<string, number>, key: string) => void (outcomes[key] = (outcomes[key] ?? 0) + 1);

describe("deleting while the worker works on the account (threat 92)", () => {
  let keeper: Full | undefined;
  const made: string[] = [];

  beforeAll(async () => {
    keeper = await fullAccount("delete-race-keeper");
  });

  afterAll(async () => {
    for (const id of made) await deleteAccount(id);
    if (keeper) await deleteAccount(keeper.id);
  });

  async function newRacer(call: WorkerCall) {
    const r = await racer(call.kind);
    made.push(r.id);
    return r;
  }

  it.each(WORKER_CALLS.map((call) => [call.name, call] as const))(
    "%s: at the same moment, 25 times, the deletion always ends `deleted` (after at most one retry) and nothing of the account is left",
    async (_name, call) => {
      const worker: Record<string, number> = {};
      for (let round = 0; round < ROUNDS; round += 1) {
        const r = await newRacer(call);
        const [deleted, answer] = await Promise.all([outcome(deleteWithRetry(sql, r.claims)), outcome(other.begin((tx) => call.run(tx, r)))]);
        expect(deleted).toBe("deleted");
        tally(worker, answer);
        expect(await leftOf(r.id)).toEqual({});
      }
      // A worker call that lost its account answers "nothing here" or fails its foreign key; it never deadlocks the deletion.
      for (const key of Object.keys(worker)) expect(key).not.toMatch(/40P01|40001/);
    },
    120_000,
  );

  it.each(WORKER_CALLS.map((call) => [call.name, call] as const))("%s first: the deletion waits for it, then deletes everything", async (_name, call) => {
    const r = await newRacer(call);
    const held = await holdOpen(other, (tx) => call.run(tx, r));
    expect(held.value).not.toMatch(/^error:/);
    const deleting = outcome(deleteAs(sql, r.claims));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await held.commit()).not.toMatch(/^error:/);
    expect(await deleting).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  });

  it.each(WORKER_CALLS.map((call) => [call.name, call] as const))("%s after: it waits for the deletion, then finds nothing or fails its foreign key", async (_name, call) => {
    const r = await newRacer(call);
    const held = await holdOpen(other, (tx) => deleteIn(tx, r.claims));
    expect(held.value).toBe("deleted");
    const late = outcome(sql.begin((tx) => call.run(tx, r)));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await held.commit()).toBe("deleted");
    expect(await late).toMatch(/^(claimed:0|stale|gone|recorded|keys:0|unauthorized|changed|error:23503)$/);
    expect(await leftOf(r.id)).toEqual({});
  });

  // The window a race at the same moment rarely meets: the deletion holds the
  // account's jobs and has not reached auth.users yet, and an admission
  // writes the account's credit row (a key-share lock on auth.users) before
  // it waits for the job. Without the admission lock (step 4) Postgres
  // aborts one of the two.
  it("an admission that starts while the deletion holds the jobs waits for the whole deletion", async () => {
    const r = await newRacer(WORKER_CALLS[0]);
    // Holds the usage row, so the deletion stops at step 7 with the jobs taken.
    const usage = await holdOpen(other, async (tx) => {
      await tx`select 1 from public.usage where user_id = ${r.id} for update`;
      return "held";
    });
    const deleting = outcome(deleteAs(sql, r.claims));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const admitting = outcome(third.begin((tx) => WORKER_CALLS.find((call) => call.name === "ai_admit_job")!.run(tx, r)));
    await new Promise((resolve) => setTimeout(resolve, 150));
    await usage.commit();
    expect(await deleting).toBe("deleted");
    expect(await admitting).toMatch(/^(stale|error:23503)$/);
    expect(await leftOf(r.id)).toEqual({});
  });

  it("a claim that runs during the deletion skips the account and still serves the others", async () => {
    const r = await newRacer(WORKER_CALLS[0]);
    const [note] = await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${keeper!.id}, 'note', ${SEALED}, false) returning id`;
    const [job] = await sql`select id from public.jobs where item_id = ${note.id}`;
    const held = await holdOpen(other, (tx) => deleteIn(tx, r.claims));
    expect(held.value).toBe("deleted");
    const claimed = await sql`select job_id, user_id, lock_token from public.claim_jobs(10, 10, 10, 300, array['note'])`;
    expect(claimed.map((row) => row.user_id)).toEqual([keeper!.id]);
    expect(claimed[0].job_id).toBe(job.id);
    expect(await held.commit()).toBe("deleted");
    // The claim's work for the other account finishes.
    const done = await completeIn(sql, completeArgs({ job_id: claimed[0].job_id, user_id: keeper!.id, lock_token: claimed[0].lock_token }, { p_embedding: null, p_embedding_model: null }));
    expect(done).not.toBe("stale");
    expect(await leftOf(r.id)).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Threat 92, USE-168 (decision 171): the account's request counts. A call
// that writes its account's request_counts row twice in one transaction
// takes a key-share lock on auth.users at the second write, because Postgres
// checks the row's foreign key again once the row is the transaction's own;
// verify_capture_token writes the token after its count. The deletion used to
// take both of those before the counts, and QA saw it deadlock with picture
// requests (USE-166). It takes the counts first now, so it waits for such a
// call while it holds nothing.

/** Limits nothing here reaches. */
const NO_LIMIT = 9999999;

/** The step-0 lock of private.delete_account_now, as the migration writes it. */
const COUNTS_FIRST = "perform 1 from private.request_counts r where r.user_id = p_user order by r.kind for update;";

/** The rows private.delete_account_now makes before it locks them (USE-181), at steps 0 and 2, as its migration writes them. */
const COUNTS_MADE = [
  "    -- USE-181: the missing request counts made, then all of them locked (0 in the comment above).",
  "    insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)",
  "    select p_user, k.kind, pg_catalog.now(), 0, (pg_catalog.now() at time zone 'utc')::date, 0",
  "      from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search']) as k(kind)",
  "     order by k.kind",
  "    on conflict (user_id, kind) do nothing;",
].join("\n");
const SETTINGS_MADE = [
  "    -- USE-181: the settings row made if it is missing, then locked (2 in the comment above).",
  "    insert into public.user_settings (user_id, skip_ai_by_default) values (p_user, false)",
  "    on conflict (user_id) do nothing;",
].join("\n");

type Counted = Racer & { tokenId: string };

type CountsCall = {
  name: string;
  /** With the account's claims and role, as the Data API runs it; otherwise as the owner. */
  asAccount: boolean;
  first: (tx: postgres.TransactionSql, r: Counted) => Promise<string>;
  second: (tx: postgres.TransactionSql, r: Counted) => Promise<string>;
};

const imageUnits = (units: number, sent: number) => async (tx: postgres.TransactionSql) => {
  const [row] = await tx`select allowed from public.take_image_units(${units}, ${sent}, ${NO_LIMIT}, ${NO_LIMIT})`;
  return `allowed:${row.allowed}`;
};

/** The racer's picture of 1 MiB as storage records it, planted by counted(): 4 image units. */
const RACER_FILE = { size: 1_048_576, eTag: '"5d41402abc4b2a76b9719d911017c592"', mimetype: "application/octet-stream" };

/** The image route's file count since USE-183 (take_image_file), for the racer's picture: 3 more rate units, then 4 sent. */
const imageFile = async (tx: postgres.TransactionSql, r: Counted) => {
  const [row] = await tx`select outcome from public.take_image_file(${r.imageItemId}::uuid, null, ${NO_LIMIT}, ${NO_LIMIT})`;
  return row.outcome === "allowed" ? "allowed:true" : `outcome:${row.outcome}`;
};

/** Each call split between its two writes, where a deletion can come in. */
const COUNTS_CALLS: CountsCall[] = [
  // The steps of QA's deadlock.mjs: the route's first call, then its second for a file of up to 256 KiB.
  { name: "take_image_units (1, 0) then (0, 1)", asAccount: true, first: imageUnits(1, 0), second: imageUnits(0, 1) },
  // The route's second call for a file over 256 KiB.
  { name: "take_image_units (1, 0) then (1, 2)", asAccount: true, first: imageUnits(1, 0), second: imageUnits(1, 2) },
  // The route's two calls since USE-183: its first count, then the file's own count, for a file over 256 KiB.
  { name: "take_image_units (1, 0) then take_image_file (a file over 256 KiB)", asAccount: true, first: imageUnits(1, 0), second: imageFile },
  {
    name: "take_image_units (1, 0) then take_image_request (1)",
    asAccount: true,
    first: imageUnits(1, 0),
    second: async (tx) => {
      const [row] = await tx`select allowed from public.take_image_request(1, ${NO_LIMIT}, ${NO_LIMIT})`;
      return `allowed:${row.allowed}`;
    },
  },
  // verify_capture_token's two steps: the capture counted, then the token's last use written.
  {
    name: "a token capture's count, then its token",
    asAccount: false,
    first: async (tx, r) => {
      const [row] = await tx`select private.count_request(${r.id}::uuid, 'capture', ${NO_LIMIT}, ${NO_LIMIT}) as wait`;
      return `wait:${row.wait}`;
    },
    second: async (tx, r) => {
      await tx`select private.touch_capture_token(${r.tokenId}::uuid, ${r.id}::uuid)`;
      const [row] = await tx`select last_used_at is not null as touched from public.capture_tokens where id = ${r.tokenId}`;
      return `touched:${row.touched}`;
    },
  },
  // take_request's two steps for a search since USE-109: the search counted,
  // then the day's searches, as its body writes them (pinned below).
  {
    name: "a search's count, then the day's searches",
    asAccount: false,
    first: async (tx, r) => {
      const [row] = await tx`select private.count_request(${r.id}::uuid, 'search', ${NO_LIMIT}, ${NO_LIMIT}) as wait`;
      return `wait:${row.wait}`;
    },
    second: async (tx, r) => {
      const [row] = await tx`
        insert into public.usage (user_id, day, searches) values (${r.id}::uuid, (now() at time zone 'utc')::date, 1)
        on conflict (user_id, day) do update set searches = public.usage.searches + 1
        returning searches > 0 as searched`;
      return `searched:${row.searched}`;
    },
  },
];

type Step = (tx: postgres.TransactionSql) => Promise<string>;

/** The search route's one call (USE-109): take_request counts the search, then adds it to the day's searches. */
const search = async (tx: postgres.TransactionSql) => {
  const [row] = await tx`select allowed from public.take_request('search', ${NO_LIMIT}, ${NO_LIMIT})`;
  return `allowed:${row.allowed}`;
};

/**
 * Run `first` in a transaction on `conn` and keep it open, as holdOpen does;
 * `finish` runs `second` and commits, and resolves with its answer or its
 * error code. Resolves once `first` has run, with its answer and the
 * transaction's process id.
 */
async function holdSteps(conn: postgres.Sql, first: Step, second: Step) {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  let held!: (value: { pid: number; first: string }) => void;
  const ready = new Promise<{ pid: number; first: string }>((resolve) => (held = resolve));
  const done = outcome(
    conn.begin(async (tx) => {
      // A cycle is found after deadlock_timeout (1 s); this only keeps anything else from hanging.
      await tx`set local lock_timeout = '20s'`;
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      held({ pid: pid as number, first: await first(tx) });
      await gate;
      return second(tx);
    }),
  );
  const opened = await Promise.race([ready, done]);
  if (typeof opened === "string") throw new Error(`the held call ended before its second write: ${opened}`);
  return { ...opened, finish: () => (go(), done) };
}

/** holdSteps with a call's two writes, as the account when the call is the Data API's. */
async function holdBetween(conn: postgres.Sql, call: CountsCall, r: Counted) {
  return holdSteps(
    conn,
    async (tx) => {
      if (call.asAccount) {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify(r.claims)}, true)`;
        await tx`set local role authenticated`;
      }
      return call.first(tx, r);
    },
    (tx) => call.second(tx, r),
  );
}

/** A temporary copy of private.delete_account_now in an older order: the statement that makes it, and its name. */
type Control = { sql: string; fn: string };

/**
 * Start `run` on `conn`, in a transaction of its own, with a control's
 * temporary function made first in the same transaction, so that it is on
 * the connection that runs it. Resolves with the transaction's process id
 * just before `run` is sent; `answer` is its answer or its error code.
 */
async function startOn(conn: postgres.Sql, run: Step, control?: Control) {
  let started!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => (started = resolve));
  const answer = outcome(
    conn.begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      if (control) await tx.unsafe(control.sql);
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      started(pid as number);
      return run(tx);
    }),
  );
  const pid = await Promise.race([ready, answer]);
  if (typeof pid === "string") throw new Error(`the call ended before it was sent: ${pid}`);
  return { pid, answer };
}

/** A deletion of the account on `sql`, as the owner, started as startOn starts it: private.delete_account_now, or the control's temporary function. */
async function startDeletion(id: string, control?: Control) {
  return startOn(
    sql,
    async (tx) => {
      const [row] = control ? await tx.unsafe(`select ${control.fn}($1::uuid) as answer`, [id]) : await tx`select private.delete_account_now(${id}::uuid) as answer`;
      return row.answer as string;
    },
    control,
  );
}

/**
 * The held call's first write on `other`; a deletion on `sql`, once it waits
 * for that call; then the call's second write and commit. Resolves with the
 * call's answer and the deletion's, each an error code when it failed.
 */
async function heldThroughDeletion(call: CountsCall, r: Counted, control?: Control): Promise<[string, string]> {
  const held = await holdBetween(other, call, r);
  try {
    expect(held.first).toMatch(/^(allowed:true|wait:0)$/);
    const deleting = await startDeletion(r.id, control);
    await blockedBy(third, deleting.pid, held.pid, deleting.answer, { what: "the deletion" });
    return await Promise.all([held.finish(), deleting.answer]);
  } finally {
    // Ends the held call when a step above failed too, so that the next case finds `other` free.
    await held.finish();
  }
}

/** private.delete_account_now as it is now, without the step-0 lock or the rows it makes there: the order before USE-168, as a temporary function. */
async function withoutCountsFirst(): Promise<Control> {
  const [row] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
  const body = row.prosrc as string;
  expect(body.split(COUNTS_MADE)).toHaveLength(2);
  expect(body.split(COUNTS_FIRST)).toHaveLength(2);
  const old = body
    .replace(COUNTS_MADE, "")
    .split("\n")
    .filter((line) => line.trim() !== COUNTS_FIRST)
    .join("\n");
  expect(old).not.toContain("private.request_counts");
  expect(old).not.toContain("$old$");
  return {
    sql: `create or replace function pg_temp.delete_account_without_counts(p_user uuid) returns text language plpgsql set search_path = '' as $old$${old}$old$`,
    fn: "pg_temp.delete_account_without_counts",
  };
}

describe("a deletion and the account's request counts (USE-168, threat 92)", () => {
  const made: string[] = [];

  afterAll(async () => {
    // A control round whose deletion was the side aborted leaves its account.
    for (const id of made) await deleteAccount(id);
    // An account's deletion leaves its files to the sweep: the planted records go here.
    await sql.begin(async (tx) => {
      await tx`select set_config('storage.allow_delete_query', 'true', true)`;
      await tx`delete from storage.objects where bucket_id = 'items' and split_part(name, '/', 1) = any(${made})`;
    });
  });

  /**
   * A racer() account with its request_counts rows, capture, image and
   * search, each made and committed before the case, so that the held call
   * writes a row the deletion locks at step 0. Without them the call would
   * make the row, which the deletion meets at its insert instead (USE-181;
   * the account's first counted capture and its first counted search, tested
   * below). Its token has never been used, so a capture writes it. Its
   * picture has storage's record of a 1 MiB file, with no file behind it, so
   * the file's count lets it in (USE-183). racer() made its usage row for
   * today, so a search adds to that row, as every search after an account's
   * first that day does.
   */
  async function counted(): Promise<Counted> {
    const r = await racer();
    made.push(r.id);
    await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${`${r.id}/${r.imageItemId}.png`}, ${sql.json(RACER_FILE)})`;
    await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(r.claims)}, true)`;
      await tx`set local role authenticated`;
      await tx`select * from public.take_image_units(1, 0, ${NO_LIMIT}, ${NO_LIMIT})`;
    });
    await sql`select private.count_request(${r.id}::uuid, 'capture', ${NO_LIMIT}, ${NO_LIMIT})`;
    await sql`select private.count_request(${r.id}::uuid, 'search', ${NO_LIMIT}, ${NO_LIMIT})`;
    const rows = await sql`select kind from private.request_counts where user_id = ${r.id} order by kind`;
    expect(rows.map((row) => row.kind)).toEqual(["capture", "image", "search"]);
    const [token] = await sql`select id, last_used_at from public.capture_tokens where user_id = ${r.id}`;
    expect(token.last_used_at).toBeNull();
    return { ...r, tokenId: token.id as string };
  }

  it.each(COUNTS_CALLS.map((call) => [call.name, call] as const))(
    "%s, held open between its writes until the deletion waits for it: neither side deadlocks, and the deletion ends `deleted`",
    async (_name, call) => {
      const r = await counted();
      const [second, deleted] = await heldThroughDeletion(call, r);
      expect(second).toMatch(/^(allowed:true|touched:true|searched:true)$/);
      expect(deleted).toBe("deleted");
      expect(await leftOf(r.id)).toEqual({});
    },
    60_000,
  );

  // The negative control: the same steps against the deletion with the step-0
  // lock taken out, made from the function as it is now, so that every run
  // shows the steps reach the cycle, and this fails if the lock is removed.
  it.each(COUNTS_CALLS.map((call) => [call.name, call] as const))(
    "%s, against the deletion without the counts lock: they deadlock, and Postgres aborts one side",
    async (_name, call) => {
      const control = await withoutCountsFirst();
      const r = await counted();
      const [second, deleted] = await heldThroughDeletion(call, r, control);
      // Either side may be the one aborted: the one whose deadlock check finds the cycle.
      if (deleted === "error:40P01") {
        expect(second).toMatch(/^(allowed:true|touched:true|searched:true)$/);
      } else {
        expect(second).toBe("error:40P01");
        expect(deleted).toBe("deleted");
      }
    },
    60_000,
  );

  it("a deletion, three picture counts, a search and a token capture of the account at the same moment, 25 times: always `deleted`, and never a deadlock", async () => {
    const seen: Record<string, number> = {};
    // Two of the route's file counts since USE-183, and the second call of the
    // app before it; and since USE-109, a search, whose count adds to the day's searches.
    const calls: ((tx: postgres.TransactionSql, r: Counted) => Promise<string>)[] = [imageFile, search, imageUnits(1, 2), imageFile];
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await counted();
      const pictures = async () => {
        const answers: string[] = [];
        for (const call of calls) {
          answers.push(
            await outcome(
              other.begin(async (tx) => {
                await tx`set local lock_timeout = '20s'`;
                await tx`select set_config('request.jwt.claims', ${JSON.stringify(r.claims)}, true)`;
                await tx`set local role authenticated`;
                return call(tx, r);
              }),
            ),
          );
        }
        return answers;
      };
      const [deleted, counts, capture] = await Promise.all([
        outcome(
          sql.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select private.delete_account_now(${r.id}::uuid) as answer`;
            return row.answer as string;
          }),
        ),
        pictures(),
        outcome(
          third.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select user_id from public.verify_capture_token(${r.tokenHash}, ${NO_LIMIT}, ${NO_LIMIT})`;
            return row.user_id === r.id ? "found" : row.user_id === null ? "none" : "another account";
          }),
        ),
      ]);
      expect(deleted).toBe("deleted");
      for (const answer of [...counts, capture]) tally(seen, answer);
      expect(await leftOf(r.id)).toEqual({});
    }
    // A call that came after the deletion fails its foreign key, or finds no token or no picture; none deadlocks.
    expect(Object.keys(seen).filter((key) => !/^(allowed:true|found|none|outcome:missing|error:23503)$/.test(key))).toEqual([]);
  }, 120_000);

  it("keeps its owner's rights and its pinned search path", async () => {
    const [row] = await sql`select prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    expect({ ...row }).toEqual({ definer: true, config: ['search_path=""'] });
  });

  // Each of these must take the account's row as the first lock of a call of
  // its own (decision 171), or it can meet a deletion in a cycle again. A new
  // writer fails this test until it is checked against that order.
  it("names every function that writes request_counts", async () => {
    const rows = await sql`
      select n.nspname || '.' || p.proname as name, p.prosrc as body
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private')`;
    const writes = /\b(insert\s+into|update|delete\s+from|merge\s+into)\s+private\.request_counts\b|\bprivate\.(count_request|count_request_units|count_image_sent)\s*\(/i;
    const writers = rows.filter((row) => writes.test((row.body as string).replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, ""))).map((row) => row.name as string);
    expect([...new Set(writers)].sort()).toEqual([
      "private.count_image_sent",
      "private.count_request",
      "private.count_request_units",
      // USE-181: it makes the account's missing rows, then locks them all, as its step 0.
      "private.delete_account_now",
      // USE-262: its first lock follows the deletion's step 0 (decision 171).
      "private.stop_account",
      "public.count_file_read",
      // USE-110: its count first, after reads that lock nothing, then the store on the mark's row (below).
      "public.review_sign_in",
      "public.take_image_file",
      "public.take_image_request",
      "public.take_image_units",
      "public.take_request",
      // USE-115: its reads lock nothing; its first lock is the account's image row, made if there is none.
      "public.take_small_image_file",
      "public.verify_capture_token",
    ]);
  });

  // USE-110: the review sign-in's first lock is the account's request_counts
  // row, taken by its count after reads that lock nothing. Its one other lock
  // and write is the store, on the mark's row, which a deletion takes only
  // with the account, after the counts (tests/db/review-account.test.ts races
  // the two).
  it("lets review_sign_in write its count first, then the store on the mark's row, and nothing else", async () => {
    const [row] = await sql`select prosrc as body from pg_proc where oid = 'public.review_sign_in(text)'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body.match(/\bprivate\.count_request\s*\(/g)).toHaveLength(1);
    expect(body.match(/\bfor\s+(update|no\s+key\s+update|share|key\s+share)\b/gi)).toEqual(["for update"]);
    expect(body.match(/\b(insert\s+into|update|delete\s+from|merge\s+into)\s+[a-z_.]+/gi)).toEqual(["update private.review_account"]);
    const count = body.search(/\bprivate\.count_request\s*\(/);
    const lock = body.search(/\bfrom\s+private\.review_account\s+r\s+where\s+r\.user_id\s*=\s*v_user\s+for\s+update\b/i);
    expect(lock).toBeGreaterThan(count);
    expect(body.search(/\bupdate\s+private\.review_account\b/)).toBeGreaterThan(lock);
    expect(body).not.toMatch(/\bprivate\.(count_request_units|count_image_sent)\b/);
  });

  // USE-109: take_request's first lock is the account's request_counts row,
  // taken by its count; a search it lets through then adds to the account's
  // usage row for the day, which a deletion takes only after the counts. The
  // held case above splits a search at the same place.
  it("lets take_request write its count first, then a search's usage row, and nothing else", async () => {
    const [row] = await sql`select prosrc as body from pg_proc where oid = 'public.take_request(text,integer,integer)'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body.match(/\bprivate\.count_request\s*\(/g)).toHaveLength(1);
    expect(body.match(/\bfor\s+(update|no\s+key\s+update|share|key\s+share)\b/gi)).toBeNull();
    expect(body.match(/\b(insert\s+into|update|delete\s+from|merge\s+into)\s+[a-z_.]+/gi)).toEqual(["insert into public.usage", "update set"]);
    const count = body.search(/\bprivate\.count_request\s*\(/);
    expect(body.search(/\binsert\s+into\s+public\.usage\b/)).toBeGreaterThan(count);
    expect(body.replace(/\s+/g, " ")).toContain(
      "insert into public.usage (user_id, day, searches) values (v_user, (pg_catalog.now() at time zone 'utc')::date, 1) on conflict (user_id, day) do update set searches = public.usage.searches + 1;",
    );
    expect(body).not.toMatch(/\bprivate\.(count_request_units|count_image_sent)\b/);
  });
});

// ---------------------------------------------------------------------------
// USE-237 (threat 233, decision 206): the deletion clears the two sign-in
// tables that do not cascade from the account, the service's log and its
// Google sign-ins in progress, right after `delete from auth.users`, not
// before. A sign-in service transaction that the deletion waits for there,
// because it holds the account's row or a row the cascade deletes, has
// committed by then, and the clearing sees its rows; cleared first, they
// stayed, and clearing first could deadlock with a Google sign-in's last
// step. The held cases follow QA's method (USE-168 comment acd3afcb), each
// against the function as built and then against a control in the old order,
// made from the function as it is now. The service's steps are those of its
// source at v2.199.0, the local stack's, as arch207's plan cites them
// (comment fbd49d12 on USE-237).

/** The lines of private.delete_account_now that USE-237 moved, as its migration writes them. */
const DELETE_RETURNING = "delete from auth.users u where u.id = p_user returning u.email into v_email;";
const FORGET = "perform private.forget_sign_in_records(p_user, v_email);";
const FORGET_MARKER = "-- USE-237: the sign-in records after the account (9 in the comment above).";

/** private.delete_account_now as it is now, with the sign-in records cleared before the account: the order before USE-237, as a temporary function. */
async function clearingFirst(): Promise<Control> {
  const [row] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
  const body = row.prosrc as string;
  for (const line of [DELETE_RETURNING, FORGET, FORGET_MARKER]) expect(body.split(line)).toHaveLength(2);
  const old = body
    .split("\n")
    .filter((line) => line.trim() !== FORGET && line.trim() !== FORGET_MARKER)
    .map((line) => {
      if (line.trim() !== DELETE_RETURNING) return line;
      const indent = line.slice(0, line.indexOf(DELETE_RETURNING));
      return ["select u.email into v_email from auth.users u where u.id = p_user;", FORGET, "delete from auth.users u where u.id = p_user;"].map((step) => indent + step).join("\n");
    })
    .join("\n");
  expect(old).not.toContain("$old$");
  return {
    sql: `create or replace function pg_temp.delete_account_clearing_first(p_user uuid) returns text language plpgsql set search_path = '' as $old$${old}$old$`,
    fn: "pg_temp.delete_account_clearing_first",
  };
}

type LogAccount = { id: string; email: string };

/** A row of the sign-in service's log, as the service writes one (models/audit_log_entry.go:117–131, 180–186), with the account as its actor. */
async function serviceLog(tx: postgres.TransactionSql, a: LogAccount, action: string, logType: string, traits?: Record<string, string>) {
  const payload = { actor_id: a.id, actor_via_sso: false, actor_username: a.email, action, log_type: logType, ...(traits && { traits }) };
  await tx`insert into auth.audit_log_entries (instance_id, id, payload, created_at, ip_address)
           values ('00000000-0000-0000-0000-000000000000', ${randomUUID()}, ${tx.json(payload)}, now(), '')`;
}

/**
 * The sign-in service's request that waits for a lock `holder` holds: the
 * service connects as supabase_auth_admin, these tests as postgres. Asked on
 * `third` (helpers.ts, since USE-228).
 */
const serviceBlockedBy = (holder: number, ended: Promise<string>): Promise<number> => waiterOf(third, holder, ended);

/** What a call to the sign-in service answered: "session", or its error's status and code; never the session itself. */
const answered = (call: Promise<AuthResponse>) =>
  call.then(
    ({ data, error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : data.session ? "session" : "no session"),
    (error: Error) => `threw:${error.name}`,
  );

/** A client of its own, as a device that has not signed in. */
const device = () => createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });

/** A sign-in code for the address, as the app's sign-in asks for one, without sending mail. */
async function codeFor(email: string): Promise<string> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign-in code: ${link.error?.message}`);
  return code;
}

/** private.delete_account_now on `sql`, as the owner, in a transaction of its own: its answer or its error code. */
const deletion = (id: string) =>
  outcome(
    sql.begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      const [row] = await tx`select private.delete_account_now(${id}::uuid) as answer`;
      return row.answer as string;
    }),
  );

/**
 * private.delete_account_now on `sql`, as the owner, in a transaction kept
 * open until `commit` is called. Resolves once the function has returned,
 * with the transaction's process id and its answer.
 */
async function openDeletion(id: string) {
  let pid = 0;
  const held = await holdOpen(sql, async (tx) => {
    await tx`set local lock_timeout = '20s'`;
    const [row] = await tx`select pg_backend_pid() as pid, private.delete_account_now(${id}::uuid) as answer`;
    pid = row.pid as number;
    return row.answer as string;
  });
  return { pid, answer: held.value, commit: held.commit };
}

/** A signed-in device's one live refresh token, as the sign-in service stores it: its row's id and its session. */
type Token = { id: string; session: string };

async function tokenOf(client: SupabaseClient): Promise<Token> {
  const { session_id: session } = await claimsOf(client);
  const rows = await sql`select id::text as id from auth.refresh_tokens where session_id = ${session} and not revoked`;
  expect(rows).toHaveLength(1);
  return { id: rows[0].id as string, session };
}

/** A renewal's step 2 (stand-in): its token, then its session, each `for update skip locked` (models/user.go:846, models/sessions.go:288). */
async function takeToken(tx: postgres.TransactionSql, t: Token): Promise<string> {
  const tokens = await tx`select 1 from auth.refresh_tokens where id = ${t.id} for update skip locked`;
  const sessions = await tx`select 1 from auth.sessions where id = ${t.session} for update skip locked`;
  return `tokens:${tokens.length} sessions:${sessions.length}`;
}

/** Its step 3 up to the old token's revoke (stand-in): two log rows (tokens/service.go:412, models/refresh_token.go:71), then the revoke (76), where refresh_takes_account_first takes the account's row. */
async function revokeToken(tx: postgres.TransactionSql, a: LogAccount, t: Token): Promise<void> {
  await serviceLog(tx, a, "token_refreshed", "token");
  await serviceLog(tx, a, "token_revoked", "token");
  await tx`update auth.refresh_tokens set revoked = true, updated_at = now() where id = ${t.id}`;
}

/** The rest of it (stand-in): the new token, with the old one as its parent (models/refresh_token.go:201), the account's row (205), then the session (tokens/service.go:629). */
async function swapToken(tx: postgres.TransactionSql, a: LogAccount, t: Token): Promise<void> {
  await tx`insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, parent, session_id)
           select instance_id, ${randomUUID()}, user_id, false, now(), now(), token, session_id from auth.refresh_tokens where id = ${t.id}`;
  await tx`update auth.users set last_sign_in_at = now(), updated_at = now() where id = ${a.id}`;
  await tx`update auth.sessions set updated_at = now() where id = ${t.session}`;
}

/**
 * A device as `device` makes one, which also counts the sign-in service's
 * answers to its renewals: the status, and the error code of a refusal.
 * The sign-in library tries a renewal again after a 500 (auth-js,
 * src/lib/fetch.ts), so its own answer never shows one. A successful
 * answer's body, which holds the session, is never read.
 */
/**
 * pg_stat_database's deadlock count for this database, once it has held still
 * for 11 s. A backend reports its count when a transaction ends, at most once
 * a second, and an idle one within 10 s, so a deadlock just before the call is
 * in it by then, whichever side Postgres aborted. Database test files run one
 * at a time, so only this file moves it.
 */
async function settledDeadlocks(): Promise<number> {
  let seen = -1;
  let since = 0;
  for (;;) {
    const [{ deadlocks }] = await sql<{ deadlocks: string }[]>`select deadlocks::text from pg_stat_database where datname = current_database()`;
    if (Number(deadlocks) !== seen) [seen, since] = [Number(deadlocks), Date.now()];
    else if (Date.now() - since >= 11_000) return seen;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

function countingDevice(served: Record<string, number>) {
  const counting: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (String(input instanceof Request ? input.url : input).includes("grant_type=refresh_token")) {
      // The library asks for the service's 2024-01-01 answers, which name the error in `code`.
      const refused = res.ok ? undefined : ((await res.clone().json().catch(() => ({}))) as { code?: unknown });
      tally(served, refused ? `${res.status}:${typeof refused.code === "string" ? refused.code : "none"}` : String(res.status));
    }
    return res;
  };
  return createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: counting } });
}

describe("the sign-in log and Google sign-ins in progress, cleared after the account (USE-237, threat 233)", () => {
  const made: LogAccount[] = [];
  const flows: string[] = [];

  afterAll(async () => {
    // A control whose deletion was the side aborted leaves its account, and a case that failed may leave one.
    const left = await sql`select id from auth.users where id = any(${made.map((a) => a.id)}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
    // The controls, and what the deletion cannot clear, leave the sign-in service's rows naming the account.
    for (const a of made) await sql`select private.forget_sign_in_records(${a.id}::uuid, ${a.email})`;
    await sql`delete from auth.flow_state where id = any(${flows}::uuid[])`;
  });

  /** An account of its own for each case, at a made-up address. */
  async function logAccount(): Promise<LogAccount> {
    const email = `delete-log-${randomUUID()}@example.test`;
    const a = { id: await createAccount(email), email };
    made.push(a);
    return a;
  }

  /** A Google sign-in in progress, committed, as the service's /authorize makes it (api/external.go:107–129): with no account, or with the account's id, as after Google's answer. */
  async function googleSignIn(userId: string | null): Promise<string> {
    const id = randomUUID();
    flows.push(id);
    await sql`insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
              values (${id}, ${userId}, 'google', 'oauth', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
    return id;
  }

  /**
   * Stand-in steps of the sign-in service, on `other`: `first` runs in a
   * transaction held open, and must answer `held`; a deletion starts on
   * `sql`, and once it waits for that transaction, `then` runs and commits.
   * Resolves with the steps' answer and the deletion's, each an error code
   * when it failed. They run as `postgres`, not as the service's role: the
   * local stack's `postgres` is no superuser and may not switch to
   * supabase_auth_admin (42501). The row locks are the same, and no trigger
   * these steps fire looks at the role.
   */
  async function standIn(a: LogAccount, steps: { first: Step; held: string; then: Step }, control?: Control): Promise<[string, string]> {
    const service = await holdSteps(other, steps.first, steps.then);
    try {
      expect(service.first).toBe(steps.held);
      const deleting = await startDeletion(a.id, control);
      await blockedBy(third, deleting.pid, service.pid, deleting.answer, { what: "the deletion" });
      return await Promise.all([service.finish(), deleting.answer]);
    } finally {
      // Ends the held steps when a step above failed too, so that the next case finds `other` free.
      await service.finish();
    }
  }

  const committed: Step = async () => "committed";

  type Held = {
    name: string;
    /** Hold the service's work open until the deletion waits for it, then let both finish: their answers. */
    run: (a: LogAccount, control?: Control) => Promise<[string, string]>;
    /** What the held work answers. */
    answers: string;
    /** What the deletion that clears first leaves of the account: its rows, table by table, and its log rows' actions. */
    clearedFirst: { left: Record<string, number>; actions: string[] };
  };

  const HELD: Held[] = [
    {
      // C1. The service's own code check holds the account's row (models/user.go:723) and waits to delete the code (727), which `other` holds, before it logs `login` (api/verify.go:396).
      name: "a code check by the sign-in service itself, held at its one-time code",
      run: async (a, control) => {
        const code = await codeFor(a.email);
        const [codes] = await sql`select count(*)::int as n from auth.one_time_tokens where user_id = ${a.id}`;
        expect(codes.n).toBe(1);
        const lock = await holdSteps(other, async (tx) => `codes:${(await tx`select 1 from auth.one_time_tokens where user_id = ${a.id} for update`).length}`, committed);
        try {
          expect(lock.first).toBe("codes:1");
          const signingIn = answered(device().auth.verifyOtp({ email: a.email, token: code, type: "email" }));
          const service = await serviceBlockedBy(lock.pid, signingIn);
          const deleting = await startDeletion(a.id, control);
          await blockedBy(third, deleting.pid, service, deleting.answer, { what: "the deletion" });
          expect(await lock.finish()).toBe("committed");
          return await Promise.all([signingIn, deleting.answer]);
        } finally {
          await lock.finish();
        }
      },
      answers: "session",
      clearedFirst: { left: {}, actions: ["login"] },
    },
    {
      // C2. A refresh locks its session (models/sessions.go:288), then logs (tokens/service.go:412, models/refresh_token.go:71). The deletion waits in its cascade, at the session, so the clearing must come after the whole delete statement.
      name: "a refresh (stand-in), held with its session",
      run: async (a, control) => {
        await signInWithCode(a.email);
        return standIn(
          a,
          {
            first: async (tx) => {
              const sessions = await tx`select 1 from auth.sessions where user_id = ${a.id} for update`;
              await serviceLog(tx, a, "token_refreshed", "token");
              await serviceLog(tx, a, "token_revoked", "token");
              return `sessions:${sessions.length}`;
            },
            held: "sessions:1",
            then: committed,
          },
          control,
        );
      },
      answers: "committed",
      clearedFirst: { left: {}, actions: ["token_refreshed", "token_revoked"] },
    },
    {
      // C3. A Google sign-in's return writes the account's row (api/external.go:414) and logs `login` (479), then takes its flow-state row and fills it with the account's id and Google's tokens (236, 242–248). Its identity update (411) is left out: the database's Google rule needs a Gmail address, and the account's row holds the deletion.
      name: "a Google sign-in's return (stand-in), held with the account's row",
      run: async (a, control) => {
        const flow = await googleSignIn(null);
        return standIn(
          a,
          {
            first: async (tx) => {
              await tx`update auth.users set raw_user_meta_data = raw_user_meta_data where id = ${a.id}`;
              await serviceLog(tx, a, "login", "account", { provider: "google" });
              const taken = await tx`select 1 from auth.flow_state where id = ${flow} for update skip locked`;
              await tx`update auth.flow_state set user_id = ${a.id}, provider_access_token = 'made-up', provider_refresh_token = 'made-up', auth_code_issued_at = now() where id = ${flow}`;
              return `flows:${taken.length}`;
            },
            held: "flows:1",
            then: committed,
          },
          control,
        );
      },
      answers: "committed",
      clearedFirst: { left: { "auth.flow_state": 1 }, actions: ["login"] },
    },
  ];

  /**
   * C4. A Google sign-in's last step, the code exchange (stand-in): it logs
   * `login` (api/token.go:334), makes its session (tokens/service.go:901, a
   * key-share lock on auth.users) and writes the account's row (905); then,
   * once the deletion waits for it, it deletes its flow-state row
   * (api/token.go:350). The account has no sign-up mark, so the sign-up
   * claim's trigger does not fire.
   */
  async function lastStep(a: LogAccount, control?: Control): Promise<[string, string]> {
    const flow = await googleSignIn(a.id);
    return standIn(
      a,
      {
        first: async (tx) => {
          await serviceLog(tx, a, "login", "account");
          await tx`insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), ${a.id}, now(), now(), 'aal1')`;
          await tx`update auth.users set last_sign_in_at = now() where id = ${a.id}`;
          return "signed in";
        },
        held: "signed in",
        then: async (tx) => `flows:${(await tx`delete from auth.flow_state where id = ${flow} returning id`).length}`,
      },
      control,
    );
  }

  it.each(HELD.map((c) => [c.name, c] as const))(
    "%s until the deletion waits for it: the deletion ends `deleted`, and no row names the account",
    async (_name, c) => {
      const a = await logAccount();
      const [held, deleted] = await c.run(a);
      expect(held).toBe(c.answers);
      expect(deleted).toBe("deleted");
      expect(await leftOf(a.id)).toEqual({});
      expect(await auditActionsOf(a.id, a.email)).toEqual([]);
    },
    60_000,
  );

  // The negative control: the same steps against the deletion that clears
  // first, made from the function as it is now, so that every run shows the
  // steps leave their rows behind on main, and this fails if the clearing
  // moves back.
  it.each(HELD.map((c) => [c.name, c] as const))(
    "%s, against the deletion that clears first: the rows it wrote while the deletion waited stay",
    async (_name, c) => {
      const control = await clearingFirst();
      const a = await logAccount();
      const [held, deleted] = await c.run(a, control);
      expect(held).toBe(c.answers);
      expect(deleted).toBe("deleted");
      expect(await leftOf(a.id)).toEqual(c.clearedFirst.left);
      expect(await auditActionsOf(a.id, a.email)).toEqual(c.clearedFirst.actions);
    },
    60_000,
  );

  it("a Google sign-in's last step (stand-in), held between its session and the deletion of its flow-state row: it finishes, the deletion ends `deleted`, and no row names the account", async () => {
    const a = await logAccount();
    const [exchanged, deleted] = await lastStep(a);
    expect(exchanged).toBe("flows:1");
    expect(deleted).toBe("deleted");
    expect(await leftOf(a.id)).toEqual({});
    expect(await auditActionsOf(a.id, a.email)).toEqual([]);
  }, 60_000);

  // Its control adds one deadlock to every run: the deletion that clears
  // first holds the flow-state row while it waits for the account's row, and
  // the last step holds the account's row while it waits for the flow-state row.
  it("the same last step against the deletion that clears first: they deadlock, and Postgres aborts one side", async () => {
    const control = await clearingFirst();
    const a = await logAccount();
    const [exchanged, deleted] = await lastStep(a, control);
    // Either side may be the one aborted: the one whose deadlock check finds the cycle.
    if (deleted === "error:40P01") {
      expect(exchanged).toBe("flows:1");
    } else {
      expect(exchanged).toBe("error:40P01");
      expect(deleted).toBe("deleted");
    }
  }, 60_000);

  it("a sign-out sent from another device while the deletion is open keeps its one `logout` row, which the deletion cannot clear (threat 233)", async () => {
    const a = await logAccount();
    const elsewhere = await signInWithCode(a.email);
    const open = await openDeletion(a.id);
    try {
      expect(open.answer).toBe("deleted");
      // It logs first (api/logout.go:47), then waits to delete the sessions, which the deletion holds (models/sessions.go:364–366).
      const signingOut = elsewhere.auth.signOut().then(({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "signed out"));
      await serviceBlockedBy(open.pid, signingOut);
      expect(await open.commit()).toBe("deleted");
      // The sessions are gone by then, and the service does not check that its delete found any.
      expect(await signingOut).toBe("signed out");
    } finally {
      await open.commit();
    }
    expect(await leftOf(a.id)).toEqual({});
    expect(await auditActionsOf(a.id, a.email)).toEqual(["logout"]);
  }, 60_000);

  // A session's renewal (stand-in) against the deletion, at each point of
  // its order (refresh_takes_account_first). R2's control adds one deadlock
  // to every run.
  // A new account's deletion makes its request counts and settings row
  // first (USE-181), each of which takes a key share on the account's row
  // beside the renewal's; one whose rows exist makes none.
  it.each([
    ["new", false],
    ["whose request counts and settings exist", true],
  ] as const)("R1. a renewal (stand-in) that revokes its old token before the deletion of an account %s starts: the deletion waits for it, it commits, the deletion ends `deleted`, and no token, session or log row names the account", async (_name, wasUsed) => {
    const a = await logAccount();
    if (wasUsed) {
      for (const made of [COUNTS_MADE, SETTINGS_MADE]) await sql.unsafe(made.replaceAll("p_user", "$1::uuid"), [a.id]);
      expect(await sql`select kind from private.request_counts where user_id = ${a.id}`).toHaveLength(6);
    }
    const t = await tokenOf(await signInWithCode(a.email));
    const renewed = await standIn(a, {
      first: async (tx) => {
        const taken = await takeToken(tx, t);
        await revokeToken(tx, a, t);
        return taken;
      },
      held: "tokens:1 sessions:1",
      then: async (tx) => {
        await swapToken(tx, a, t);
        return "committed";
      },
    });
    expect(renewed).toEqual(["committed", "deleted"]);
    expect(await leftOf(a.id)).toEqual({});
    expect(await auditActionsOf(a.id, a.email)).toEqual([]);
  }, 60_000);

  it("R2. a renewal (stand-in) that holds its token and session when the deletion's cascade reaches them: its revoke is refused at once with 55P03, the deletion ends `deleted`, and no row names the account", async () => {
    const a = await logAccount();
    const t = await tokenOf(await signInWithCode(a.email));
    const renewed = await standIn(a, {
      first: (tx) => takeToken(tx, t),
      held: "tokens:1 sessions:1",
      then: async (tx) => {
        await revokeToken(tx, a, t);
        await swapToken(tx, a, t);
        return "committed";
      },
    });
    expect(renewed).toEqual(["error:55P03", "deleted"]);
    expect(await leftOf(a.id)).toEqual({});
    expect(await auditActionsOf(a.id, a.email)).toEqual([]);
  }, 60_000);

  // As the service would renew without the trigger's lock: it goes on to the
  // account's row, which the deletion has deleted, while the deletion's
  // cascade waits for its session. This shows R2 reaches the cycle.
  it("R2 without the revoke: the renewal (stand-in) waits for the account's row while the deletion's cascade waits for its session, and Postgres aborts one side", async () => {
    const a = await logAccount();
    const t = await tokenOf(await signInWithCode(a.email));
    const [renewed, deleted] = await standIn(a, {
      first: (tx) => takeToken(tx, t),
      held: "tokens:1 sessions:1",
      then: async (tx) => {
        await tx`update auth.users set last_sign_in_at = now(), updated_at = now() where id = ${a.id}`;
        return "committed";
      },
    });
    // Either side may be the one aborted: the one whose deadlock check finds the cycle.
    if (deleted === "error:40P01") {
      expect(renewed).toBe("committed");
    } else {
      expect(renewed).toBe("error:40P01");
      expect(deleted).toBe("deleted");
    }
  }, 60_000);

  it("R3. a renewal (stand-in) after the deletion's cascade: its lookups, which skip locked rows, find neither its token nor its session, and the deletion ends `deleted`", async () => {
    const a = await logAccount();
    const t = await tokenOf(await signInWithCode(a.email));
    const open = await openDeletion(a.id);
    try {
      expect(open.answer).toBe("deleted");
      const looked = outcome(
        other.begin(async (tx) => {
          await tx`set local lock_timeout = '5s'`;
          return takeToken(tx, t);
        }),
      );
      expect(await looked).toBe("tokens:0 sessions:0");
      expect(await open.commit()).toBe("deleted");
    } finally {
      await open.commit();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("R4. a renewal while another account's row is held `for update`, as that account's deletion holds it: the stand-in's renewal commits at once, and so does one through the real service", async () => {
    const a = await logAccount();
    const b = await logAccount();
    const t = await tokenOf(await signInWithCode(a.email));
    const renewing = await signInWithCode(a.email);
    const hold = await holdOpen(third, async (tx) => `held:${(await tx`select 1 from auth.users where id = ${b.id} for update`).length}`);
    try {
      expect(hold.value).toBe("held:1");
      const renewed = outcome(
        other.begin(async (tx) => {
          await tx`set local lock_timeout = '5s'`;
          const taken = await takeToken(tx, t);
          await revokeToken(tx, a, t);
          await swapToken(tx, a, t);
          return `${taken} committed`;
        }),
      );
      expect(await renewed).toBe("tokens:1 sessions:1 committed");
      expect(await answered(renewing.auth.refreshSession())).toBe("session");
    } finally {
      expect(await hold.commit()).toBe("held:1");
    }
  }, 60_000);

  // The service's order, checked the same way every run. In v2.199.0 the old
  // token's revoke is the renewal's first lock on the account's row, and the
  // trigger asks for it without waiting. A version that updated the account
  // first would wait for the hold instead, and counter tokens, which never
  // take the account's row, would renew at once: either way this fails.
  it("R5. a real renewal while its own account's row is held `for update`: refused at once with a 500, and the same token renews once the hold ends", async () => {
    const a = await logAccount();
    const token = (await (await signInWithCode(a.email)).auth.getSession()).data.session?.refresh_token;
    expect(token).toBeTruthy();
    // The library's request without the library, which would try a 500 again.
    // The limit only bounds a failure: a service that waited for the hold
    // would wait until renew() gave up, since the hold ends after it.
    const renew = () =>
      fetch(`${local.url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: local.anonKey, authorization: `Bearer ${local.anonKey}`, "content-type": "application/json", "x-supabase-api-version": "2024-01-01" },
        body: JSON.stringify({ refresh_token: token }),
        signal: AbortSignal.timeout(15_000),
      }).then(async (res) => (res.ok ? `${res.status}` : `${res.status}:${((await res.json()) as { code?: string }).code ?? "none"}`));
    const hold = await holdOpen(third, async (tx) => `held:${(await tx`select 1 from auth.users where id = ${a.id} for update`).length}`);
    try {
      expect(hold.value).toBe("held:1");
      expect(await renew()).toBe("500:unexpected_failure");
    } finally {
      expect(await hold.commit()).toBe("held:1");
    }
    // The refused renewal rolled back, so its token still renews.
    expect(await renew()).toBe("200");
  }, 60_000);

  it("a code check and the account's deletion at the same moment, 25 times: always `deleted`, and no row names the account", async () => {
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await logAccount();
      const code = await codeFor(a.email);
      const [signedIn, deleted] = await Promise.all([answered(device().auth.verifyOtp({ email: a.email, token: code, type: "email" })), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, signedIn);
      expect(await leftOf(a.id)).toEqual({});
      expect(await auditActionsOf(a.id, a.email)).toEqual([]);
    }
    // A sign-in that came first has its session; one that came later fails, with whatever error.
    expect(Object.keys(seen).filter((key) => key !== "session" && !key.startsWith("error:"))).toEqual([]);
  }, 120_000);

  it("a refresh and the account's deletion at the same moment, 25 times: always `deleted`, and no row names the account", async () => {
    const seen: Record<string, number> = {};
    const served: Record<string, number> = {};
    // A renewal that Postgres aborted in a deadlock answers 500, which is
    // accepted below, and the deletion still ends `deleted`: only the count
    // shows it.
    const before = await settledDeadlocks();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await logAccount();
      const client = countingDevice(served);
      const signedIn = await answered(client.auth.verifyOtp({ email: a.email, token: await codeFor(a.email), type: "email" }));
      expect(signedIn).toBe("session");
      const [refreshed, deleted] = await Promise.all([answered(client.auth.refreshSession()), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, refreshed);
      expect(await leftOf(a.id)).toEqual({});
      expect(await auditActionsOf(a.id, a.email)).toEqual([]);
    }
    const deadlocks = (await settledDeadlocks()) - before;
    console.info(`[race] refresh + deletion: ${JSON.stringify({ answered: seen, served, deadlocks })}`);
    expect(deadlocks).toBe(0);
    // A renewal that came first has its session. One that came after the
    // deletion took the account was refused at once with a 500, which the
    // library tried again. One that came later found no token, or found the
    // token and the account but no longer the session, when the deletion
    // committed between those reads: the library reports that
    // `session_not_found` as a missing session, with status 400 and no code.
    // One whose token or session the deletion's cascade held through the
    // service's 5 s of retries gets 409 `conflict`, which needs a very loaded
    // machine.
    expect(Object.keys(served).filter((key) => !/^(200|400:refresh_token_not_found|400:session_not_found|409:conflict|500:.*)$/.test(key))).toEqual([]);
    expect(Object.keys(seen).filter((key) => !/^(session|error:400:refresh_token_not_found|error:400:none|error:409:conflict|error:500:.*)$/.test(key))).toEqual([]);
    expect(seen["error:400:none"] ?? 0).toBe(served["400:session_not_found"] ?? 0);
  }, 180_000);

  it("clears the sign-in records once, right after the account, and keeps every marker, its owner's rights and its pinned search path", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    const body = row.body as string;
    expect(body).toContain("-- USE-237");
    expect(body).toContain("-- USE-168");
    expect(body.split(DELETE_RETURNING)).toHaveLength(2);
    expect(body.split(FORGET)).toHaveLength(2);
    expect(body.indexOf(FORGET)).toBeGreaterThan(body.indexOf(DELETE_RETURNING));
    expect(body).not.toContain("select u.email into v_email");
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: true, config: ['search_path=""'] });
  });
});

// ---------------------------------------------------------------------------
// Threat 92, USE-181 and USE-195 (decision 199): one lock order, in which a
// new row's foreign-key lock counts as auth.users. The deletion makes the
// account's missing request-count rows (step 0) and settings row (step 2)
// before it locks them, so a call that would make one meets the deletion on
// that row instead of taking auth.users first; and stop_account takes the
// account's tokens, then its settings row, then auth.users, in the
// deletion's order. The held cases follow QA's method (USE-168 comment
// acd3afcb), each against the functions as built, then against a control in
// the old order, which ends with exactly one side aborted.

/** A function's body as an older migration wrote it. */
function migrationBody(file: string, fn: string): string {
  const text = readFileSync(path.join(process.cwd(), "supabase", "migrations", file), "utf8");
  const start = text.indexOf(`function ${fn}(`);
  expect(start).toBeGreaterThan(-1);
  const open = text.indexOf("as $$", start) + "as $$".length;
  const body = text.slice(open, text.indexOf("$$;", open));
  expect(body).not.toContain("$old$");
  return body;
}

/** The deletion as main had it before USE-181, from USE-237's migration, as a temporary function. */
function deletionBefore(): Control {
  const body = migrationBody("20261222140000_delete_account_forgets_last.sql", "private.delete_account_now");
  return {
    sql: `create or replace function pg_temp.delete_account_before_rows_made(p_user uuid) returns text language plpgsql set search_path = '' as $old$${body}$old$`,
    fn: "pg_temp.delete_account_before_rows_made",
  };
}

/** stop_account as USE-116 wrote it, banning first, as a temporary function with the caller's rights it had. */
function stopBefore(): Control {
  const body = migrationBody("20261209080000_request_limits.sql", "private.stop_account");
  return {
    sql: `create or replace function pg_temp.stop_account_ban_first(p_email text, out sessions_ended integer, out tokens_revoked integer) returns record language plpgsql set search_path = '' as $old$${body}$old$`,
    fn: "pg_temp.stop_account_ban_first",
  };
}

/** stop_account as USE-195 left it, in the deletion's order from the tokens on, without its step 0, as a temporary function. */
function stopBeforeCounts(): Control {
  const body = migrationBody("20261222150000_deletion_rows_first.sql", "private.stop_account");
  return {
    sql: `create or replace function pg_temp.stop_account_before_counts(p_email text, out sessions_ended integer, out tokens_revoked integer) returns record language plpgsql set search_path = '' as $old$${body}$old$`,
    fn: "pg_temp.stop_account_before_counts",
  };
}

/** The deletion's step-0 rows as stop_account makes them (USE-262): COUNTS_MADE for v_user, returning the kinds it made, as its migration writes it. */
const STOP_COUNTS_MADE = [
  "  with made as (",
  ...COUNTS_MADE.split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .map((line) => line.replace("p_user", "v_user").replace(/;$/, "")),
  "    returning kind",
  "  )",
  "  select coalesce(pg_catalog.array_agg(m.kind), '{}') into v_made from made m;",
].join("\n");
/** Its lock on them, COUNTS_FIRST for v_user. */
const STOP_COUNTS_FIRST = COUNTS_FIRST.replace("p_user", "v_user");
/** Its lock on the account's row, as the deletion's delete takes it. */
const STOP_ROW = "perform 1 from auth.users u where u.id = v_user for update;";
/** Its removal of the rows it made, at its end. */
const STOP_UNMADE = "delete from private.request_counts r where r.user_id = v_user and r.kind = any (v_made);";
/** The write that turns its setting on, whose trigger takes the account's lock (3). */
const STOP_SETTING = "insert into public.user_settings (user_id, skip_ai_by_default) values (v_user, true)";

/** private.stop_account as it is now, changed by exact text, as a temporary function with the caller's rights it has. */
async function stopChanged(name: string, change: (body: string) => string): Promise<Control> {
  const [row] = await sql`select prosrc from pg_proc where oid = 'private.stop_account(text)'::regprocedure`;
  const body = change(row.prosrc as string);
  expect(body).not.toContain("$old$");
  return {
    sql: `create or replace function pg_temp.${name}(p_email text, out sessions_ended integer, out tokens_revoked integer) returns record language plpgsql set search_path = '' as $old$${body}$old$`,
    fn: `pg_temp.${name}`,
  };
}

/** `body` without `part`, which it holds exactly once. */
function without(body: string, part: string): string {
  expect(body.split(part), part).toHaveLength(2);
  return body.replace(part, "");
}

/** The stop with its lock on the account's row but without the deletion's step 0: no rows made, none locked, none removed. */
const stopWithoutCounts = () =>
  stopChanged("stop_account_without_counts", (body) => {
    const old = without(without(without(body, STOP_COUNTS_MADE), STOP_COUNTS_FIRST), STOP_UNMADE);
    expect(old).not.toContain("private.request_counts");
    return old;
  });

/** The stop with its lock on the account's row moved before the setting's write. */
const stopRowBeforeSetting = () =>
  stopChanged("stop_account_row_before_setting", (body) => {
    const old = without(body, STOP_ROW);
    expect(old.split(STOP_SETTING)).toHaveLength(2);
    return old.replace(STOP_SETTING, `${STOP_ROW}\n  ${STOP_SETTING}`);
  });

/** private.delete_account_now as it is now with the rows of one step not made, taken out by exact text, as a temporary function. */
async function withoutMade(made: string, name: string): Promise<Control> {
  const [row] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
  const body = row.prosrc as string;
  expect(body.split(made)).toHaveLength(2);
  const old = body.replace(made, "");
  expect(old).not.toContain("$old$");
  return { sql: `create or replace function pg_temp.${name}(p_user uuid) returns text language plpgsql set search_path = '' as $old$${old}$old$`, fn: `pg_temp.${name}` };
}

/** private.stop_account, or the control's temporary copy, on `other`, started as startOn starts a call: "sessions:N tokens:M", or its error code. */
const startStop = (email: string, control?: Control) =>
  startOn(
    other,
    async (tx) => {
      const [row] = await tx.unsafe(`select sessions_ended, tokens_revoked from ${control?.fn ?? "private.stop_account"}($1)`, [email]);
      return `sessions:${row.sessions_ended} tokens:${row.tokens_revoked}`;
    },
    control,
  );

/** The account's first-ever setting change, as the settings page's upsert runs through the Data API: as the account, whose id the database fills in. */
const firstSettingChange =
  (r: Racer): Step =>
  async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify(r.claims)}, true)`;
    await tx`set local role authenticated`;
    await tx`insert into public.user_settings (skip_ai_by_default) values (true) on conflict (user_id) do update set skip_ai_by_default = excluded.skip_ai_by_default`;
    return "changed";
  };

/**
 * firstSettingChange in a savepoint, for a change that may come after the
 * deletion. When the session guard refuses it (42501), the answer says
 * whether the account's session still existed right after the refusal. A
 * session is never made again, so one that exists then existed when the
 * change was made, and the guard refused a live session: its mistake. One
 * that is gone was ended by the deletion, and the refusal is the guard's
 * right answer.
 */
const firstSettingChangeAfter =
  (r: Racer): Step =>
  async (tx) => {
    try {
      return await tx.savepoint((inner) => firstSettingChange(r)(inner));
    } catch (error) {
      if ((error as { code?: string }).code !== "42501") throw error;
      // Rolling back to the savepoint undid its role and claims: this reads as the owner.
      const [row] = await tx`select exists (select 1 from auth.sessions where id = ${r.claims.session_id}::uuid) as live`;
      return row.live ? "error:42501 while its session existed" : "error:42501";
    }
  };

/** A lock held on `fourth` until `finish` is called. */
const holdLock = (lock: (tx: postgres.TransactionSql) => Promise<unknown>) =>
  holdSteps(
    fourth,
    async (tx) => {
      await lock(tx);
      return "held";
    },
    async () => "released",
  );

/** A control's end: exactly one side aborted, by the deadlock check that finds the cycle; the other finishes. */
function oneAborted(call: string, deleted: string, finished: RegExp) {
  if (deleted === "error:40P01") {
    expect(call).toMatch(finished);
  } else {
    expect(call).toBe("error:40P01");
    expect(deleted).toBe("deleted");
  }
}

describe("a deletion makes the rows it locks, and stopping an account takes the deletion's order (USE-181, USE-195, threat 92)", () => {
  const made: string[] = [];

  afterAll(async () => {
    // A control whose deletion was the side aborted leaves its account, and a case that failed may leave one.
    const left = await sql`select id from auth.users where id = any(${made}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
  });

  async function newRacer(): Promise<Racer> {
    const r = await racer();
    made.push(r.id);
    return r;
  }

  /** A racer() account that has never been counted, with its token's id: its first counted capture makes its capture row. */
  async function uncounted(): Promise<Counted> {
    const r = await newRacer();
    expect(await sql`select kind from private.request_counts where user_id = ${r.id}`).toHaveLength(0);
    const [token] = await sql`select id from public.capture_tokens where user_id = ${r.id}`;
    return { ...r, tokenId: token.id as string };
  }

  /** A racer() account with its settings row removed, as an account that has never changed a setting. */
  async function unset(): Promise<Racer> {
    const r = await newRacer();
    await sql`delete from public.user_settings where user_id = ${r.id}`;
    return r;
  }

  const tokenCapture = COUNTS_CALLS.find((call) => call.name === "a token capture's count, then its token")!;
  const searchCall = COUNTS_CALLS.find((call) => call.name === "a search's count, then the day's searches")!;

  /** The account's search, as the search route's one call runs through the Data API: as the account, with no limit it reaches. */
  const searchAs =
    (r: Racer): Step =>
    async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(r.claims)}, true)`;
      await tx`set local role authenticated`;
      const [row] = await tx`select allowed from public.take_request('search', ${NO_LIMIT}, ${NO_LIMIT})`;
      return `allowed:${row.allowed}`;
    };

  /** The account's searches today, in its usage row for the UTC day (USE-109). */
  const searchesToday = async (id: string) => {
    const [row] = await sql`select searches from public.usage where user_id = ${id} and day = (now() at time zone 'utc')::date`;
    return row.searches as number;
  };

  /**
   * T2's steps: H holds the account's lock (3), so the deletion waits there;
   * the first setting change then waits for the deletion, and H lets go.
   * Resolves with the change's answer and the deletion's.
   */
  async function firstChangeDuringDeletion(r: Racer, control?: Control): Promise<[string, string]> {
    const h = await holdLock((tx) => tx`select pg_advisory_xact_lock(private.skip_ai_lock_key(${r.id}::uuid))`);
    try {
      const deleting = await startDeletion(r.id, control);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const changing = await startOn(other, firstSettingChange(r));
      // With the fix it waits for the deletion's new settings row; with the
      // old order its trigger waits for (3), queued behind the deletion.
      await blockedBy(third, changing.pid, deleting.pid, changing.answer, { what: "the setting change" });
      expect(await h.finish()).toBe("released");
      return await Promise.all([changing.answer, deleting.answer]);
    } finally {
      await h.finish();
    }
  }

  /**
   * T3's steps: H holds one of the account's sessions, so the stop does all
   * but the sessions and waits there; the deletion then waits for the stop,
   * and H lets go. Resolves with the stop's answer and the deletion's.
   */
  async function stopFirst(r: Racer, stop?: Control): Promise<[string, string]> {
    const h = await holdLock((tx) => tx`select 1 from auth.sessions where user_id = ${r.id} for update`);
    try {
      const stopping = await startStop(r.email, stop);
      await blockedBy(third, stopping.pid, h.pid, stopping.answer, { what: "the stop" });
      const deleting = await startDeletion(r.id);
      // With the stop's order at the account's request counts; against the stop that bans first, at auth.users (8).
      await blockedBy(third, deleting.pid, stopping.pid, deleting.answer, { what: "the deletion" });
      expect(await h.finish()).toBe("released");
      return await Promise.all([stopping.answer, deleting.answer]);
    } finally {
      await h.finish();
    }
  }

  /**
   * T4's and T5's steps: H holds the AI admission lock (4), so the deletion
   * holds 0 to 3 and waits there; the stop then waits for the deletion, and
   * H lets go. Resolves with the stop's answer and the deletion's.
   */
  async function deletionFirst(r: Racer, controls: { deletion?: Control; stop?: Control } = {}): Promise<[string, string]> {
    const h = await holdLock((tx) => tx`select pg_advisory_xact_lock(hashtext('tuckaway.ai_admit_job'))`);
    try {
      const deleting = await startDeletion(r.id, controls.deletion);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const stopping = await startStop(r.email, controls.stop);
      await blockedBy(third, stopping.pid, deleting.pid, stopping.answer, { what: "the stop" });
      expect(await h.finish()).toBe("released");
      return await Promise.all([stopping.answer, deleting.answer]);
    } finally {
      await h.finish();
    }
  }

  const STOPPED = /^sessions:[1-9]\d* tokens:[1-9]\d*$/;

  /** A control's end between two calls: exactly one aborted, by the deadlock check that finds the cycle; the other finishes as it would alone. */
  function oneOfTwoAborted(a: string, aFinished: RegExp, b: string, bFinished: RegExp) {
    expect([a, b].filter((answer) => answer === "error:40P01")).toHaveLength(1);
    if (a === "error:40P01") expect(b).toMatch(bFinished);
    else expect(a).toMatch(aFinished);
  }

  /** Two of the account's request counts, other than zero, as its own calls leave them; the other four kinds stay missing. */
  async function countTwo(id: string) {
    await sql`insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
              values (${id}, 'capture', now() - interval '20 seconds', 3, (now() at time zone 'utc')::date, 5),
                     (${id}, 'search', now() - interval '40 seconds', 2, (now() at time zone 'utc')::date, 7)`;
  }

  const countsOf = (id: string) => sql`select * from private.request_counts where user_id = ${id} order by kind`;

  /**
   * N1's steps: "Don't analyze" is off and H holds the account's lock (3), so
   * the stop makes and locks its request counts, locks its tokens and
   * settings row, and waits for H at the setting's trigger; a deletion then
   * waits for the stop, and H lets go. Resolves with the stop's answer and
   * the deletion's.
   */
  async function stopAtSetting(r: Racer, stop?: Control): Promise<[string, string]> {
    const h = await holdLock((tx) => tx`select pg_advisory_xact_lock(private.skip_ai_lock_key(${r.id}::uuid))`);
    try {
      const stopping = await startStop(r.email, stop);
      await blockedBy(third, stopping.pid, h.pid, stopping.answer, { what: "the stop" });
      const deleting = await startDeletion(r.id);
      // With the stop's order at its new request counts; without its step 0, at its tokens.
      await blockedBy(third, deleting.pid, stopping.pid, deleting.answer, { what: "the deletion" });
      expect(await h.finish()).toBe("released");
      return await Promise.all([stopping.answer, deleting.answer]);
    } finally {
      await h.finish();
    }
  }

  /**
   * N2's steps, T1's with the stop in the deletion's place: the account's
   * first counted capture with a token (or `call`, another call split between
   * its two writes) holds its count row on `fourth`, then the stop waits for
   * it, then the call makes its second write and commits. Resolves with the
   * call's answer and the stop's.
   */
  async function captureThroughStop(r: Counted, stop?: Control, call: CountsCall = tokenCapture): Promise<[string, string]> {
    const held = await holdBetween(fourth, call, r);
    try {
      expect(held.first).toBe("wait:0");
      const stopping = await startStop(r.email, stop);
      await blockedBy(third, stopping.pid, held.pid, stopping.answer, { what: "the stop" });
      return await Promise.all([held.finish(), stopping.answer]);
    } finally {
      await held.finish();
    }
  }

  /**
   * N5's steps: "Don't analyze" is off and H takes the account's lock (3)
   * shared, as a save does, so the stop waits for H at the setting's
   * trigger; H then saves its item, which names the account, and commits.
   * Resolves with the save's answer and the stop's.
   */
  async function saveDuringStop(r: Racer, stop?: Control): Promise<[string, string]> {
    const h = await holdSteps(
      fourth,
      async (tx) => {
        await tx`select pg_advisory_xact_lock_shared(private.skip_ai_lock_key(${r.id}::uuid))`;
        return "shared";
      },
      async (tx) => {
        await tx`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${r.id}, 'note', ${SEALED}, true)`;
        return "saved";
      },
    );
    try {
      const stopping = await startStop(r.email, stop);
      await blockedBy(third, stopping.pid, h.pid, stopping.answer, { what: "the stop" });
      return await Promise.all([h.finish(), stopping.answer]);
    } finally {
      await h.finish();
    }
  }

  it("T1. an account's first counted capture with a token, held between its count and its token until the deletion waits for it: the deletion's insert meets the new row, and both finish", async () => {
    const r = await uncounted();
    const [touched, deleted] = await heldThroughDeletion(tokenCapture, r);
    expect(touched).toBe("touched:true");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("T1 against the deletion that does not make the count rows: they deadlock, and Postgres aborts one side", async () => {
    const control = await withoutMade(COUNTS_MADE, "delete_account_counts_not_made");
    const r = await uncounted();
    const [touched, deleted] = await heldThroughDeletion(tokenCapture, r, control);
    oneAborted(touched, deleted, /^touched:true$/);
  }, 60_000);

  it("T2. an account's first-ever setting change while the deletion waits for the account's lock: it meets the deletion's new settings row, the deletion ends `deleted`, and the change fails its foreign key", async () => {
    const r = await unset();
    const [changed, deleted] = await firstChangeDuringDeletion(r);
    expect(changed).toBe("error:23503");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  // Decision 139's cycle, against the deletion exactly as main had it.
  it("T2 against the deletion before USE-181: they deadlock, and Postgres aborts one side", async () => {
    const r = await unset();
    const [changed, deleted] = await firstChangeDuringDeletion(r, deletionBefore());
    oneAborted(changed, deleted, /^changed$/);
  }, 60_000);

  it("T3. a stop held at the account's sessions, then a deletion: the deletion waits at the account's request counts, the stop finishes, and the deletion ends `deleted`", async () => {
    const r = await newRacer();
    const [stopped, deleted] = await stopFirst(r);
    expect(stopped).toMatch(STOPPED);
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("T3 against the stop that bans first: they deadlock, and Postgres aborts one side", async () => {
    const r = await newRacer();
    const [stopped, deleted] = await stopFirst(r, stopBefore());
    oneAborted(stopped, deleted, STOPPED);
  }, 60_000);

  it("T4. a deletion held at the AI admission lock, then a stop: the stop waits at the account's request counts, the deletion ends `deleted`, and the stop fails its foreign key", async () => {
    const r = await newRacer();
    const [stopped, deleted] = await deletionFirst(r);
    expect(stopped).toBe("error:23503");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("T4 against the stop that bans first: they deadlock, and Postgres aborts one side", async () => {
    const r = await newRacer();
    const [stopped, deleted] = await deletionFirst(r, { stop: stopBefore() });
    oneAborted(stopped, deleted, STOPPED);
  }, 60_000);

  it("T5. the same with no token and no settings row: the stop's insert meets the deletion's new request counts, the deletion ends `deleted`, and the stop fails its foreign key", async () => {
    const r = await unset();
    await sql`delete from public.capture_tokens where user_id = ${r.id}`;
    const [stopped, deleted] = await deletionFirst(r);
    expect(stopped).toBe("error:23503");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  // USE-195's stop needed the deletion's settings row: without it, the
  // stop's new row takes auth.users (8), and its trigger waits for (3). Since
  // USE-262 the stop waits for the deletion at the request counts, its first
  // step, and never reaches that row, so this runs against a copy of the stop
  // as USE-195 left it (stopBeforeCounts).
  it("T5 against the deletion that does not make the settings row: they deadlock, and Postgres aborts one side", async () => {
    const control = await withoutMade(SETTINGS_MADE, "delete_account_settings_not_made");
    const r = await unset();
    await sql`delete from public.capture_tokens where user_id = ${r.id}`;
    const [stopped, deleted] = await deletionFirst(r, { deletion: control, stop: stopBeforeCounts() });
    oneAborted(stopped, deleted, /^sessions:[1-9]\d* tokens:0$/);
  }, 60_000);

  it("T6. two deletions of one account at once: the first ends `deleted`, and the second, which waited for it, `not_found`", async () => {
    const r = await newRacer();
    const first = await openDeletion(r.id);
    try {
      expect(first.answer).toBe("deleted");
      const second = await startOn(other, async (tx) => {
        const [row] = await tx`select private.delete_account_now(${r.id}::uuid) as answer`;
        return row.answer as string;
      });
      await blockedBy(third, second.pid, first.pid, second.answer, { what: "the second deletion" });
      expect(await first.commit()).toBe("deleted");
      expect(await second.answer).toBe("not_found");
    } finally {
      await first.commit();
    }
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  // The order R3 meets now and then: the deletion has committed before the
  // change begins, so the account's session is gone, and the session guard
  // refuses the change before its foreign key is asked (USE-285).
  it("T7. a deletion that has committed, then the account's first-ever setting change: the session guard refuses it (42501), and nothing of the account is left", async () => {
    const r = await unset();
    // The same change while the account and its session exist is let in, then undone.
    expect(await outcome(other.begin(firstSettingChange(r)))).toBe("changed");
    await sql`delete from public.user_settings where user_id = ${r.id}`;
    expect(await deletion(r.id)).toBe("deleted");
    expect(await outcome(other.begin(firstSettingChangeAfter(r)))).toBe("error:42501");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("R1. a deletion and the account's first counted capture with a token at the same moment, 25 times: always `deleted`, and never a deadlock", async () => {
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await uncounted();
      const [deleted, capture] = await Promise.all([
        deletion(r.id),
        outcome(
          other.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select user_id from public.verify_capture_token(${r.tokenHash}, ${NO_LIMIT}, ${NO_LIMIT})`;
            return row.user_id === r.id ? "found" : row.user_id === null ? "none" : "another account";
          }),
        ),
      ]);
      expect(deleted).toBe("deleted");
      tally(seen, capture);
      expect(await leftOf(r.id)).toEqual({});
    }
    expect(Object.keys(seen).filter((key) => !/^(found|none|error:23503)$/.test(key))).toEqual([]);
  }, 120_000);

  it("R2. a deletion and a stop of the account at the same moment, 25 times: always `deleted`, and never a deadlock", async () => {
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await newRacer();
      const [deleted, stopped] = await Promise.all([
        deletion(r.id),
        outcome(
          other.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select sessions_ended, tokens_revoked from private.stop_account(${r.email})`;
            return `sessions:${row.sessions_ended} tokens:${row.tokens_revoked}`;
          }),
        ),
      ]);
      expect(deleted).toBe("deleted");
      // Only the counts of an answer are made general: an error keeps its code.
      tally(seen, /^sessions:\d+ tokens:\d+$/.test(stopped) ? "sessions:N tokens:N" : stopped);
      expect(await leftOf(r.id)).toEqual({});
    }
    expect(Object.keys(seen).filter((key) => !/^(sessions:N tokens:N|error:P0002|error:23503)$/.test(key))).toEqual([]);
  }, 120_000);

  it("R3. a deletion and the account's first-ever setting change at the same moment, 25 times: always `deleted`, and never a deadlock", async () => {
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await unset();
      const [deleted, changed] = await Promise.all([
        deletion(r.id),
        outcome(
          other.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            return firstSettingChangeAfter(r)(tx);
          }),
        ),
      ]);
      expect(deleted).toBe("deleted");
      tally(seen, changed);
      expect(await leftOf(r.id)).toEqual({});
    }
    // The change commits first, meets the deletion's settings row and fails
    // its foreign key, or begins after the deletion has committed, when the
    // session guard refuses it because the session is gone (T7). A refusal
    // while the session existed is never let in.
    expect(Object.keys(seen).filter((key) => !/^(changed|error:23503|error:42501)$/.test(key))).toEqual([]);
    // Nearly every round reaches the table; a guard that refused every change would let none in.
    expect((seen.changed ?? 0) + (seen["error:23503"] ?? 0)).toBeGreaterThan(0);
  }, 120_000);

  // A new kind fails this test until the deletion makes its row too.
  it("P1. makes a row of every kind the request counts allow, in kind order", async () => {
    const [check] = await sql`
      select pg_get_constraintdef(c.oid) as def from pg_constraint c
       where c.conrelid = 'private.request_counts'::regclass and c.conname = 'request_counts_kind_check'`;
    const allowed = [...(check.def as string).matchAll(/'([a-z_]+)'::text/g)].map((match) => match[1]).sort();
    const [fn] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    const list = /unnest\(array\[([^\]]*)\]\)/.exec(fn.prosrc as string)?.[1] ?? "";
    const kinds = [...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(allowed.length).toBeGreaterThan(0);
    expect(kinds).toEqual(allowed);
    expect((fn.prosrc as string).split(COUNTS_MADE)).toHaveLength(2);
    expect((fn.prosrc as string).split(SETTINGS_MADE)).toHaveLength(2);
  });

  it("P3. stop_account takes the tokens, then the settings row, then auth.users, then the sessions, with the caller's rights and its pinned search path", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.stop_account(text)'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    const steps = [
      /\bfrom\s+public\.capture_tokens\s+t\s+where\s+t\.user_id\s*=\s*v_user\s+order\s+by\s+t\.id\s+for\s+update\b/,
      /\bfrom\s+public\.user_settings\s+s\s+where\s+s\.user_id\s*=\s*v_user\s+for\s+update\b/,
      /\bupdate\s+public\.capture_tokens\b/,
      /\binsert\s+into\s+public\.user_settings\b/,
      /\bupdate\s+auth\.users\b/,
      /\bdelete\s+from\s+auth\.sessions\b/,
    ].map((step) => body.search(step));
    expect(steps.every((at) => at >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
  });

  // QA's pin (qa171, USE-195 comment 6cd83535, finding 3): a handler that
  // caught every error would answer not_found for a deletion that timed out
  // waiting for a lock at step 0, 1 or 2, while the account still exists, and
  // every other test here would still pass.
  it("P4. answers not_found only when the account is gone: steps 0 to 2 catch foreign_key_violation and nothing else", async () => {
    const [row] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    const body = (row.prosrc as string).replace(/--[^\n]*/g, "");
    expect(body.match(/\bexception\b/gi)).toHaveLength(1);
    expect(body).toMatch(/exception\s+when\s+foreign_key_violation\s+then\s+return\s+'not_found';\s+end;/i);
    expect(body).not.toMatch(/when\s+others/i);
  });

  // USE-262 (decision 234): the stop takes the deletion's step 0 first, and
  // the account's auth.users row `for update` after the setting and before
  // the ban, as the deletion's delete takes it, so it meets every other call
  // as a deletion does.

  it("N1. a stop held at the setting's trigger, then a deletion of an account missing every count row: the deletion waits at the stop's new request counts, the stop finishes, and the deletion ends `deleted`", async () => {
    const r = await uncounted();
    const [stopped, deleted] = await stopAtSetting(r);
    expect(stopped).toMatch(STOPPED);
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("N1 against the stop without the deletion's step 0: the deletion makes its count rows and waits at the tokens, the stop waits for those rows at auth.users, they deadlock, and Postgres aborts one side", async () => {
    const r = await uncounted();
    const [stopped, deleted] = await stopAtSetting(r, await stopWithoutCounts());
    oneAborted(stopped, deleted, STOPPED);
  }, 60_000);

  it("N2. an account's first counted capture with a token, held between its count and its token, then a stop: the stop waits at the capture's new count row, the capture finishes and is counted, and the stop then revokes its token", async () => {
    const r = await uncounted();
    const [touched, stopped] = await captureThroughStop(r);
    expect(touched).toBe("touched:true");
    expect(stopped).toMatch(STOPPED);
    expect((await countsOf(r.id)).map((row) => [row.kind, row.day_count])).toEqual([["capture", 1]]);
    expect(await sql`select 1 from public.capture_tokens where id = ${r.tokenId} and revoked_at is null`).toHaveLength(0);
  }, 60_000);

  it("N2 against the stop without the deletion's step 0: the stop waits for the capture's new row at auth.users, the capture waits for its token, they deadlock, and Postgres aborts one side", async () => {
    const r = await uncounted();
    const [touched, stopped] = await captureThroughStop(r, await stopWithoutCounts());
    oneOfTwoAborted(touched, /^touched:true$/, stopped, STOPPED);
  }, 60_000);

  it("N3. a deletion held at the AI admission lock, for an account with two kinds counted and four missing: the stop waits at the account's request counts, the deletion ends `deleted`, and the stop fails its foreign key", async () => {
    const r = await newRacer();
    await countTwo(r.id);
    const [stopped, deleted] = await deletionFirst(r);
    expect(stopped).toBe("error:23503");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("N4. a stop leaves the account's request counts as they were: the two kinds counted keep their rows as they were, and the four it made are gone", async () => {
    const r = await newRacer();
    await countTwo(r.id);
    const before = await countsOf(r.id);
    expect(before.map((row) => row.kind)).toEqual(["capture", "search"]);
    const [row] = await sql`select sessions_ended, tokens_revoked from private.stop_account(${r.email})`;
    expect(`sessions:${row.sessions_ended} tokens:${row.tokens_revoked}`).toMatch(STOPPED);
    expect(await countsOf(r.id)).toEqual(before);
  }, 60_000);

  it("N5. a save that holds the account's lock (3) shared while the stop waits for it at the setting's trigger: the save's item is written and committed, and the stop then finishes", async () => {
    const r = await newRacer();
    const [saved, stopped] = await saveDuringStop(r);
    expect(saved).toBe("saved");
    expect(stopped).toMatch(STOPPED);
  }, 60_000);

  it("N5 against the stop that takes auth.users before the setting: the save's item waits for the stop at auth.users, the stop waits for the save at (3), they deadlock, and Postgres aborts one side", async () => {
    const r = await newRacer();
    const [saved, stopped] = await saveDuringStop(r, await stopRowBeforeSetting());
    oneOfTwoAborted(saved, /^saved$/, stopped, STOPPED);
  }, 60_000);

  it("R4. a stop and the account's first counted capture with a token at the same moment, 25 times: the stop always finishes, and never a deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await uncounted();
      const [stopped, capture] = await Promise.all([
        outcome(
          sql.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select sessions_ended, tokens_revoked from private.stop_account(${r.email})`;
            return `sessions:${row.sessions_ended} tokens:${row.tokens_revoked}`;
          }),
        ),
        outcome(
          other.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select user_id from public.verify_capture_token(${r.tokenHash}, ${NO_LIMIT}, ${NO_LIMIT})`;
            return row.user_id === r.id ? "found" : row.user_id === null ? "none" : "another account";
          }),
        ),
      ]);
      expect(stopped).toMatch(STOPPED);
      tally(seen, capture);
    }
    // The capture comes first and finds its token, or after the stop and finds no owner.
    expect(Object.keys(seen).filter((key) => !/^(found|none)$/.test(key))).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  // USE-109: a search adds to the account's usage row for the day after its
  // count, in the same call. The deletion and the stop each make and lock the
  // account's request counts first, the search's among them, and take the
  // usage row only after, so a search held between its two writes holds
  // nothing either waits for first. Each case's account has its usage row for
  // the day (racer()), so the search's second write is the update every
  // search after an account's first that day makes.
  it("S1. an account's first counted search, held between its count and the day's searches until the deletion waits for it: the deletion's insert meets the new row, the search is counted, and the deletion ends `deleted`", async () => {
    const r = await uncounted();
    const [searched, deleted] = await heldThroughDeletion(searchCall, r);
    expect(searched).toBe("searched:true");
    expect(deleted).toBe("deleted");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  // The deletion without its step-0 rows does not see the search's new row,
  // takes the usage row, and waits for the search's key share at auth.users,
  // while the search waits for the usage row.
  it("S1 against the deletion that does not make the count rows: they deadlock, and Postgres aborts one side", async () => {
    const control = await withoutMade(COUNTS_MADE, "delete_account_counts_not_made");
    const r = await uncounted();
    const [searched, deleted] = await heldThroughDeletion(searchCall, r, control);
    oneAborted(searched, deleted, /^searched:true$/);
  }, 60_000);

  it.each([
    ["its first counted search", false],
    ["a later search", true],
  ])("S2. %s, held between its count and the day's searches, then a stop: the stop waits for the search, the search is counted, and the stop then finishes and keeps the search's count", async (_name, searchedBefore) => {
    const r = await uncounted();
    if (searchedBefore) await sql`select private.count_request(${r.id}::uuid, 'search', ${NO_LIMIT}, ${NO_LIMIT})`;
    const [searched, stopped] = await captureThroughStop(r, undefined, searchCall);
    expect(searched).toBe("searched:true");
    expect(stopped).toMatch(STOPPED);
    // The count rows it made are gone; the search's, which it didn't make, stays.
    expect((await countsOf(r.id)).map((row) => [row.kind, row.day_count])).toEqual([["search", searchedBefore ? 2 : 1]]);
    expect(await searchesToday(r.id)).toBe(1);
  }, 60_000);

  it("R5. a deletion and the account's first counted search at the same moment, 25 times: always `deleted`, and never a deadlock", async () => {
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await uncounted();
      const [deleted, searched] = await Promise.all([deletion(r.id), outcome(other.begin(searchAs(r)))]);
      expect(deleted).toBe("deleted");
      tally(seen, searched);
      expect(await leftOf(r.id)).toEqual({});
    }
    // The search comes first and is counted, or after the deletion and fails its foreign key.
    expect(Object.keys(seen).filter((key) => !/^(allowed:true|error:23503)$/.test(key))).toEqual([]);
  }, 120_000);

  it("R6. a stop and the account's first counted search at the same moment, 25 times: the stop always finishes, the search is always counted, and never a deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const r = await uncounted();
      const [stopped, searched] = await Promise.all([
        outcome(
          sql.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            const [row] = await tx`select sessions_ended, tokens_revoked from private.stop_account(${r.email})`;
            return `sessions:${row.sessions_ended} tokens:${row.tokens_revoked}`;
          }),
        ),
        outcome(other.begin(searchAs(r))),
      ]);
      expect(stopped).toMatch(STOPPED);
      tally(seen, searched);
      expect(await searchesToday(r.id)).toBe(1);
    }
    // A stop leaves the account, so its search is counted before the stop or after it.
    expect(Object.keys(seen)).toEqual(["allowed:true"]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  it("L1. one account's stop, held at its sessions, locks no other account: the other's request count, token capture, first-ever setting change and renewal each finish at once, and none waits for the stop", async () => {
    const a = await newRacer();
    const b = await unset();
    const bDevice = await signInWithCode(b.email);
    const h = await holdLock((tx) => tx`select 1 from auth.sessions where user_id = ${a.id} for update`);
    try {
      const stopping = await startStop(a.email);
      // The stop then holds everything it takes but the sessions.
      await blockedBy(third, stopping.pid, h.pid, stopping.answer, { what: "the stop" });
      const waited = new Set<number>();
      let watching = true;
      const watch = (async () => {
        while (watching) {
          const rows = await third`select pid from pg_stat_activity where ${stopping.pid}::int = any(pg_blocking_pids(pid))`;
          for (const row of rows) waited.add(row.pid as number);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      })();
      const quick = (step: Step) =>
        outcome(
          sql.begin(async (tx) => {
            await tx`set local lock_timeout = '2s'`;
            return step(tx);
          }),
        );
      const answers = {
        count: await quick(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${JSON.stringify(b.claims)}, true)`;
          await tx`set local role authenticated`;
          const [row] = await tx`select allowed from public.take_request('search', ${NO_LIMIT}, ${NO_LIMIT})`;
          return `allowed:${row.allowed}`;
        }),
        capture: await quick(async (tx) => {
          const [row] = await tx`select user_id from public.verify_capture_token(${b.tokenHash}, ${NO_LIMIT}, ${NO_LIMIT})`;
          return row.user_id === b.id ? "found" : "not found";
        }),
        setting: await quick(firstSettingChange(b)),
        renewal: await within(
          2_000,
          bDevice.auth.refreshSession().then(({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "renewed")),
        ),
      };
      watching = false;
      await watch;
      expect(answers).toEqual({ count: "allowed:true", capture: "found", setting: "changed", renewal: "renewed" });
      expect([...waited]).toEqual([]);
      expect(await h.finish()).toBe("released");
      expect(await stopping.answer).toMatch(STOPPED);
    } finally {
      await h.finish();
    }
  }, 60_000);

  it("P5. stop_account makes and locks the account's request counts first, as the deletion's step 0 does, takes auth.users `for update` after the setting and before the ban, and at its end removes only the count rows it made", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.stop_account(text)'::regprocedure`;
    const flat = (text: string) => text.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
    const body = flat(row.body as string);
    const steps = [
      // USE-301's check and lookup.
      "v_email := private.plain_address(p_email);",
      "where pg_catalog.lower(u.email) = v_email;",
      // The deletion's own statement and lock, for v_user.
      flat(STOP_COUNTS_MADE),
      STOP_COUNTS_FIRST,
      // USE-195's order.
      "perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;",
      "perform 1 from public.user_settings s where s.user_id = v_user for update;",
      "update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;",
      `${STOP_SETTING} on conflict (user_id) do update set skip_ai_by_default = true;`,
      STOP_ROW,
      "update auth.users set banned_until = pg_catalog.now() + interval '100 years' where id = v_user;",
      "delete from auth.sessions s where s.user_id = v_user;",
      STOP_UNMADE,
    ];
    for (const step of steps) expect(body.split(step), step).toHaveLength(2);
    const at = steps.map((step) => body.indexOf(step));
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    // Its one lock on the account's row is `for update`.
    expect(body.match(/\bfrom auth\.users u where u\.id = v_user for [a-z ]+;/g)).toEqual([STOP_ROW.replace("perform 1 ", "")]);
    // Its kinds are the deletion's, so a new kind fails this until the stop makes its row too (P1).
    const [fn] = await sql`select prosrc from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    const kinds = (text: string) => /unnest\(array\[([^\]]*)\]\)/.exec(text)?.[1];
    expect(kinds(row.body as string)).toBeDefined();
    expect(kinds(row.body as string)).toBe(kinds(fn.prosrc as string));
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
  });
});

// ---------------------------------------------------------------------------
// Threat 92, USE-228 (decision 204): the sign-in service's confirmation of an
// authenticator app's code takes the account's auth.users row first, at its
// challenge's verified_at, without waiting (confirm_takes_account_first on
// auth.mfa_challenges). The held cases follow QA's method (USE-168 comment
// acd3afcb). A1, A3r, A4, X1 and the races run the real sign-in service; A2,
// A3 and A5 run its statements in its order (T, on `other`), as postgres,
// with the real triggers. Their controls run T's first statement with every
// trigger off, as main has no trigger on auth.mfa_challenges and the
// statement changes no key, and end with exactly one side aborted.
// ---------------------------------------------------------------------------

/** An account with an authenticator app being set up through the real sign-in service: its session, the factor, its setup key and a challenge from that session. */
type AppAccount = { id: string; email: string; client: SupabaseClient; sessionId: string; factorId: string; key: string; challengeId: string };

/** What the sign-in service answered a code's confirmation: "verified", or its error's status and code; never the session itself. */
const verifyAnswer = (a: AppAccount, code = totp(a.key)) =>
  a.client.auth.mfa.verify({ factorId: a.factorId, challengeId: a.challengeId, code }).then(
    ({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "verified"),
    (error: Error) => `threw:${error.name}`,
  );

/** The answer, or "no answer in N s": a call that answers in time never waited for a lock timeout (20 s). */
const within = (ms: number, answer: Promise<string>) =>
  Promise.race([answer, new Promise<string>((resolve) => setTimeout(() => resolve(`no answer in ${ms / 1000} s`), ms))]);

/**
 * T's first statement, as the service's (models/challenge.go:85–89): the
 * challenge's verified_at. With `control`, every trigger is off for it, as
 * on main, and back on for the statements after it.
 */
const confirmChallenge =
  (a: AppAccount, control = false): Step =>
  async (tx) => {
    if (control) await tx`set local session_replication_role = replica`;
    await tx`update auth.mfa_challenges set verified_at = now() where id = ${a.challengeId}`;
    if (control) await tx`set local session_replication_role = origin`;
    return "challenge";
  };

/**
 * T's statements 2 to 7, as the service's, in its order: for a new app the
 * factor's status (models/factor.go:427–430); the session's app-code claim
 * (models/amr.go:28–36); the session, its level and factor
 * (api/token.go:395–450); the account's other sessions below `aal2`
 * (models/sessions.go:359); and its unconfirmed factors
 * (models/factor.go:375). It leaves out the refresh token's writes, which a
 * deletion reaches only through the session that statement 4 holds.
 */
const confirmRest =
  (a: AppAccount, newApp: boolean): Step =>
  async (tx) => {
    if (newApp) await tx`update auth.mfa_factors set status = 'verified', updated_at = now() where id = ${a.factorId}`;
    await tx`insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method)
             values (${randomUUID()}, ${a.sessionId}, now(), now(), 'totp')
             on conflict on constraint mfa_amr_claims_session_id_authentication_method_pkey do update set updated_at = excluded.updated_at`;
    await tx`select id from auth.sessions where id = ${a.sessionId} for update skip locked`;
    await tx`update auth.sessions set aal = 'aal2', factor_id = ${a.factorId}, updated_at = now() where id = ${a.sessionId}`;
    await tx`delete from auth.sessions where user_id = ${a.id} and aal < 'aal2'`;
    await tx`delete from auth.mfa_factors where user_id = ${a.id} and factor_type = 'totp' and status = 'unverified'`;
    return "confirmed";
  };

/**
 * H holds a Google sign-in's flow-state row of the account, which a deletion
 * clears only after auth.users and all of its cascade (USE-237). So a
 * deletion of the account waits there with every row the cascade deletes
 * already deleted. A row of a table that cascades would not do: the cascade
 * deletes the rows that name the account table by table, and only then the
 * rows those cascade to, such as the factors' challenges, so a deletion held
 * at the account's content key (account_keys) has deleted the factors but
 * not yet their challenges.
 */
async function holdPastCascade(userId: string) {
  const flow = randomUUID();
  await sql`insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
            values (${flow}, ${userId}, 'google', 'oauth', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
  return holdLock((tx) => tx`select 1 from auth.flow_state where id = ${flow} for update`);
}

/** An account signed in with an email code, with a new app enrolled and challenged through the real sign-in service; its id goes in `made`, for its describe's clean-up (USE-228, and USE-236 since). */
async function enrolledApp(made: string[]): Promise<AppAccount> {
  const email = `delete-app-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  made.push(id);
  const client = await signInWithCode(email);
  const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
  if (enrolled.error) throw new Error(`enroll: ${enrolled.error.code}`);
  const challenged = await client.auth.mfa.challenge({ factorId: enrolled.data.id });
  if (challenged.error) throw new Error(`challenge: ${challenged.error.code}`);
  return { id, email, client, sessionId: (await claimsOf(client)).session_id, factorId: enrolled.data.id, key: enrolled.data.totp.secret, challengeId: challenged.data.id };
}

describe("confirming an authenticator app's code takes the account first, without waiting (USE-228, threat 92)", () => {
  const made: string[] = [];

  afterAll(async () => {
    // A control whose deletion was the side aborted leaves its account, and a case that failed may leave one.
    const left = await sql`select id from auth.users where id = any(${made}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
  });

  /** An account signed in with an email code, with a new app enrolled and challenged through the real sign-in service. */
  const appAccount = () => enrolledApp(made);

  /** An account whose app is set up, signed in again with an email code, with a challenge from that new session: the code at sign-in. */
  async function appAtSignIn(): Promise<AppAccount> {
    const a = await appAccount();
    const set = await verifyAnswer(a);
    if (set !== "verified") throw new Error(`set up: ${set}`);
    const client = await signInWithCode(a.email);
    const challenged = await client.auth.mfa.challenge({ factorId: a.factorId });
    if (challenged.error) throw new Error(`challenge: ${challenged.error.code}`);
    return { ...a, client, sessionId: (await claimsOf(client)).session_id, challengeId: challenged.data.id };
  }

  /** H holds the account's other session, a second email-code sign-in, so a deletion deletes auth.users and then waits in its cascade, at the sessions, which it reaches before the factors on the local stack. */
  async function holdOtherSession(a: AppAccount) {
    const elsewhere = (await claimsOf(await signInWithCode(a.email))).session_id;
    expect(elsewhere).not.toBe(a.sessionId);
    return holdLock((tx) => tx`select 1 from auth.sessions where id = ${elsewhere} for update`);
  }

  /** A2's and A5's steps: T's first statement, held; a deletion, once it waits for T; then T's other statements and commit. Resolves with T's answer and the deletion's. */
  async function confirmationFirst(a: AppAccount, newApp: boolean, control = false): Promise<[string, string]> {
    const t = await holdSteps(other, confirmChallenge(a, control), confirmRest(a, newApp));
    try {
      const deleting = await startDeletion(a.id);
      // With the trigger at auth.users; on main at the challenge, past the sessions and the factor.
      await blockedBy(third, deleting.pid, t.pid, deleting.answer, { what: "the deletion" });
      return await Promise.all([t.finish(), deleting.answer]);
    } finally {
      await t.finish();
    }
  }

  it("A1. a new app's confirmation through the real service, held at its factor until the deletion waits for it: the confirmation succeeds, the deletion ends `deleted`, and nothing of the account is left", async () => {
    const a = await appAccount();
    const h = await holdLock((tx) => tx`select 1 from auth.mfa_factors where id = ${a.factorId} for update`);
    try {
      const verifying = verifyAnswer(a);
      const service = await serviceBlockedBy(h.pid, verifying);
      const deleting = await startDeletion(a.id);
      // The service holds the key share from its challenge, so the deletion waits at auth.users.
      await blockedBy(third, deleting.pid, service, deleting.answer, { what: "the deletion" });
      expect(await h.finish()).toBe("released");
      expect(await verifying).toBe("verified");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A2. a new app's confirmation (T), held after its challenge until the deletion waits for it: both finish, and nothing of the account is left", async () => {
    const a = await appAccount();
    expect(await confirmationFirst(a, true)).toEqual(["confirmed", "deleted"]);
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A2 with the challenge's statement as on main: they deadlock, and Postgres aborts one side", async () => {
    const a = await appAccount();
    const [confirmed, deleted] = await confirmationFirst(a, true, true);
    oneAborted(confirmed, deleted, /^confirmed$/);
  }, 60_000);

  it("A3. a new app's confirmation (T) after the deletion has deleted auth.users: it fails at once with 55P03, and the deletion ends `deleted`", async () => {
    const a = await appAccount();
    const h = await holdOtherSession(a);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const confirming = await startOn(other, async (tx) => (await confirmChallenge(a)(tx)) + (await confirmRest(a, true)(tx)));
      // Answered while H still holds the deletion, well inside the 20 s lock timeout: it never waited.
      expect(await within(10_000, confirming.answer)).toBe("error:55P03");
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A3 with the challenge's statement as on main: the factor's trigger waits for the deletion, whose cascade then waits for the factor, and Postgres aborts one side", async () => {
    const a = await appAccount();
    const h = await holdOtherSession(a);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const t = await holdSteps(other, confirmChallenge(a, true), confirmRest(a, true));
      const finishing = t.finish();
      // review_account_no_factor's key share on auth.users, which the deletion has deleted.
      await blockedBy(third, t.pid, deleting.pid, finishing, { what: "the confirmation" });
      expect(await h.finish()).toBe("released");
      const [confirmed, deleted] = await Promise.all([finishing, deleting.answer]);
      oneAborted(confirmed, deleted, /^confirmed$/);
    } finally {
      await h.finish();
    }
  }, 60_000);

  it("A3r. a new app's confirmation through the real service after the deletion has deleted auth.users: it fails at once, and the deletion ends `deleted`", async () => {
    const a = await appAccount();
    const h = await holdOtherSession(a);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      // The service answers any database refusal with 500; this one comes while H still holds the deletion.
      expect(await within(10_000, verifyAnswer(a))).toMatch(/^error:500:/);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A4. a new app's confirmation through the real service after the deletion's cascade has passed its challenge: it waits for the deletion, which ends `deleted`, and then fails", async () => {
    const a = await appAccount();
    const h = await holdPastCascade(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const verifying = verifyAnswer(a);
      // At its challenge, which the deletion has deleted.
      await serviceBlockedBy(deleting.pid, verifying);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
      expect(await verifying).toMatch(/^error:/);
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A5. the code at sign-in (T), held after its challenge until the deletion waits for it: both finish, and nothing of the account is left", async () => {
    const a = await appAtSignIn();
    expect(await confirmationFirst(a, false)).toEqual(["confirmed", "deleted"]);
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A5 with the challenge's statement as on main: the claim waits for the deleted session, the deletion for the challenge, and Postgres aborts one side", async () => {
    const a = await appAtSignIn();
    const [confirmed, deleted] = await confirmationFirst(a, false, true);
    oneAborted(confirmed, deleted, /^confirmed$/);
  }, 60_000);

  it("X1. another account's confirmation through the real service while an account's deletion is held past auth.users: it succeeds at once, and the deletion is untouched", async () => {
    const a = await appAccount();
    const b = await appAccount();
    const h = await holdOtherSession(a);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      expect(await within(10_000, verifyAnswer(b))).toBe("verified");
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    const [factor] = await sql`select status::text as status from auth.mfa_factors where id = ${b.factorId}`;
    expect(factor.status).toBe("verified");
  }, 60_000);

  it("R1. a new app's confirmation through the real service and the account's deletion at the same moment, 25 times: always `deleted`, and no deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await appAccount();
      const [verified, deleted] = await Promise.all([verifyAnswer(a), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, verified);
      expect(await leftOf(a.id)).toEqual({});
    }
    // A confirmation that came first succeeds; one that came later fails, with whatever error.
    expect(Object.keys(seen).filter((key) => key !== "verified" && !key.startsWith("error:"))).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  it("R2. the code at sign-in through the real service and the account's deletion at the same moment, 10 times: always `deleted`, and no deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < 10; round += 1) {
      const a = await appAtSignIn();
      const [verified, deleted] = await Promise.all([verifyAnswer(a), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, verified);
      expect(await leftOf(a.id)).toEqual({});
    }
    expect(Object.keys(seen).filter((key) => key !== "verified" && !key.startsWith("error:"))).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Threat 92, USE-236 (decision 211): removing a confirmed authenticator app
// takes the account's auth.users row first, without waiting, just before the
// factor's delete (removal_takes_account_first on auth.mfa_factors). The held
// cases follow QA's method (USE-168 comment acd3afcb). A1 to A3, X1, X2 and
// the race run the real sign-in service; S1 and S2 run its statements in its
// order (T, on `other`), and O1 the README's lost-app SQL, as postgres, with
// the real triggers, so those three show this trigger alone. S1's and S2's
// controls take the factor's lock without its delete, so without the
// triggers, as on main, and end with exactly one side aborted. Each account
// has one session, which confirmed its app: the code rule
// (removal_needs_code) lets that session remove it.
// ---------------------------------------------------------------------------

/** What the sign-in service answered a removal of the app: "removed", or its error's status and code. */
const unenrollAnswer = (a: AppAccount) =>
  a.client.auth.mfa.unenroll({ factorId: a.factorId }).then(
    ({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "removed"),
    (error: Error) => `threw:${error.name}`,
  );

/**
 * T's first statement, as the service's (api/mfa.go:1100): the factor's
 * delete. With `control`, the lock that delete takes on the factor, without
 * its triggers or its cascade to the challenges, as on main.
 */
const removeFactor =
  (a: AppAccount, control = false): Step =>
  async (tx) => {
    if (control) await tx`select 1 from auth.mfa_factors where id = ${a.factorId} for update`;
    else await tx`delete from auth.mfa_factors where id = ${a.factorId}`;
    return "factor";
  };

/**
 * T's statements 2 and 3, as the service's DowngradeSessionsToAAL1
 * (models/factor.go:449–463; models/sessions.go:355–357): the session's
 * app-code claim, then the sessions that named the factor back to aal1. It
 * leaves out the recovery-code sets, which no account has, and the log row,
 * which no deletion waits for. A control's T rolls back at the end, so its
 * answer is `error:rolled-back` once its statements have run.
 */
const downgradeSessions =
  (a: AppAccount, rollBack = false): Step =>
  async (tx) => {
    await tx`delete from auth.mfa_amr_claims where session_id = ${a.sessionId} and authentication_method = 'totp'`;
    await tx`update auth.sessions set aal = 'aal1', factor_id = null where user_id = ${a.id} and factor_id = ${a.factorId}`;
    if (rollBack) throw Object.assign(new Error("a control's removal changes nothing"), { code: "rolled-back" });
    return "removed";
  };

/**
 * The sign-in service's tables that only a deletion's cascade touches, of
 * which the backend holds a lock: none until its delete of auth.users has
 * gone through, since each of the cascade's deletes locks its table and
 * keeps the lock. Asked on `third`.
 */
async function cascadeLocksOf(pid: number): Promise<string[]> {
  const rows = await third`
    select distinct l.relation::regclass::text as name from pg_locks l
     where l.pid = ${pid} and l.locktype = 'relation'
       and l.relation = any(array['auth.sessions', 'auth.refresh_tokens', 'auth.mfa_amr_claims', 'auth.mfa_factors', 'auth.mfa_challenges']::regclass[])
     order by 1`;
  return rows.map((row) => row.name as string);
}

/**
 * Whether removal_needs_code would let the account's own removal through
 * now: one live session, and an app code from a live session in the last 5
 * minutes (20261207060000_second_step.sql). Asked on `third`.
 */
async function codeRuleLets(a: AppAccount): Promise<boolean> {
  const [row] = await third`
    select (select count(*) from auth.sessions s where s.user_id = ${a.id} and (s.not_after is null or s.not_after > now())) = 1
       and exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id
                    where s.user_id = ${a.id} and (s.not_after is null or s.not_after > now())
                      and c.authentication_method = 'totp' and c.updated_at > now() - interval '5 minutes') as lets`;
  return row.lets as boolean;
}

describe("removing an authenticator app during the deletion (USE-236, threat 92)", () => {
  const made: string[] = [];

  afterAll(async () => {
    // A control whose deletion was the side aborted leaves its account, and a case that failed may leave one.
    const left = await sql`select id from auth.users where id = any(${made}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
  });

  /** An account whose one session set its app up through the real sign-in service: a confirmed factor, an aal2 session and a fresh app-code claim. */
  async function appOn(): Promise<AppAccount> {
    const a = await enrolledApp(made);
    const set = await verifyAnswer(a);
    if (set !== "verified") throw new Error(`set up: ${set}`);
    return a;
  }

  /** H holds the account's sessions, so a deletion deletes auth.users and the identities, then waits there, short of the factors, which its cascade reaches after the sessions on the local stack. */
  const holdSessions = (id: string) => holdLock((tx) => tx`select 1 from auth.sessions where user_id = ${id} for update`);

  /** S2's steps: T's first statement, held; a deletion, once it waits for T; then T's other statements. Resolves with T's answer and the deletion's. */
  async function removalFirst(a: AppAccount, control = false): Promise<[string, string]> {
    const t = await holdSteps(other, removeFactor(a, control), downgradeSessions(a, control));
    try {
      const deleting = await startDeletion(a.id);
      // With the trigger at auth.users; on main at the factor, past the sessions.
      await blockedBy(third, deleting.pid, t.pid, deleting.answer, { what: "the deletion" });
      return await Promise.all([t.finish(), deleting.answer]);
    } finally {
      await t.finish();
    }
  }

  it("A1. a removal through the real service, held at its session's app-code claim until the deletion waits for it at the account's row: the removal succeeds, the deletion ends `deleted`, and nothing of the account is left, not even in the sign-in log", async () => {
    const a = await appOn();
    const h = await holdLock((tx) => tx`select 1 from auth.mfa_amr_claims where session_id = ${a.sessionId} and authentication_method = 'totp' for update`);
    try {
      const removing = unenrollAnswer(a);
      const service = await serviceBlockedBy(h.pid, removing);
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, service, deleting.answer, { what: "the deletion" });
      // At the account's row, which the service took before the factor's delete: the deletion's cascade hasn't begun. On
      // main the deletion would pass the row and wait at the factor, holding the cascade's locks. A key share of its own on
      // the row, from a row its first steps make (USE-181), doesn't conflict with the service's, so it still waits here.
      expect(await cascadeLocksOf(deleting.pid)).toEqual([]);
      expect(await h.finish()).toBe("released");
      expect(await removing).toBe("removed");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
    // The removal's log row came before the deletion, which clears the log after the account (USE-237).
    expect(await auditActionsOf(a.id, a.email)).toEqual([]);
  }, 60_000);

  it("A2. a removal through the real service after the deletion has deleted auth.users, which the code rule lets through: it fails at once, and the deletion ends `deleted`", async () => {
    const a = await appOn();
    const h = await holdSessions(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      // So a refusal can only come from a lock on the account's row.
      expect(await codeRuleLets(a)).toBe(true);
      // The service answers any database refusal with 500; this one comes while H still holds the deletion, well inside the 20 s lock timeout.
      expect(await within(10_000, unenrollAnswer(a))).toMatch(/^error:500:/);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("A3. a removal through the real service after the deletion's cascade has taken the factor: it waits for the deletion, which ends `deleted`, then succeeds with nothing to remove, and only its sign-in log row is left (threat 233)", async () => {
    const a = await appOn();
    const h = await holdPastCascade(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      // Past its whole cascade, the factors among it, in whatever order this database runs it.
      expect(await cascadeLocksOf(deleting.pid)).toContain("auth.mfa_factors");
      const removing = unenrollAnswer(a);
      // At its factor, which the deletion has deleted.
      await serviceBlockedBy(deleting.pid, removing);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
      expect(await removing).toBe("removed");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
    // Written after the deletion had cleared the log.
    expect(await auditActionsOf(a.id, a.email)).toEqual(["factor_unenrolled"]);
  }, 60_000);

  it("S1. a removal (T) after the deletion has deleted auth.users: its factor's delete fails at once with 55P03, and the deletion ends `deleted`", async () => {
    const a = await appOn();
    const h = await holdSessions(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const removing = await startOn(other, async (tx) => (await removeFactor(a)(tx)) + (await downgradeSessions(a)(tx)));
      expect(await within(10_000, removing.answer)).toBe("error:55P03");
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("S1 with the factor's statement as on main: the deletion passes the sessions and waits for the factor, the removal's sessions update waits for the deletion, and Postgres aborts one side", async () => {
    const a = await appOn();
    const h = await holdSessions(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const t = await holdSteps(other, removeFactor(a, true), downgradeSessions(a, true));
      try {
        expect(t.first).toBe("factor");
        expect(await h.finish()).toBe("released");
        await blockedBy(third, deleting.pid, t.pid, deleting.answer, { what: "the deletion" });
        const [removed, deleted] = await Promise.all([t.finish(), deleting.answer]);
        oneAborted(removed, deleted, /^error:rolled-back$/);
      } finally {
        await t.finish();
      }
    } finally {
      await h.finish();
    }
  }, 60_000);

  it("S2. a removal (T), held after its factor's delete until the deletion waits for it: both finish, and nothing of the account is left", async () => {
    const a = await appOn();
    expect(await removalFirst(a)).toEqual(["removed", "deleted"]);
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("S2 with the factor's statement as on main: they deadlock, and Postgres aborts one side", async () => {
    const a = await appOn();
    const [removed, deleted] = await removalFirst(a, true);
    oneAborted(removed, deleted, /^error:rolled-back$/);
  }, 60_000);

  it("O1. the README's lost-app SQL after the deletion has deleted auth.users: it fails at once with the message the README quotes, and the deletion ends `deleted`", async () => {
    const a = await appOn();
    const h = await holdSessions(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      // Step 2's first statement, as the owner runs it in the SQL Editor.
      const lostApp = other
        .begin(async (tx) => {
          await tx`set local lock_timeout = '20s'`;
          await tx`delete from auth.mfa_factors where user_id = ${a.id}`;
          return "removed";
        })
        .catch((error: { code?: string; message?: string }) => `error:${error.code ?? "unknown"}:${error.message}`);
      expect(await within(10_000, lostApp)).toBe('error:55P03:could not obtain lock on row in relation "users"');
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("X1. another account's removal through the real service while an account's deletion is held past auth.users: it succeeds at once, and the deletion is untouched", async () => {
    const a = await appOn();
    const b = await appOn();
    const h = await holdSessions(a.id);
    try {
      const deleting = await startDeletion(a.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      expect(await within(10_000, unenrollAnswer(b))).toBe("removed");
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    const [factor] = await sql`select count(*)::int as n from auth.mfa_factors where id = ${b.factorId}`;
    expect(factor.n).toBe(0);
    expect(await leftOf(a.id)).toEqual({});
  }, 60_000);

  it("X2. another account's setup, whose sweep deletes an old unconfirmed app of an account whose deletion is held past auth.users: it succeeds at once, and the deletion ends `deleted`", async () => {
    // C: an app setup started and never challenged, older than the service's 5 minutes.
    const cEmail = `delete-app-${randomUUID()}@example.test`;
    const c = await createAccount(cEmail);
    made.push(c);
    const cEnrolled = await (await signInWithCode(cEmail)).auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (cEnrolled.error) throw new Error(`enroll: ${cEnrolled.error.code}`);
    await sql`update auth.mfa_factors set created_at = now() - interval '10 minutes' where id = ${cEnrolled.data.id}`;
    // B: signed in, with no app.
    const bEmail = `delete-app-${randomUUID()}@example.test`;
    made.push(await createAccount(bEmail));
    const b = await signInWithCode(bEmail);
    const h = await holdSessions(c);
    try {
      const deleting = await startDeletion(c);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      // Every setup first deletes every account's old unconfirmed apps (models/factor.go:500–512), C's among them.
      const setUp = b.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" }).then(
        ({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "enrolled"),
        (error: Error) => `threw:${error.name}`,
      );
      expect(await within(10_000, setUp)).toBe("enrolled");
      const [swept] = await third`select count(*)::int as n from auth.mfa_factors where id = ${cEnrolled.data.id}`;
      expect(swept.n).toBe(0);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect(await leftOf(c)).toEqual({});
  }, 60_000);

  it("R1. a removal through the real service and the account's deletion at the same moment, 25 times: always `deleted`, and no deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await appOn();
      const [removed, deleted] = await Promise.all([unenrollAnswer(a), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, removed);
      // Not the sign-in log: a removal that came after the deletion leaves its row there (threat 233).
      expect(await leftOf(a.id)).toEqual({});
    }
    // A removal that came first succeeds; one that came later fails at once, or finds nothing left to remove.
    expect(Object.keys(seen).filter((key) => key !== "removed" && !key.startsWith("error:"))).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);
});

// ---------------------------------------------------------------------------
// USE-243 (threat 92, decision 213): a Google sign-in's return for an account
// already linked updates the account's identity (api/external.go:411), then
// the account's row (414, 417). A deletion took the account's row, then its
// cascade the identity, so the two could meet in a cycle. The deletion now
// locks the account's identities first, directly before it deletes the
// account: a return that meets it waits at the identity, holding nothing the
// deletion needs. The return is the stand-in in tests/db/google-return.ts, on
// the service's own role: Google can't answer on the local stack.
// ---------------------------------------------------------------------------

/** The statement USE-243 added to private.delete_account_now, exactly as its body has it. */
const IDENTITIES_LOCK = "  perform 1 from auth.identities i where i.user_id = p_user order by i.id for update;\n";

type Linked = GoogleAccount & { flow: string };

describe("a deletion takes the account's identities before the account, as a Google sign-in's return does (USE-243, threat 92)", () => {
  const made: Linked[] = [];
  const service = serviceRole(local.dbUrl);

  afterAll(async () => {
    // A control whose deletion was the side aborted leaves its account, and a case that failed may leave one.
    const left = await sql`select id from auth.users where id = any(${made.map((a) => a.id)}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
    // What a control's return wrote, or a case that failed, and sign-ins never filled.
    for (const a of made) await sql`select private.forget_sign_in_records(${a.id}::uuid, ${a.email})`;
    await sql`delete from auth.flow_state where id = any(${made.map((a) => a.flow).filter(Boolean)}::uuid[])`;
    await service.end();
  });

  /** An account at the made-up Workspace domain with a Google identity linked, as a first return links it, and a Google sign-in in progress. */
  async function linked(): Promise<Linked> {
    const email = `delete-google-${randomUUID()}@${WORKSPACE}`;
    const a: Linked = { id: await createAccount(email), email, identityId: "", flow: "" };
    made.push(a);
    a.identityId = await linkGoogle(service, a.id, email);
    a.flow = await startGoogle(service);
    return a;
  }

  /** The return, on the service's role, in a transaction of its own, as startOn starts a call: "committed", or its error code. */
  const startReturn = (a: Linked) => startOn(service, (tx) => returnSteps(tx, a, a.flow));

  /**
   * The account's request counts and settings row, made with the deletion's
   * own statements, as an account that has used the app has them. The
   * deletion then makes no row at its first statements, and takes no lock on
   * the account's row before its delete.
   */
  async function used(a: Linked): Promise<void> {
    for (const statement of [COUNTS_MADE, SETTINGS_MADE]) await sql.unsafe(statement.replaceAll("p_user", "$1::uuid"), [a.id]);
    expect(await sql`select kind from private.request_counts where user_id = ${a.id}`).toHaveLength(6);
  }

  /**
   * The architect's holds (plan 888076dc, section 3). H holds the account's
   * row. A new account's deletion still takes its first statement's lock on
   * that row, as it makes the missing request counts (USE-181), and its
   * delete waits for H. The return is sent once it does, and waits behind
   * the deletion; then H ends.
   * Resolves with the return's answer and the deletion's.
   */
  async function heldAtAccount(a: Linked, control?: Control): Promise<[string, string]> {
    const h = await holdLock((tx) => tx`select 1 from auth.users where id = ${a.id} for no key update`);
    try {
      const deleting = await startDeletion(a.id, control);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const returning = await startReturn(a);
      // With the change, at the identity (411), which the deletion holds. As on main, at the account (414), queued behind the deletion at the row's tuple lock, for a used account (the control).
      await blockedBy(third, returning.pid, deleting.pid, returning.answer, { what: "the return" });
      expect(await h.finish()).toBe("released");
      return await Promise.all([returning.answer, deleting.answer]);
    } finally {
      await h.finish();
    }
  }

  it.each([
    ["new", false],
    ["whose request counts and settings exist", true],
  ] as const)("H1. a Google sign-in's return for a linked account (stand-in), %s, sent while the deletion waits at the account: it waits at the identity, the deletion ends `deleted`, and the return is refused at its flow-state row, leaving nothing", async (_name, wasUsed) => {
    const a = await linked();
    if (wasUsed) await used(a);
    // Since USE-242 the database refuses the flow-state row the return then fills with the deleted account, and its log row goes with it (threat 233).
    expect(await heldAtAccount(a)).toEqual(["error:23503", "deleted"]);
    expect(await swapFindsAccount(sql, a.flow)).toBe(false);
    expect(await leftOf(a.id)).toEqual({});
    expect(await auditActionsOf(a.id, a.email)).toEqual([]);
  }, 60_000);

  // A new account's deletion as on main would hold a key-share lock on the
  // account's row from its first statement, and so wait at its delete as a
  // member of the row's lock, which Postgres lets skip the tuple lock that
  // queues the waiters. The return would then wait for H beside it, not
  // behind it, and the two would race for the row once H ends: a return that
  // got there first would finish, with no deadlock to show. A used account's
  // deletion takes the tuple lock, so it gets the row first every time.
  it("H1 with the deletion as on main, for an account whose request counts and settings exist: the return holds the identity and waits for the account, the deletion holds the account and waits for the identity, and Postgres aborts one side", async () => {
    const a = await linked();
    await used(a);
    const [returned, deleted] = await heldAtAccount(a, await withoutMade(IDENTITIES_LOCK, "delete_account_identities_later"));
    oneAborted(returned, deleted, /^committed$/);
  }, 60_000);

  it("R1. a Google sign-in's return for a linked account (stand-in) and the account's deletion at the same moment, 25 times: always `deleted`, nothing left, and no deadlock", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await linked();
      const [returned, deleted] = await Promise.all([startReturn(a).then((r) => r.answer), deletion(a.id)]);
      expect(deleted).toBe("deleted");
      tally(seen, returned);
      // Since USE-242 a return that came second is refused at its flow-state row, and leaves nothing either (threat 233).
      expect(await leftOf(a.id)).toEqual({});
      expect(await auditActionsOf(a.id, a.email)).toEqual([]);
    }
    // A return that came first finishes before the deletion; one that came second finds nothing of the account to write, and is refused at its flow-state row.
    expect(Object.keys(seen).filter((key) => key !== "committed" && key !== "error:23503")).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  it("locks the identities once, after the app's rows and right before it deletes the account, waiting, and keeps every marker, its owner's rights and its pinned search path", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.delete_account_now(uuid)'::regprocedure`;
    const body = row.body as string;
    for (const marker of ["-- USE-243", "-- USE-181", "-- USE-237", "-- USE-168"]) expect(body).toContain(marker);
    expect(body.split(IDENTITIES_LOCK)).toHaveLength(2);
    const lock = body.indexOf(IDENTITIES_LOCK);
    expect(lock).toBeGreaterThan(body.indexOf("perform 1 from public.usage u where u.user_id = p_user order by u.day for update;"));
    // Only comments between the lock and the delete.
    const between = body.slice(lock + IDENTITIES_LOCK.length, body.indexOf(DELETE_RETURNING));
    expect(between.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("--"))).toEqual([]);
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: true, config: ['search_path=""'] });
  });
});

// ---------------------------------------------------------------------------
// Threat 92, USE-222 (decision 231): the owner's private.remove_authenticator
// takes the account's auth.users row with a key share, then every row it
// removes or its cascade reaches, each `nowait`, and deletes only the factors
// and sessions it locked. So it never waits for a lock: while a deletion or
// the sign-in service holds one of those rows it fails at once with 55P03 and
// changes nothing (N1, N3, N4), and what comes after it waits for it, holding
// nothing it needs (N2, N5). Each account has its app on through the real
// sign-in service, a setup started and never finished, its complete session
// and a session that has given only the email code. Every call has no lock
// timeout, so one that waited would run into its 15 s statement timeout
// instead of failing at once. The control runs the 22 December plan's
// statements, whose factors' lock waits, against the code at sign-in.
// ---------------------------------------------------------------------------

/** An account as USE-222's cases have it: AppAccount's app confirmed, a second setup never finished, and an email-code-only session. */
type RemovalAccount = AppAccount & { unfinishedId: string; emailOnly: SupabaseClient; emailOnlySession: string };

/** private.remove_authenticator by the account's address, as the first statement of a transaction that would wait for a lock until its statement timeout. */
const removalStep =
  (email: string): Step =>
  async (tx) => {
    await tx`set local lock_timeout = 0`;
    await tx`set local statement_timeout = '15s'`;
    const [row] = await tx`select private.remove_authenticator(${email}) as answer`;
    return row.answer as string;
  };

/** The removal on `conn`, in a transaction of its own, as the owner runs it in the SQL Editor: its answer, or its error's code and message, and how long it took. */
async function removeByAddress(conn: postgres.Sql, email: string): Promise<{ answer: string; ms: number }> {
  const started = Date.now();
  const answer = await conn
    .begin((tx) => removalStep(email)(tx))
    .catch((error: { code?: string; message?: string }) => `error:${error.code ?? "unknown"}:${error.message}`);
  return { answer, ms: Date.now() - started };
}

/**
 * The 22 December plan's statements, as postgres: the account's row with a
 * key share, its factors `for update`, waiting, then the two deletes by
 * `user_id`. The control's removal.
 */
const plannedRemoval =
  (id: string): Step =>
  async (tx) => {
    await tx`select 1 from auth.users where id = ${id} for key share nowait`;
    await tx`select 1 from auth.mfa_factors where user_id = ${id} order by id for update`;
    await tx`delete from auth.mfa_factors where user_id = ${id}`;
    await tx`delete from auth.sessions where user_id = ${id}`;
    return "removed";
  };

/** The account's apps and sessions, counted on `third`, which no case holds. */
async function appsAndSessions(id: string) {
  const [row] = await third`
    select (select count(*)::int from auth.mfa_factors where user_id = ${id}) as factors,
           (select count(*)::int from auth.mfa_factors where user_id = ${id} and status = 'verified') as verified,
           (select count(*)::int from auth.sessions where user_id = ${id}) as sessions,
           (select count(*)::int from auth.sessions where user_id = ${id} and aal = 'aal2') as complete`;
  return { ...row };
}

const NONE_LEFT = { factors: 0, verified: 0, sessions: 0, complete: 0 };

describe("the owner's removal by address takes every row first, without waiting (USE-222, threat 92)", () => {
  const made: string[] = [];

  afterAll(async () => {
    // Every case leaves its account, but for those that delete it.
    const left = await sql`select id from auth.users where id = any(${made}::uuid[])`;
    for (const row of left) await deleteAccount(row.id as string);
  });

  /** An account with its app on through the real sign-in service, a second setup started from its complete session and never finished, and an email-code-only session. */
  async function removalAccount(): Promise<RemovalAccount> {
    const a = await enrolledApp(made);
    const set = await verifyAnswer(a);
    if (set !== "verified") throw new Error(`set up: ${set}`);
    const unfinished = await a.client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Unfinished app", issuer: "Tuckaway" });
    if (unfinished.error) throw new Error(`enroll: ${unfinished.error.code}`);
    const emailOnly = await signInWithCode(a.email);
    const r = { ...a, unfinishedId: unfinished.data.id, emailOnly, emailOnlySession: (await claimsOf(emailOnly)).session_id };
    expect(await appsAndSessions(r.id)).toEqual({ factors: 2, verified: 1, sessions: 2, complete: 1 });
    return r;
  }

  /** The code at sign-in: a challenge for the confirmed app from the email-code-only session, as USE-228's A5 has it. */
  async function codeAtSignIn(r: RemovalAccount): Promise<AppAccount> {
    const challenged = await r.emailOnly.auth.mfa.challenge({ factorId: r.factorId });
    if (challenged.error) throw new Error(`challenge: ${challenged.error.code}`);
    return { ...r, client: r.emailOnly, sessionId: r.emailOnlySession, challengeId: challenged.data.id };
  }

  it("N1. during the account's deletion, held past auth.users: it fails at once with 55P03 on the account's row, and changes nothing; once the deletion ends, it answers not_found", async () => {
    const r = await removalAccount();
    const before = await appsAndSessions(r.id);
    const h = await holdPastCascade(r.id);
    try {
      const deleting = await startDeletion(r.id);
      await blockedBy(third, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const removing = await removeByAddress(other, r.email);
      expect(removing.answer).toBe('error:55P03:could not obtain lock on row in relation "users"');
      expect(removing.ms).toBeLessThan(3_000);
      expect(await appsAndSessions(r.id)).toEqual(before);
      expect(await h.finish()).toBe("released");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await h.finish();
    }
    expect((await removeByAddress(other, r.email)).answer).toBe("not_found");
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("N2. the removal first, held open: a deletion waits for it, and after the commit ends `deleted`, with nothing of the account left", async () => {
    const r = await removalAccount();
    const t = await holdSteps(other, removalStep(r.email), async () => "committed");
    try {
      expect(t.first).toBe("removed");
      const deleting = await startDeletion(r.id);
      await blockedBy(third, deleting.pid, t.pid, deleting.answer, { what: "the deletion" });
      expect(await t.finish()).toBe("committed");
      expect(await deleting.answer).toBe("deleted");
    } finally {
      await t.finish();
    }
    expect(await leftOf(r.id)).toEqual({});
  }, 60_000);

  it("N3. the code at sign-in (T), held after its challenge: the removal fails at once with 55P03 on the challenge, and changes nothing; after T commits, it answers removed and no session is left, T's complete one included", async () => {
    const r = await removalAccount();
    const s = await codeAtSignIn(r);
    const before = await appsAndSessions(r.id);
    const t = await holdSteps(fourth, confirmChallenge(s), confirmRest(s, false));
    try {
      expect(t.first).toBe("challenge");
      const removing = await removeByAddress(other, r.email);
      expect(removing.answer).toBe('error:55P03:could not obtain lock on row in relation "mfa_challenges"');
      expect(removing.ms).toBeLessThan(3_000);
      expect(await appsAndSessions(r.id)).toEqual(before);
      expect(await t.finish()).toBe("confirmed");
    } finally {
      await t.finish();
    }
    // T made its session complete, and removed the unfinished setup.
    expect(await appsAndSessions(r.id)).toEqual({ factors: 1, verified: 1, sessions: 2, complete: 2 });
    expect((await removeByAddress(other, r.email)).answer).toBe("removed");
    expect(await appsAndSessions(r.id)).toEqual(NONE_LEFT);
  }, 60_000);

  it("N3 with the 22 December plan's statements: the removal holds the factors and waits for T's challenge, T waits for the unfinished setup, and Postgres aborts one side", async () => {
    const r = await removalAccount();
    const s = await codeAtSignIn(r);
    const t = await holdSteps(fourth, confirmChallenge(s), confirmRest(s, false));
    try {
      const removing = await startOn(other, plannedRemoval(r.id));
      // At the challenge, which its factor's delete cascades to, with every factor of the account locked.
      await blockedBy(third, removing.pid, t.pid, removing.answer, { what: "the removal" });
      const [confirmed, removed] = await Promise.all([t.finish(), removing.answer]);
      if (confirmed === "error:40P01") expect(removed).toBe("removed");
      else expect([confirmed, removed]).toEqual(["confirmed", "error:40P01"]);
    } finally {
      await t.finish();
    }
  }, 60_000);

  it.each([
    ["mfa_factors", "the confirmed app", (tx: postgres.TransactionSql, r: RemovalAccount) => tx`select 1 from auth.mfa_factors where id = ${r.factorId} for update`],
    ["sessions", "the complete session, as a renewal holds it", (tx: postgres.TransactionSql, r: RemovalAccount) => tx`select 1 from auth.sessions where id = ${r.sessionId} for update`],
    [
      "refresh_tokens",
      "a refresh token of the complete session",
      (tx: postgres.TransactionSql, r: RemovalAccount) => tx`select 1 from auth.refresh_tokens where session_id = ${r.sessionId} order by id limit 1 for update`,
    ],
    [
      "mfa_amr_claims",
      "the complete session's app-code claim",
      (tx: postgres.TransactionSql, r: RemovalAccount) => tx`select 1 from auth.mfa_amr_claims where session_id = ${r.sessionId} and authentication_method = 'totp' for update`,
    ],
  ] as const)("N4. a row of %s (%s), held for update: the removal fails at once with 55P03 naming that table, and changes nothing; after the release, it answers removed", async (table, _what, hold) => {
    const r = await removalAccount();
    const before = await appsAndSessions(r.id);
    const h = await holdLock(async (tx) => expect(await hold(tx, r)).toHaveLength(1));
    try {
      const removing = await removeByAddress(other, r.email);
      expect(removing.answer).toBe(`error:55P03:could not obtain lock on row in relation "${table}"`);
      expect(removing.ms).toBeLessThan(3_000);
      expect(await appsAndSessions(r.id)).toEqual(before);
      expect(await h.finish()).toBe("released");
    } finally {
      await h.finish();
    }
    expect((await removeByAddress(other, r.email)).answer).toBe("removed");
    expect(await appsAndSessions(r.id)).toEqual(NONE_LEFT);
  }, 60_000);

  it("N5. the removal first, held open, then the code at sign-in through the real sign-in service: the service waits for it, and after the commit the code isn't accepted and no session is complete", async () => {
    const r = await removalAccount();
    const s = await codeAtSignIn(r);
    const t = await holdSteps(other, removalStep(r.email), async () => "committed");
    try {
      expect(t.first).toBe("removed");
      const verifying = verifyAnswer(s);
      await waiterOf(third, t.pid, verifying, "supabase_auth_admin");
      // Inside the service's 10 s request limit.
      expect(await within(5_000, t.finish())).toBe("committed");
      expect(await verifying).not.toBe("verified");
    } finally {
      await t.finish();
    }
    expect(await appsAndSessions(r.id)).toEqual(NONE_LEFT);
    // An email code alone then reaches the account.
    const back = await signInWithCode(r.email);
    expect((await back.rpc("session_state")).data).toBe("live");
  }, 60_000);

  it("X1. other accounts don't wait for it: while it is held open on one account, another's code at sign-in, another's removal and a token renewal through the real sign-in service each succeed at once", async () => {
    const x = await removalAccount();
    const y = await removalAccount();
    const ySignIn = await codeAtSignIn(y);
    // W: one session, which confirmed its app just now, so the code rule lets it remove the app, as in USE-236's X1.
    const w = await enrolledApp(made);
    expect(await verifyAnswer(w)).toBe("verified");
    const t = await holdSteps(other, removalStep(x.email), async () => "committed");
    try {
      expect(t.first).toBe("removed");
      expect(await within(3_000, verifyAnswer(ySignIn))).toBe("verified");
      expect(await within(3_000, unenrollAnswer(w))).toBe("removed");
      expect(await within(3_000, answered(y.client.auth.refreshSession()))).toBe("session");
      expect(await t.finish()).toBe("committed");
    } finally {
      await t.finish();
    }
    expect(await appsAndSessions(x.id)).toEqual(NONE_LEFT);
    expect(await appsAndSessions(y.id)).toMatchObject({ verified: 1, sessions: 2, complete: 2 });
    expect(await appsAndSessions(w.id)).toMatchObject({ factors: 0, sessions: 1 });
  }, 60_000);

  it("R1. the removal and the code at sign-in through the real sign-in service on the same account, at the same moment, 10 times: no deadlock, and each round ends with no app and none of the account's sessions", async () => {
    const before = await settledDeadlocks();
    const seen: Record<string, number> = {};
    for (let round = 0; round < 10; round += 1) {
      const r = await removalAccount();
      const s = await codeAtSignIn(r);
      const [verified, first] = await Promise.all([verifyAnswer(s), removeByAddress(other, r.email)]);
      tally(seen, `code ${verified}, removal ${first.answer.startsWith("error:55P03:") ? "error:55P03" : first.answer}`);
      // A removal that met the code's rows failed at once and changed nothing: the owner runs it again, as the README says.
      let removal = first.answer;
      for (let again = 0; again < 5 && removal.startsWith("error:55P03:"); again += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        removal = (await removeByAddress(other, r.email)).answer;
      }
      expect(removal).toBe("removed");
      const [left] = await third`
        select (select count(*)::int from auth.mfa_factors where user_id = ${r.id}) as factors,
               (select count(*)::int from auth.sessions where id = any(${[r.sessionId, r.emailOnlySession]}::uuid[])) as sessions`;
      expect({ ...left }).toEqual({ factors: 0, sessions: 0 });
    }
    // Every removal answered at once: removed, or 55P03 and then removed.
    expect(Object.keys(seen).filter((key) => !/, removal (removed|error:55P03)$/.test(key))).toEqual([]);
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  it("P1. takes the account's row with a key share first, then each later row `for update nowait`, all before its first delete, and deletes only the rows it locked", async () => {
    const [row] = await sql`select regexp_replace(prosrc, '--[^\n]*', '', 'g') as body from pg_proc where oid = 'private.remove_authenticator(text)'::regprocedure`;
    const body = (row.body as string).replace(/\s+/g, " ");
    expect(body.match(/\bfor\s+(key\s+share|share|no\s+key\s+update|update)\b(\s+nowait)?/g)).toEqual([
      "for key share nowait",
      "for update nowait",
      "for update nowait",
      "for update nowait",
      "for update nowait",
      "for update nowait",
    ]);
    // The key share, then the check for an account deleted between the lookup and the lock, which no test can place.
    expect(body.split("perform 1 from auth.users u where u.id = v_user for key share nowait; if not found then return 'not_found'; end if;")).toHaveLength(2);
    const order = [
      "from auth.users u where u.id = v_user for key share nowait",
      "from auth.mfa_factors f where f.user_id = v_user order by f.id for update nowait",
      "from auth.mfa_challenges c where c.factor_id = any (v_factors) order by c.id for update nowait",
      "from auth.sessions s where s.user_id = v_user order by s.id for update nowait",
      "from auth.refresh_tokens r where r.session_id = any (v_sessions) order by r.id for update nowait",
      "from auth.mfa_amr_claims a where a.session_id = any (v_sessions) order by a.id for update nowait",
    ].map((text) => body.indexOf(text));
    expect(order.filter((at) => at < 0)).toEqual([]);
    expect([...order].sort((p, q) => p - q)).toEqual(order);
    expect(body.match(/\bdelete from [^;]+;/g)).toEqual(["delete from auth.mfa_factors f where f.id = any (v_factors);", "delete from auth.sessions s where s.id = any (v_sessions);"]);
    expect(body.lastIndexOf(" nowait")).toBeLessThan(body.indexOf("delete from"));
  });

  it("P2. its deletes reach exactly the tables it locks, and the two recovery-code tables, which hold no row", async () => {
    const keys = await sql<{ table: string; column: string; target: string; on_delete: string }[]>`
      with recursive reach(rel) as (
        select rel from (values ('auth.mfa_factors'::regclass::oid), ('auth.sessions'::regclass::oid)) v(rel)
        union
        select c.conrelid from pg_constraint c join reach r on c.confrelid = r.rel where c.contype = 'f' and c.confdeltype = 'c'
      )
      select c.conrelid::regclass::text as "table", a.attname::text as "column", c.confrelid::regclass::text as target, c.confdeltype::text as on_delete
        from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and c.confrelid in (select rel from reach) and pg_catalog.cardinality(c.conkey) = 1`;
    // Sorted here, by code unit, so the order doesn't rest on the database's own sort order for text.
    const key = (row: { table: string; column: string }) => `${row.table} ${row.column}`;
    const sorted = keys.map((row) => ({ ...row })).sort((p, q) => (key(p) < key(q) ? -1 : 1));
    expect(sorted).toEqual([
      { table: "auth.mfa_amr_claims", column: "session_id", target: "auth.sessions", on_delete: "c" },
      { table: "auth.mfa_challenges", column: "factor_id", target: "auth.mfa_factors", on_delete: "c" },
      { table: "auth.mfa_recovery_code_sets", column: "mfa_factor_id", target: "auth.mfa_factors", on_delete: "c" },
      { table: "auth.mfa_recovery_codes", column: "mfa_recovery_code_set_id", target: "auth.mfa_recovery_code_sets", on_delete: "c" },
      { table: "auth.refresh_tokens", column: "session_id", target: "auth.sessions", on_delete: "c" },
    ]);
    const [{ many }] = await sql`
      select count(*)::int as many from pg_constraint c
       where c.contype = 'f' and pg_catalog.cardinality(c.conkey) > 1
         and c.confrelid in ('auth.mfa_factors'::regclass, 'auth.sessions'::regclass, 'auth.mfa_recovery_code_sets'::regclass)`;
    expect(many).toBe(0);
    const [{ codes }] = await sql`select (select count(*) from auth.mfa_recovery_code_sets) + (select count(*) from auth.mfa_recovery_codes) as codes`;
    expect(Number(codes)).toBe(0);
  });

  it("P2. the upgrade note's check gives what the note says on the local stack: not_found, the rights it needs, no API role may run it, and the tables its deletes reach", async () => {
    const readme = readFileSync(path.join(process.cwd(), "README.md"), "utf8");
    const note = readme.slice(readme.indexOf("\n### USE-222: "), readme.indexOf("\n### ", readme.indexOf("\n### USE-222: ") + 1));
    const check = /```sql\n([\s\S]*?)\n\s*```/.exec(note)?.[1];
    expect(check).toBeDefined();
    const [row] = await sql.unsafe(check!);
    expect({ ...row }).toEqual({ answer: "not_found", can_remove: true, api_can_run: false, tables_it_reaches: TABLES_IT_REACHES });
  });
});
