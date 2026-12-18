import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createWorkerLogger } from "@/lib/worker/log";
import { runOrphanLane } from "@/lib/worker/orphans";
import { createQueue } from "@/lib/worker/queue";

import { admin, anon, createAccount, createUserWithData, deleteAccount, parkQueuedJobs, signInWithCode, type TestUser } from "./helpers";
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
// A second connection, for the side of a race that is not `sql`'s, and a third for a three-way one.
const other = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const third = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const SEALED = Buffer.from(SEALED_SHAPE.slice(2), "hex");
const RETRYABLE = new Set(["40P01", "40001"]);

type Claims = Record<string, unknown> & { sub: string; session_id: string; amr: unknown };

// Accounts given a made-up backup record. Their rows outlive the accounts by
// design, so they are forgotten here, as the next backup run would.
const recorded = new Set<string>();

afterAll(async () => {
  if (recorded.size > 0) await sql`delete from private.backup_objects where user_id = any (${[...recorded]}::uuid[])`;
  await Promise.all([sql.end(), other.end(), third.end()]);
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

/** The sign-in service's log entries that name the account, by its id or its address. */
async function auditEntriesOf(id: string, email: string): Promise<number> {
  const [row] = await sql`
    select count(*)::int as n from auth.audit_log_entries a
     where a.payload ->> 'actor_id' = ${id} or a.payload -> 'traits' ->> 'user_id' = ${id}
        or lower(a.payload ->> 'actor_username') = lower(${email}) or lower(a.payload -> 'traits' ->> 'user_email') = lower(${email})`;
  return row.n;
}

type Full = TestUser & { email: string; tokenHash: string };

/** An account with one of everything: items of all three kinds, a file, jobs, usage, a token, an import, a tombstone, a key, credit events, request counts, a clean-up row, settings and a Google sign-in in progress. */
async function fullAccount(name: string): Promise<Full> {
  const user = await createUserWithData(name);
  const [{ email }] = await sql`select email from auth.users where id = ${user.id}`;
  await sql`insert into public.items (user_id, kind, user_note_sealed, skip_ai) values (${user.id}, 'note', ${SEALED}, false)`;
  await sql`insert into public.usage (user_id, day, captures) values (${user.id}, (now() at time zone 'utc')::date - 1, 3) on conflict do nothing`;
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${user.id}, false) on conflict (user_id) do nothing`;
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
