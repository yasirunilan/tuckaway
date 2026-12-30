import { randomBytes, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { accountStates, ACCOUNT_TABLES, type CopyBlock, DumpError, EXCLUDED_TABLES, ITEM_TABLES, openBackupDatabase, type BackupDatabase } from "@/lib/worker/backup/dump";
import { payloadText } from "@/lib/worker/backup/objects";
import { EXPECTED_TRIGGERS, triggerAlarms, triggersField } from "@/lib/worker/backup/triggers";

import { ACCOUNT_OBJECT_TABLES, brokenRule, ITEM_OBJECT_TABLES, loadRows, parsePayload } from "../../scripts/backup-restore.mjs";
import { admin, anon, createUserWithData, deleteAccount, parkQueuedJobs, sealedFor, type TestUser } from "./helpers";

// USE-47: the daily backup's side of the database (decisions 151 to 157,
// threats 140 to 144 and 247 to 249). The read-only role tuckaway_backup
// reads one account at a time through the schema `backup`; the service role
// keeps the backup's record, private.backup_objects, through three
// functions, one account a call; and the restore tool loads an account's
// rows back as they were.
//
// Runs alone (tests/db/stack-alone.json): it adds to the cycle's one count,
// lists every account on the stack, gives the backup role a login while it
// runs, and drops, changes and turns off real triggers on the sign-in
// service's identities and storage's multipart uploads (USE-246).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const ROLE = "tuckaway_backup";
const address = new URL(local.dbUrl);
const host = address.hostname;
const port = Number(address.port || 5432);
const database = decodeURIComponent(address.pathname.slice(1)) || "postgres";
// Made up for this run, and taken away with the login at the end.
const password = randomBytes(24).toString("hex");

const BACKUP_FUNCTIONS = ["account_fingerprint", "accounts", "auth_factors", "auth_identities", "auth_user", "files", "item_fingerprints"];
const BOOKKEEPING = ["backup_objects_of(uuid,text,integer)", "backup_record(uuid,jsonb,text[],boolean)", "count_backup_read(uuid,bigint)"];

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
/** A name in the backup's form: o/ and 52 base32 characters. */
const objectName = () => `o/${[...randomBytes(52)].map((byte) => ALPHABET[byte % 32]).join("")}`;
const hex32 = () => randomBytes(32).toString("hex");
type Entry = { kind: string; item_id: string | null; name: string; fingerprint: string; content_sha256: string; version_id: string; size: string };
const entry = (kind: string, itemId: string | null): Entry => ({
  kind,
  item_id: itemId,
  name: objectName(),
  fingerprint: hex32(),
  content_sha256: hex32(),
  version_id: `4_z${randomUUID()}`,
  size: "100",
});

/** What the service role's call answered, by its code only: a message can carry a value. */
async function record(userId: string | null, put: unknown, forget: string[] = [], checked = false) {
  const { error } = await admin.rpc("backup_record", { p_user_id: userId, p_put: put, p_forget: forget, p_checked: checked });
  return error?.code ?? null;
}

type Row = { kind: string; item_id: string | null; name: string; fingerprint: string; content_sha256: string; version_id: string; size: number; checked_at: string | null };
async function rowsOf(userId: string, after: string | null = null, limit = 1000): Promise<Row[]> {
  const { data, error } = await admin.rpc("backup_objects_of", { p_user_id: userId, p_after: after, p_limit: limit });
  if (error) throw new Error(`backup_objects_of: ${error.code}`);
  return data as Row[];
}

/** Each row of a COPY block, by column, the fields still in COPY's text form. */
function rowsIn(block: CopyBlock): Record<string, string>[] {
  return block.data
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => Object.fromEntries(line.split("\t").map((field, at) => [block.columns[at], field])));
}

let a: TestUser | undefined;
let b: TestUser | undefined;
const departed: string[] = [];

// A's link keeps the title its sharing app sent (USE-209), so the reads, the
// fingerprints and the restore below cover that column too.
let sharedTitle: string | undefined;

beforeAll(async () => {
  [a, b] = [await createUserWithData("backup-a"), await createUserWithData("backup-b")];
  // Nothing else changes their rows while they are compared.
  await parkQueuedJobs(a, b);
  sharedTitle = await sealedFor(a.id, "items.shared_title", a.itemId, "A made-up shared title");
  const [kept] = await sql`update public.items set shared_title_sealed = ${Buffer.from(sharedTitle.slice(2), "hex")} where id = ${a.itemId} and user_id = ${a.id} returning id`;
  if (!kept) throw new Error("no link to keep a shared title on");
});

afterAll(async () => {
  for (const user of [a, b]) if (user) await deleteAccount(user.id);
  // Forgotten as the next run would, so no made-up account stays departed.
  const ids = [...departed, ...[a, b].filter((user) => user !== undefined).map((user) => user.id)];
  await sql`delete from private.backup_objects where user_id = any (${ids}::uuid[])`;
  await sql.end();
});

// ---------------------------------------------------------------------------

describe("the backup role", () => {
  it("has no login of its own, no power over roles or databases, no way to become it, and reads through fixed settings", async () => {
    const [role] = await sql`
      select rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit,
             array(select setting from unnest(rolconfig) setting order by 1) as config
        from pg_roles where rolname = ${ROLE}`;
    expect({ ...role }).toEqual({
      rolsuper: false,
      rolinherit: false,
      rolcreaterole: false,
      rolcreatedb: false,
      // The deployer gives it a password by hand (README, "Backups").
      rolcanlogin: false,
      rolreplication: false,
      // Every public table has row-level security; without this a copy would read no rows (threat 141).
      rolbypassrls: true,
      rolconnlimit: 2,
      config: ["default_transaction_read_only=on", "idle_in_transaction_session_timeout=30s", "statement_timeout=120s"],
    });
    // It is in no role, and no role can act as it.
    const [{ member_of }] = await sql`select count(*)::int as member_of from pg_auth_members where member = ${ROLE}::regrole`;
    expect(member_of).toBe(0);
    const [{ can_become }] = await sql`select count(*)::int as can_become from pg_auth_members where roleid = ${ROLE}::regrole and (inherit_option or set_option)`;
    expect(can_become).toBe(0);
  });

  it("can read every public table and the list of migrations, and write none of them", async () => {
    const grants = await sql`
      select table_schema || '.' || table_name as name, privilege_type from information_schema.role_table_grants
       where grantee = ${ROLE} order by 1, 2`;
    const tables = await sql`
      select 'public.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') order by 1`;
    // A positive case: the public tables are there to be read.
    expect(tables.length).toBeGreaterThan(10);
    expect(grants.map((row) => ({ ...row }))).toEqual(
      [...tables.map((table) => table.name as string), "supabase_migrations.schema_migrations"].sort().map((name) => ({ name, privilege_type: "SELECT" })),
    );
    const columns = await sql`select count(*)::int as n from information_schema.role_column_grants where grantee = ${ROLE} and privilege_type <> 'SELECT'`;
    expect(columns[0].n).toBe(0);
  });

  it("reaches no schema but public, backup and the migrations' own, and can create in none", async () => {
    const schemas = await sql`
      select nspname as schema, has_schema_privilege(${ROLE}, oid, 'usage') as usage, has_schema_privilege(${ROLE}, oid, 'create') as create
        from pg_namespace
       where nspname in ('auth', 'backup', 'extensions', 'graphql', 'private', 'public', 'realtime', 'storage', 'supabase_functions', 'supabase_migrations', 'vault')
       order by 1`;
    expect(Object.fromEntries(schemas.map((row) => [row.schema, { usage: row.usage, create: row.create }]))).toEqual({
      auth: { usage: false, create: false },
      backup: { usage: true, create: false },
      extensions: { usage: false, create: false },
      graphql: { usage: false, create: false },
      private: { usage: false, create: false },
      public: { usage: true, create: false },
      realtime: { usage: false, create: false },
      storage: { usage: false, create: false },
      supabase_functions: { usage: false, create: false },
      supabase_migrations: { usage: true, create: false },
      vault: { usage: false, create: false },
    });
  });

  it("runs the schema backup's seven functions and no function of public", async () => {
    const functions = await sql`
      select n.nspname as schema, p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'backup') and has_function_privilege(${ROLE}, p.oid, 'execute') order by 1, 2`;
    expect(functions.map((row) => `${row.schema}.${row.name}`)).toEqual(BACKUP_FUNCTIONS.map((name) => `backup.${name}`));
  });

  it("may run no function with its owner's rights in public or private, and in backup only the backup's own", async () => {
    // There are such functions, for the app's roles and the worker: none is this role's.
    const [{ n }] = await sql`
      select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.prosecdef and n.nspname in ('public', 'private')`;
    expect(n).toBeGreaterThan(10);
    const runs = await sql`
      select n.nspname as schema, p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.prosecdef and n.nspname in ('public', 'private', 'backup') and has_function_privilege(${ROLE}, p.oid, 'execute') order by 1, 2`;
    expect(runs.filter((row) => row.schema !== "backup")).toEqual([]);
    // A positive case: it does run the backup's.
    expect(runs.map((row) => row.name)).toEqual(expect.arrayContaining(["accounts", "auth_user"]));
    for (const row of runs) expect(BACKUP_FUNCTIONS).toContain(row.name);
  });

  it("is the only role that can use the schema backup or run its functions, each with a pinned search path", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer,
             exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""') as pinned,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'backup' order by p.proname`;
    const shut = { pinned: true, anon: false, authenticated: false, service_role: false, everyone: false };
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "account_fingerprint", arguments: "p_user_id uuid", definer: true, ...shut },
      { name: "accounts", arguments: "", definer: true, ...shut },
      { name: "auth_factors", arguments: "p_user_id uuid", definer: true, ...shut },
      { name: "auth_identities", arguments: "p_user_id uuid", definer: true, ...shut },
      { name: "auth_user", arguments: "p_user_id uuid", definer: true, ...shut },
      { name: "files", arguments: "p_user_id uuid", definer: true, ...shut },
      // The caller's rights: it reads only public tables, which the role reads itself.
      { name: "item_fingerprints", arguments: "p_user_id uuid", definer: false, ...shut },
    ]);
    const schema = await sql`
      select r.role, has_schema_privilege(r.role, 'backup', 'usage') as usage, has_schema_privilege(r.role, 'backup', 'create') as create
        from (values ('anon'), ('authenticated'), ('service_role'), ('authenticator')) as r(role) order by 1`;
    expect(schema.map((row) => ({ ...row }))).toEqual(["anon", "authenticated", "authenticator", "service_role"].map((role) => ({ role, usage: false, create: false })));
    const [{ open }] = await sql`
      select count(*)::int as open from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) acl
       where n.nspname = 'backup' and acl.grantee = 0`;
    expect(open).toBe(0);
  });

  it("gives the backup's three bookkeeping functions to the service role only, with their owner's rights", async () => {
    const functions = await sql`
      select p.oid::regprocedure::text as name, p.prosecdef as definer,
             exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""') as pinned,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             has_function_privilege(${ROLE}, p.oid, 'execute') as backup,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('backup_objects_of', 'backup_record', 'count_backup_read') order by 1`;
    expect(functions.map((row) => ({ ...row }))).toEqual(
      BOOKKEEPING.map((name) => ({ name, definer: true, pinned: true, anon: false, authenticated: false, service_role: true, backup: false, everyone: false })),
    );
  });

  it("keeps its record where no API role reaches it, with row-level security on and no policy", async () => {
    const [table] = await sql`
      select c.relrowsecurity as rls, (select count(*)::int from pg_policies p where p.schemaname = 'private' and p.tablename = 'backup_objects') as policies,
             (select count(*)::int from information_schema.role_table_grants g
               where g.table_schema = 'private' and g.table_name = 'backup_objects' and g.grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC', ${ROLE})) as grants
        from pg_class c where c.oid = 'private.backup_objects'::regclass`;
    expect({ ...table }).toEqual({ rls: true, policies: 0, grants: 0 });
    const [{ user_id }] = await sql`select is_nullable as user_id from information_schema.columns where table_schema = 'private' and table_name = 'backup_objects' and column_name = 'user_id'`;
    expect(user_id).toBe("NO");
    // No foreign key to the account, on purpose (decision 156, threat 248): its rows outlive a deleted account until the next run.
    const [{ keys }] = await sql`select count(*)::int as keys from pg_constraint where conrelid = 'private.backup_objects'::regclass and contype = 'f'`;
    expect(keys).toBe(0);
  });

  it("keeps every public table on one of the backup's lists, so a new one stops the run until it is listed", async () => {
    const tables = await sql`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition order by 1`;
    expect(tables.map((row) => row.name as string)).toEqual([...ACCOUNT_TABLES, ...Object.keys(ITEM_TABLES), ...EXCLUDED_TABLES].sort());
    // And the restore tool's lists are the same tables, each with its account column.
    expect(Object.keys(ACCOUNT_OBJECT_TABLES)).toEqual(["auth.users", "auth.identities", "auth.mfa_factors", ...ACCOUNT_TABLES.map((table) => `public.${table}`)]);
    expect(Object.keys(ITEM_OBJECT_TABLES)).toEqual(Object.keys(ITEM_TABLES).map((table) => `public.${table}`));
  });
});

// ---------------------------------------------------------------------------

// USE-216: whatever this database refuses a login for, the run's first read
// ends `auth`, a fixed code. The pooler's refusals are
// src/lib/worker/backup/dump.test.ts, as the local pooler sent them: this
// stack runs without one.
describe("a login the database refuses", () => {
  // Made up for this run. The role is left as the migration makes it.
  const right = randomBytes(24).toString("hex");
  const wrong = randomBytes(24).toString("hex");

  /** The run's first read, the list of accounts, as `username` with `secret` against `name`: its fixed code, or null when it read. */
  async function listAs(username: string, secret: string, name = database): Promise<string | null> {
    const reader = openBackupDatabase({ status: "ok", host, port, database: name, username, password: secret, ca: null });
    try {
      await reader.accounts(30_000);
      return null;
    } catch (error) {
      expect(error).toBeInstanceOf(DumpError);
      // The code alone: nothing of the server's words, the user or the password.
      expect({ ...(error as DumpError) }).toEqual({ code: (error as DumpError).code, name: "DumpError" });
      return (error as DumpError).code;
    } finally {
      await reader.close();
    }
  }

  afterAll(async () => {
    await sql.unsafe(`alter role ${ROLE} nologin password null`);
  });

  it("is auth for the role as the migration makes it, with no login and no password", async () => {
    const [role] = await sql`select rolcanlogin, rolpassword is null as no_password from pg_authid where rolname = ${ROLE}`;
    expect({ ...role }).toEqual({ rolcanlogin: false, no_password: true });
    expect(await listAs(ROLE, wrong)).toBe("auth");
  });

  it("is auth for the role with a login but no password yet", async () => {
    await sql.unsafe(`alter role ${ROLE} login password null`);
    expect(await listAs(ROLE, wrong)).toBe("auth");
  });

  it("is auth for a wrong password, and reads with the right one", async () => {
    await sql.unsafe(`alter role ${ROLE} login password '${right}'`);
    expect(await listAs(ROLE, wrong)).toBe("auth");
    // The same address and role with its password: the refusal was the password's.
    expect(await listAs(ROLE, right)).toBeNull();
  });

  it("is auth for a user name it doesn't know, with the role's own password", async () => {
    expect(await listAs(`postgres.${ROLE}`, right)).toBe("auth");
    expect(await listAs(`${ROLE}.madeupref`, right)).toBe("auth");
  });

  it("is auth for the right password when the role may not log in", async () => {
    await sql.unsafe(`alter role ${ROLE} nologin password '${right}'`);
    expect(await listAs(ROLE, right)).toBe("auth");
  });

  it("stays db for a database that doesn't exist, with the role's own login", async () => {
    await sql.unsafe(`alter role ${ROLE} login password '${right}'`);
    expect(await listAs(ROLE, right, "made_up_database")).toBe("db");
  });
});

// ---------------------------------------------------------------------------

describe("as the backup role", () => {
  let reader: BackupDatabase | undefined;
  // A second connection as the role, for what the job never does. The role takes two.
  let direct: postgres.Sql | undefined;
  const verified = randomUUID();
  const unverified = randomUUID();

  beforeAll(async () => {
    // A verified authenticator, which a restore keeps, and one still being set up, which it does not (decision 157, the owner's answer to question 161).
    await sql`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
              values (${verified}, ${a!.id}, 'made-up app', 'totp', 'verified', now(), now(), 'made-up'),
                     (${unverified}, ${a!.id}, 'made-up app 2', 'totp', 'unverified', now(), now(), 'made-up')`;
    // Codes and links that would work, which a restore must not bring back (decision 157).
    await sql`update auth.users set confirmation_token = ${`made-up-${randomUUID()}`}, recovery_token = ${`made-up-${randomUUID()}`},
                     email_change_token_new = ${`made-up-${randomUUID()}`}, reauthentication_token = ${`made-up-${randomUUID()}`}
               where id = ${a!.id}`;
    await sql.unsafe(`alter role ${ROLE} login password '${password}'`);
    reader = openBackupDatabase({ status: "ok", host, port, database, username: ROLE, password, ca: null });
    direct = postgres({ host, port, database, username: ROLE, password, max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await reader?.close();
    await direct?.end({ timeout: 5 });
    await sql.unsafe(`alter role ${ROLE} nologin password null`);
  });

  it("lists every account, with when a run last finished it", async () => {
    const accounts = await reader!.accounts();
    expect(accounts).toContainEqual({ userId: a!.id, departed: false, checkedAt: null, deletedAt: null });
    expect(accounts).toContainEqual({ userId: b!.id, departed: false, checkedAt: null, deletedAt: null });
    const [{ users }] = await sql`select count(*)::int as users from auth.users`;
    expect(accounts.filter((account) => !account.departed)).toHaveLength(users);
  });

  it("lists, with each live account, when one of its own items was last deleted (USE-178, cross-account)", async () => {
    const deletionOf = async (user: TestUser) => (await reader!.accounts()).find((account) => account.userId === user.id)!.deletedAt;
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    try {
      await sql`insert into public.item_deletions (item_id, user_id, deleted_at)
                values (${ids[0]}, ${a!.id}, '2026-12-18 01:00:00+00'), (${ids[1]}, ${a!.id}, '2026-12-18 05:00:00+00')`;
      expect(await deletionOf(a!)).toBe(Date.parse("2026-12-18T05:00:00Z"));
      expect(await deletionOf(b!)).toBeNull();

      // A later deletion of B's changes B's only.
      await sql`insert into public.item_deletions (item_id, user_id, deleted_at) values (${ids[2]}, ${b!.id}, '2026-12-18 09:00:00+00')`;
      expect(await deletionOf(a!)).toBe(Date.parse("2026-12-18T05:00:00Z"));
      expect(await deletionOf(b!)).toBe(Date.parse("2026-12-18T09:00:00Z"));
    } finally {
      await sql`delete from public.item_deletions where item_id = any (${ids}::uuid[])`;
    }
    expect(await deletionOf(a!)).toBeNull();
  });

  it("reads the account list from before USE-178's migration too, as no deletion, even on a connection that read the other shape", async () => {
    const rollback = new Error("rollback");
    let compared = false;
    await expect(
      sql.begin(async (tx) => {
        // Prepared, as a tagged query is by default: the connection now holds
        // a plan with the four columns, as a run's has after its first read.
        const after = accountStates(await tx`select * from backup.accounts()`);
        // The function as 20261220100000_backups.sql made it.
        await tx`drop function backup.accounts()`;
        await tx`
          create function backup.accounts()
          returns table (user_id uuid, departed boolean, checked_at timestamptz)
          language sql stable security definer set search_path = ''
          as $$
            select a.user_id, a.departed, a.checked_at
              from (
                select u.id as user_id, false as departed, b.checked_at
                  from auth.users u
                  left join private.backup_objects b on b.user_id = u.id and b.kind = 'account'
                union all
                select o.user_id, true, null::timestamptz
                  from private.backup_objects o
                 where not exists (select 1 from auth.users u where u.id = o.user_id)
                 group by o.user_id
              ) a
             order by a.departed desc, a.checked_at nulls first, a.user_id
          $$`;
        // Prepared again, the read is refused: the columns changed under the plan.
        await expect(tx.savepoint((inner) => inner`select * from backup.accounts()`)).rejects.toMatchObject({ code: "0A000" });
        // dump.ts's read, unprepared (its source check pins the form), gets the other shape.
        const rows = await tx<Record<string, unknown>[]>`select * from backup.accounts()`.simple();
        expect(Object.keys(rows[0]).sort()).toEqual(["checked_at", "departed", "user_id"]);
        expect(accountStates(rows)).toEqual(after.map((account) => ({ ...account, deletedAt: null })));
        expect(after.length).toBeGreaterThan(1);
        compared = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(compared).toBe(true);
    // Rolled back: the function has its four columns again.
    const [{ result }] = await sql`select pg_get_function_result('backup.accounts()'::regprocedure) as result`;
    expect(result).toBe("TABLE(user_id uuid, departed boolean, checked_at timestamp with time zone, deleted_at timestamp with time zone)");
  });

  it("reads one account's rows only, with no code or link that worked and only its verified authenticator", async () => {
    const read = await reader!.readAccount(a!.id, (found) => ({ account: true, items: [...found.items.keys()] }));
    expect(read.accountFingerprint).toHaveLength(32);
    expect([...read.items.keys()].sort()).toEqual([a!.itemId, a!.imageItemId].sort());
    const [stored] = await sql`select (metadata ->> 'size')::int as size from storage.objects where bucket_id = 'items' and name = ${a!.filePath}`;
    expect(read.files).toEqual([{ itemId: a!.imageItemId, path: a!.filePath, size: stored.size, fingerprint: expect.any(Buffer) }]);
    expect(read.bytes).toBeGreaterThan(0);

    const blocks = read.account!;
    expect(blocks.map((block) => block.table)).toEqual(Object.keys(ACCOUNT_OBJECT_TABLES));
    const [user] = rowsIn(blocks.find((block) => block.table === "auth.users")!);
    expect(user.id).toBe(a!.id);
    for (const column of ["confirmation_token", "recovery_token", "email_change_token_new", "email_change_token_current", "phone_change_token", "reauthentication_token"]) {
      expect(user[column], column).toBe("");
    }
    // A generated column is left out: the target makes it again.
    expect(Object.keys(user)).not.toContain("confirmed_at");
    expect(rowsIn(blocks.find((block) => block.table === "auth.identities")!).map((row) => row.user_id)).toEqual([a!.id]);
    expect(rowsIn(blocks.find((block) => block.table === "auth.mfa_factors")!).map((row) => row.id)).toEqual([verified]);
    expect(rowsIn(blocks.find((block) => block.table === "public.capture_tokens")!).map((row) => row.id)).toEqual([a!.tokenId]);

    expect([...read.itemBlocks.keys()].sort()).toEqual([a!.itemId, a!.imageItemId].sort());
    // The title a link's sharing app sent is read as it is stored: sealed (USE-209).
    const [link] = rowsIn(read.itemBlocks.get(a!.itemId)!.find((block) => block.table === "public.items")!);
    expect(link.shared_title_sealed).toBe(sharedTitle!.replace("\\x", "\\\\x"));
    for (const [itemId, itemBlocks] of read.itemBlocks) {
      expect(itemBlocks.map((block) => block.table)).toEqual(Object.keys(ITEM_OBJECT_TABLES));
      expect(rowsIn(itemBlocks.find((block) => block.table === "public.items")!).map((row) => row.id)).toEqual([itemId]);
      for (const block of itemBlocks) for (const row of rowsIn(block)) expect(row.user_id, block.table).toBe(a!.id);
    }
    // Nothing of the other account, anywhere.
    const everything = [...blocks, ...[...read.itemBlocks.values()].flat()].map((block) => block.data).join("\n");
    expect(everything).toContain(a!.id);
    expect(everything).not.toContain(b!.id);
    expect(everything).not.toContain(b!.itemId);
  });

  it("tells a changed item, file or account from an unchanged one by its fingerprint, and reads nothing else until asked", async () => {
    const first = await reader!.readAccount(a!.id, () => ({ account: false, items: [] }));
    expect(first.account).toBeNull();
    expect(first.itemBlocks.size).toBe(0);
    const other = await reader!.readAccount(b!.id, () => ({ account: false, items: [] }));

    await sql`update public.item_embeddings set created_at = created_at - interval '1 second' where item_id = ${a!.itemId}`;
    await sql`update storage.objects set updated_at = updated_at + interval '1 second' where bucket_id = 'items' and name = ${a!.filePath}`;
    const second = await reader!.readAccount(a!.id, () => ({ account: false, items: [] }));
    expect(second.items.get(a!.itemId)).not.toEqual(first.items.get(a!.itemId));
    expect(second.items.get(a!.imageItemId)).toEqual(first.items.get(a!.imageItemId));
    expect(second.files[0].fingerprint).not.toEqual(first.files[0].fingerprint);
    expect(second.accountFingerprint).toEqual(first.accountFingerprint);

    await sql`insert into public.item_deletions (user_id, item_id) values (${a!.id}, ${randomUUID()})`;
    const third = await reader!.readAccount(a!.id, () => ({ account: false, items: [] }));
    expect(third.accountFingerprint).not.toEqual(second.accountFingerprint);
    expect(third.items).toEqual(second.items);
    // A link's shared title is part of its item's fingerprint (USE-209).
    const sealed = await sealedFor(a!.id, "items.shared_title", a!.itemId, "Another made-up shared title");
    await sql`update public.items set shared_title_sealed = ${Buffer.from(sealed.slice(2), "hex")} where id = ${a!.itemId}`;
    const fourth = await reader!.readAccount(a!.id, () => ({ account: false, items: [] }));
    await sql`update public.items set shared_title_sealed = ${Buffer.from(sharedTitle!.slice(2), "hex")} where id = ${a!.itemId}`;
    expect(fourth.items.get(a!.itemId)).not.toEqual(third.items.get(a!.itemId));
    expect(fourth.items.get(a!.imageItemId)).toEqual(third.items.get(a!.imageItemId));
    // The other account's fingerprints did not move.
    const otherAgain = await reader!.readAccount(b!.id, () => ({ account: false, items: [] }));
    expect(otherAgain.accountFingerprint).toEqual(other.accountFingerprint);
    expect(otherAgain.items).toEqual(other.items);
    expect(otherAgain.files).toEqual(other.files);
  });

  it("reads nothing of an account that is gone", async () => {
    const read = await reader!.readAccount(randomUUID(), () => ({ account: true, items: [] }));
    expect(read).toMatchObject({ accountFingerprint: null, account: null, files: [] });
    expect(read.items.size).toBe(0);
  });

  it("names the newest migration applied", async () => {
    const [{ version }] = await sql`select max(version) as version from supabase_migrations.schema_migrations`;
    expect(await reader!.newestMigration()).toBe(version);
    expect(version >= "20261220100000").toBe(true);
  });

  it("cannot write, reach auth, storage, private or vault, run the record's functions, or become another role", async () => {
    // A positive case: the role reads every account's rows past row-level security.
    const [{ n }] = await direct!`select count(*)::int as n from public.items where user_id = ${a!.id}`;
    expect(n).toBe(2);

    const write = (on: postgres.Sql | postgres.TransactionSql) => on`insert into public.item_deletions (user_id, item_id) values (${a!.id}, ${randomUUID()})`;
    // Read-only by default, and with no right to write in a transaction that asks to.
    await expect(write(direct!)).rejects.toMatchObject({ code: "25006" });
    await expect(direct!.begin("read write", (tx) => write(tx))).rejects.toMatchObject({ code: "42501" });
    for (const table of ["auth.users", "auth.sessions", "auth.refresh_tokens", "storage.objects", "private.backup_objects", "private.capacity", "vault.secrets"]) {
      await expect(direct!.unsafe(`select 1 from ${table} limit 1`), table).rejects.toMatchObject({ code: "42501" });
    }
    await expect(direct!`select public.backup_objects_of(${a!.id}::uuid, null, 10)`).rejects.toMatchObject({ code: "42501" });
    await expect(direct!`select public.count_backup_read(${a!.id}::uuid, 1)`).rejects.toMatchObject({ code: "42501" });
    for (const role of ["postgres", "service_role", "authenticated", "anon", "authenticator", "supabase_admin"]) {
      await expect(direct!.unsafe(`set role ${role}`), role).rejects.toMatchObject({ code: "42501" });
    }
    await expect(direct!.unsafe("set session authorization postgres")).rejects.toMatchObject({ code: "42501" });
    expect((await sql`select count(*)::int as n from public.item_deletions where user_id = ${a!.id}`)[0].n).toBe(1);
  });

  it("still cannot write to any public table with read-only turned off in its own session (threat 141)", async () => {
    const tables = await sql`
      select c.relname as name, (select a.attname from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped order by a.attnum limit 1) as column
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`;
    expect(tables.length).toBeGreaterThan(10);
    // Read-only is only the role's default: its session can turn it off.
    await direct!.unsafe("set default_transaction_read_only = off");
    try {
      const [{ setting }] = await direct!`select current_setting('transaction_read_only') as setting`;
      expect(setting).toBe("off");
      // A positive case: it still reads.
      const [{ n }] = await direct!`select count(*)::int as n from public.items where user_id = ${a!.id}`;
      expect(n).toBe(2);
      for (const { name, column } of tables) {
        const table = `public."${name}"`;
        for (const statement of [`insert into ${table} default values`, `update ${table} set "${column}" = "${column}" where false`, `delete from ${table} where false`]) {
          await expect(direct!.unsafe(statement), statement).rejects.toMatchObject({ code: "42501" });
        }
      }
    } finally {
      await direct!.unsafe("reset default_transaction_read_only");
    }
  });

  it("fails, rather than reads nothing, when row-level security would hide rows (threat 141)", async () => {
    // The job turns row-level security off in each transaction. With BYPASSRLS that reads every row ...
    const [{ n }] = await direct!.begin("read only", async (tx) => {
      await tx`set local row_security = off`;
      return tx`select count(*)::int as n from public.items where user_id = ${a!.id}`;
    });
    expect(n).toBe(2);
    // ... and a role without it is stopped with an error, not given an empty table.
    await expect(
      sql.begin(async (tx) => {
        await tx`set local role authenticated`;
        await tx`set local row_security = off`;
        return tx`select count(*) from public.items`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("lists an account that is gone as departed while its rows are kept, and no longer once they are forgotten (threat 248)", async () => {
    const gone = await createUserWithData("backup-gone");
    departed.push(gone.id);
    const kept = [entry("account", null), entry("item", gone.itemId)];
    expect(await record(gone.id, kept, [], true)).toBeNull();
    await deleteAccount(gone.id);

    expect(await reader!.accounts()).toContainEqual({ userId: gone.id, departed: true, checkedAt: null, deletedAt: null });
    // The record outlives the account, as it was.
    expect((await rowsOf(gone.id)).map((row) => row.name).sort()).toEqual(kept.map((row) => row.name).sort());
    // Nothing of it is read: the account is gone.
    expect((await reader!.readAccount(gone.id, () => ({ account: true, items: [] }))).accountFingerprint).toBeNull();

    expect(await record(gone.id, [], kept.map((row) => row.name))).toBeNull();
    expect(await rowsOf(gone.id)).toEqual([]);
    expect((await reader!.accounts()).map((account) => account.userId)).not.toContain(gone.id);
  });

  const TABLES = [...Object.keys(ACCOUNT_OBJECT_TABLES), ...Object.keys(ITEM_OBJECT_TABLES)];

  /** One account's rows read as a run would, written into objects' text and parsed by the restore tool. */
  async function prepare(user: TestUser) {
    const read = await reader!.readAccount(user.id, (found) => ({ account: true, items: [...found.items.keys()] }));
    return {
      accounts: [
        {
          user: user.id,
          blocks: parsePayload(payloadText(read.account!), ACCOUNT_OBJECT_TABLES),
          items: [...read.itemBlocks].map(([id, blocks]) => ({ id, blocks: parsePayload(payloadText(blocks), ITEM_OBJECT_TABLES) })),
        },
      ],
      bad: [],
    };
  }

  /** Every row of the account, table by table. `kept` reads the sign-in rows as the backup keeps them: codes and links blank, the verified authenticator only. */
  async function rowsNow(tx: postgres.TransactionSql, userId: string, kept: boolean) {
    const out: Record<string, unknown[]> = {};
    for (const table of TABLES) {
      const source = kept && table === "auth.users" ? "backup.auth_user($1)" : kept && table === "auth.mfa_factors" ? "backup.auth_factors($1)" : table;
      const column = table === "auth.users" ? "id" : "user_id";
      const [row] = await tx.unsafe(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb) as rows from ${source} t where t.${column} = $1`, [userId]);
      out[table] = row.rows;
    }
    return out;
  }

  /** The account deleted, and whatever its deletion left, the item tables first. */
  async function remove(tx: postgres.TransactionSql, userId: string) {
    await tx`delete from auth.users where id = ${userId}`;
    for (const table of TABLES.filter((name) => name.startsWith("public.")).reverse()) await tx.unsafe(`delete from ${table} where user_id = $1`, [userId]);
    expect(Object.values(await rowsNow(tx, userId, false)).every((rows) => rows.length === 0)).toBe(true);
  }

  /** The target's columns, as the restore tool reads them. */
  async function columnsOf(tx: postgres.TransactionSql) {
    const columns = new Map<string, string[]>();
    for (const row of await tx`
      select n.nspname || '.' || c.relname as "table", a.attname as "column"
        from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('auth', 'public') and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''`) {
      columns.set(row.table, [...(columns.get(row.table) ?? []), row.column]);
    }
    return columns;
  }

  // The tool's two transactions, each a savepoint of the test's own.
  const within = (tx: postgres.TransactionSql) => ({ begin: (run: (inner: postgres.TransactionSql) => Promise<unknown>) => tx.savepoint(run) });

  it("gives the restore tool rows it loads back as they were, its devices' tokens revoked", async () => {
    const prepared = await prepare(a!);
    // Rows as Supabase writes them pass the tool's checks (decision 163): an email identity, a verified authenticator.
    expect(brokenRule(prepared.accounts[0])).toBeNull();

    // In one transaction, rolled back: the account deleted, loaded back, compared.
    const rollback = new Error("rollback");
    let compared = false;
    await expect(
      sql.begin(async (tx) => {
        const before = await rowsNow(tx, a!.id, true);
        expect(before["public.items"].length).toBe(2);
        expect(before["auth.identities"].length).toBe(1);
        expect(before["auth.mfa_factors"].length).toBe(1);
        expect((before["auth.users"] as { confirmation_token: string }[])[0].confirmation_token).toBe("");

        await remove(tx, a!.id);
        const counts = await loadRows(within(tx), prepared, await columnsOf(tx));
        expect(counts.tokens).toBeGreaterThan(0);

        const after = await rowsNow(tx, a!.id, false);
        const unrevoked = (rows: unknown[]) => (rows as { revoked_at: string | null }[]).map((row) => ({ ...row, revoked_at: null }));
        expect((after["public.capture_tokens"] as { revoked_at: string | null }[]).every((row) => row.revoked_at !== null)).toBe(true);
        expect({ ...after, "public.capture_tokens": unrevoked(after["public.capture_tokens"]) }).toEqual({ ...before, "public.capture_tokens": unrevoked(before["public.capture_tokens"]) });
        compared = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(compared).toBe(true);
    // Rolled back: the account is as it was.
    expect((await sql`select count(*)::int as n from public.capture_tokens where user_id = ${a!.id} and revoked_at is null`)[0].n).toBeGreaterThan(0);
    expect((await sql`select count(*)::int as n from auth.mfa_factors where user_id = ${a!.id}`)[0].n).toBe(2);
  });

  it("loads back an account with more import records, revoked tokens and saves than it could add itself at once, whole (USE-395, USE-398)", async () => {
    const user = await createUserWithData("backup-many");
    try {
      await parkQueuedJobs(user);
      await sql`insert into public.imports (user_id, skip_ai, created_at) select ${user.id}::uuid, true, now() - make_interval(days => i % 20) from generate_series(1, 300) i`;
      await sql`insert into public.capture_tokens (user_id, token_hash, label, revoked_at)
                select ${user.id}::uuid, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 'old', now() - make_interval(hours => i) from generate_series(1, 60) i`;
      // 7 MB in 500 saves, each naming its token: more than a token's saves may add at once. Planted as the tool loads them, with no trigger.
      const saves = (on: postgres.Sql | postgres.TransactionSql, n: number) =>
        on`insert into public.items (user_id, kind, user_note_sealed, own_words, words_version, skip_ai, status, capture_token_id)
           select ${user.id}::uuid, 'note', decode('01' || repeat(md5(i::text), 900), 'hex'), '{}', 1, true, 'ready', ${user.tokenId}::uuid from generate_series(1, ${n}) i`;
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await saves(tx, 500);
      });
      // Positive case: as ordinary saves they are refused.
      await expect(sql.begin((tx) => saves(tx, 500))).rejects.toMatchObject({ code: "TI007" });
      const prepared = await prepare(user);
      expect(brokenRule(prepared.accounts[0])).toBeNull();
      const rollback = new Error("rollback");
      await expect(
        sql.begin(async (tx) => {
          const before = await rowsNow(tx, user.id, true);
          expect(before["public.imports"]).toHaveLength(300);
          expect(before["public.capture_tokens"]).toHaveLength(61);
          expect(before["public.items"]).toHaveLength(502);
          await remove(tx, user.id);
          await loadRows(within(tx), prepared, await columnsOf(tx));
          const after = await rowsNow(tx, user.id, false);
          expect(after["public.imports"]).toEqual(before["public.imports"]);
          expect(JSON.stringify(after["public.items"]) === JSON.stringify(before["public.items"])).toBe(true);
          const ids = (rows: unknown[]) => (rows as { id: string }[]).map((row) => row.id).sort();
          expect(ids(after["public.capture_tokens"])).toEqual(ids(before["public.capture_tokens"]));
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await deleteAccount(user.id);
    }
  }, 60_000);

  it("adds a tombstone for an item left out as deleted after the snapshot, so a save with its id is refused (USE-178, threat 115)", async () => {
    const prepared = await prepare(a!);
    const account = prepared.accounts[0];
    const gone = a!.itemId;
    const goneAt = "2026-12-18T07:20:00.000Z";
    const kept = account.items.filter((item) => item.id !== gone);
    expect(kept.length).toBe(account.items.length - 1);
    // As the tool prepares it when the later snapshot no longer names the item.
    const leftOut = { ...prepared, accounts: [{ ...account, items: kept, deleted: 0, gone: [gone] }], accountsGone: 0, goneAt };

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        const [{ row }] = await tx`select to_jsonb(i) as row from public.items i where i.id = ${gone}`;
        await remove(tx, a!.id);
        await loadRows(within(tx), leftOut, await columnsOf(tx));

        expect((await tx`select user_id, deleted_at from public.item_deletions where item_id = ${gone}`).map((found) => ({ ...found }))).toEqual([{ user_id: a!.id, deleted_at: new Date(goneAt) }]);
        expect((await tx`select id from public.items where user_id = ${a!.id} order by id`).map((found) => found.id)).toEqual(kept.map((item) => item.id).sort());

        // The load's triggers were off for its transaction; on again, as after it commits, the item can't come back.
        await tx`set local session_replication_role = origin`;
        const columns = (await columnsOf(tx)).get("public.items")!.map((column) => `"${column}"`).join(", ");
        const again = (inner: postgres.TransactionSql) => inner.unsafe(`insert into public.items (${columns}) select ${columns} from jsonb_populate_record(null::public.items, $1::jsonb)`, [row]);
        await expect(tx.savepoint(again)).rejects.toMatchObject({ code: "23505", message: "this item id cannot be used" });
        // A positive case: without the tombstone the same row goes in.
        await tx`delete from public.item_deletions where item_id = ${gone}`;
        await tx.savepoint(again);
        expect((await tx`select count(*)::int as n from public.items where id = ${gone}`)[0].n).toBe(1);
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
    expect((await sql`select count(*)::int as n from public.item_deletions where item_id = ${gone}`)[0].n).toBe(0);
  });

  it("rolls the whole load back, naming the key, when a tombstone it adds names no account it loaded (USE-178)", async () => {
    const stray = { accounts: [{ user: randomUUID(), name: "o/made-up", blocks: [], items: [], deleted: 0, gone: [randomUUID()] }], bad: [], accountsGone: 0, goneAt: "2026-12-18T07:20:00.000Z" };

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        await expect(loadRows(within(tx), stray, await columnsOf(tx))).rejects.toMatchObject({
          code: "snapshot_rejected",
          message: "snapshot_rejected: public.item_deletions, foreign key item_deletions_user_id_fkey: a row points at no row. The load was rolled back, so nothing was loaded.",
        });
        expect((await tx`select count(*)::int as n from public.item_deletions where user_id = ${stray.accounts[0].user}`)[0].n).toBe(0);
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
  });

  it("rolls the whole load back, naming the key, when a row points at another account's item (decision 163)", async () => {
    const prepared = await prepare(a!);
    // A's content row moved onto B's picture item, which has none: no item of A's has that id.
    const content = prepared.accounts[0].items.flatMap((item) => item.blocks).find((block) => block.table === "public.item_content")!;
    content.rows[0][content.columns.indexOf("item_id")] = b!.imageItemId;
    // Every check before the load still passes: only the database's keys tell.
    expect(brokenRule(prepared.accounts[0])).toBeNull();

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        await remove(tx, a!.id);
        await expect(loadRows(within(tx), prepared, await columnsOf(tx))).rejects.toMatchObject({
          code: "snapshot_rejected",
          message: "snapshot_rejected: public.item_content, foreign key item_content_item_id_user_id_fkey: a row points at no row. The load was rolled back, so nothing was loaded.",
        });
        // Nothing of A was loaded, and no capture token anywhere was revoked by it.
        expect(Object.values(await rowsNow(tx, a!.id, false)).every((rows) => rows.length === 0)).toBe(true);
        expect((await tx`select count(*)::int as n from public.capture_tokens where user_id = ${b!.id} and revoked_at is null`)[0].n).toBeGreaterThan(0);
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
  });

  it("rolls the whole load back, naming the key, when an item takes another account's item id (QA's finding 4)", async () => {
    const prepared = await prepare(a!);
    // A's note given the id of B's picture item, which is in the project: two rows with one key.
    const note = prepared.accounts[0].items.find((item) => item.id === a!.itemId)!;
    const items = note.blocks.find((block) => block.table === "public.items")!;
    items.rows[0][items.columns.indexOf("id")] = b!.imageItemId;
    expect(brokenRule(prepared.accounts[0])).toBeNull();

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        await remove(tx, a!.id);
        await expect(loadRows(within(tx), prepared, await columnsOf(tx))).rejects.toMatchObject({
          code: "snapshot_rejected",
          message: "snapshot_rejected: public.items, unique key items_pkey: two rows have the same key. The load was rolled back, so nothing was loaded.",
        });
        // Nothing of A was loaded, and B's item is as it was.
        expect(Object.values(await rowsNow(tx, a!.id, false)).every((rows) => rows.length === 0)).toBe(true);
        expect((await tx`select user_id from public.items where id = ${b!.imageItemId}`).map((row) => row.user_id)).toEqual([b!.id]);
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
  });

  it("rolls the whole load back, naming the column, when a row holds a value its type can't (QA's round 3, finding 2)", async () => {
    const prepared = await prepare(a!);
    // Not a uuid, in a uuid column no check before the load reads.
    const note = prepared.accounts[0].items.find((item) => item.id === a!.itemId)!;
    const items = note.blocks.find((block) => block.table === "public.items")!;
    items.rows[0][items.columns.indexOf("import_id")] = "zzz";
    expect(brokenRule(prepared.accounts[0])).toBeNull();

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        await remove(tx, a!.id);
        await expect(loadRows(within(tx), prepared, await columnsOf(tx))).rejects.toMatchObject({
          code: "snapshot_rejected",
          message: "snapshot_rejected: public.items, column import_id: a value its type can't hold. The load was rolled back, so nothing was loaded.",
        });
        expect(Object.values(await rowsNow(tx, a!.id, false)).every((rows) => rows.length === 0)).toBe(true);
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
  });

  it("loads a picture's small copy as none, the rest of its row as backed up, which the real shape check takes either way (USE-115)", async () => {
    const prepared = await prepare(a!);
    const picture = prepared.accounts[0].items.find((item) => item.id === a!.imageItemId)!;
    const items = picture.blocks.find((block) => block.table === "public.items")!;
    // The run reads every column, so a snapshot from USE-115 on records the name.
    const at = items.columns.indexOf("small_file_path");
    expect(at).toBeGreaterThan(-1);
    const small = `${a!.id}/${a!.imageItemId}.small.webp`;
    items.rows[0][at] = small;
    expect(brokenRule(prepared.accounts[0])).toBeNull();

    const rollback = new Error("rollback");
    let checked = false;
    await expect(
      sql.begin(async (tx) => {
        const [before] = await tx`select file_path, updated_at from public.items where id = ${a!.imageItemId}`;
        await remove(tx, a!.id);
        await loadRows(within(tx), prepared, await columnsOf(tx));

        const [after] = await tx`select small_file_path, file_path, updated_at from public.items where id = ${a!.imageItemId}`;
        expect(after.small_file_path).toBeNull();
        expect(after.file_path).toBe(before.file_path);
        expect(after.updated_at).toEqual(before.updated_at);
        // The name itself is one items_small_file_path_shape takes: none is the tool's doing, not the check's.
        await tx.savepoint(async (inner) => {
          await inner`update public.items set small_file_path = ${small} where id = ${a!.imageItemId}`;
          expect((await inner`select small_file_path from public.items where id = ${a!.imageItemId}`)[0].small_file_path).toBe(small);
        });
        checked = true;
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(checked).toBe(true);
    // Rolled back: the picture is as it was.
    expect((await sql`select small_file_path from public.items where id = ${a!.imageItemId}`)[0].small_file_path).toBeNull();
  });

  // Last here: a read cut off ends the reader's connection.
  it("cuts a read off at the time it is given (deadline), and its statement with it", async () => {
    await expect(reader!.accounts(0)).rejects.toMatchObject({ code: "deadline" });
    await expect(reader!.newestMigration(0)).rejects.toMatchObject({ code: "deadline" });
    await expect(reader!.readAccount(a!.id, () => ({ account: true, items: [] }), 0)).rejects.toMatchObject({ code: "deadline" });

    // A read that waits on a lock, given half a second: cut off long before the lock's own 5 seconds.
    const started = Date.now();
    await sql.begin(async (tx) => {
      await tx`lock table public.items in access exclusive mode`;
      await expect(reader!.readAccount(a!.id, (found) => ({ account: true, items: [...found.items.keys()] }), 500)).rejects.toMatchObject({ code: "deadline" });
      expect(Date.now() - started).toBeLessThan(2_000);
      // Its statement ends too, at the same half second, while the lock is still held: nothing of the role's waits on.
      let waiting = -1;
      for (let tries = 0; tries < 20 && waiting !== 0; tries++) {
        if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 100));
        waiting = (await tx`select count(*)::int as n from pg_stat_activity where usename = ${ROLE} and wait_event_type = 'Lock'`)[0].n;
      }
      expect(waiting).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------

describe("the backup's record, one account a call", () => {
  it("keeps each account's rows apart, and marks only the caller's account finished", async () => {
    const aAccount = entry("account", null);
    const aItem = entry("item", a!.itemId);
    const bAccount = entry("account", null);
    expect(await record(a!.id, [aAccount, aItem], [], true)).toBeNull();
    expect(await record(b!.id, [bAccount])).toBeNull();

    const rowsA = await rowsOf(a!.id);
    expect(rowsA.map((row) => row.name)).toEqual([aAccount.name, aItem.name].sort());
    const accountRow = rowsA.find((row) => row.kind === "account")!;
    expect(accountRow).toMatchObject({ item_id: null, fingerprint: aAccount.fingerprint, content_sha256: aAccount.content_sha256, version_id: aAccount.version_id, size: 100 });
    expect(accountRow.checked_at).not.toBeNull();
    expect(rowsA.find((row) => row.kind === "item")).toMatchObject({ item_id: a!.itemId, checked_at: null });
    expect((await rowsOf(b!.id)).map((row) => ({ name: row.name, checked_at: row.checked_at }))).toEqual([{ name: bAccount.name, checked_at: null }]);

    // A name taken by another account is refused, and the other account's rows are untouched.
    expect(await record(b!.id, [{ ...entry("item", b!.itemId), name: aItem.name }])).toBe("42501");
    // Names of another account given to forget match nothing.
    expect(await record(b!.id, [], [aAccount.name, aItem.name])).toBeNull();
    expect(await rowsOf(a!.id)).toEqual(rowsA);
    expect((await rowsOf(b!.id)).map((row) => row.name)).toEqual([bAccount.name]);
  });

  it("replaces an object's row when a run stores it under a new name, and pages by name", async () => {
    const before = await rowsOf(a!.id);
    const renamed = entry("item", a!.itemId);
    expect(await record(a!.id, [renamed])).toBeNull();
    const after = await rowsOf(a!.id);
    expect(after.filter((row) => row.kind === "item").map((row) => row.name)).toEqual([renamed.name]);
    expect(after.find((row) => row.kind === "account")).toEqual(before.find((row) => row.kind === "account"));

    const [first] = await rowsOf(a!.id, null, 1);
    const rest = await rowsOf(a!.id, first.name, 1000);
    expect([first, ...rest]).toEqual(after);
  });

  it("refuses an entry not in its fixed form, and more than 1,000 at once, and writes nothing of the call", async () => {
    const before = await rowsOf(a!.id);
    const good = entry("item", a!.imageItemId);
    for (const bad of [
      { ...entry("item", a!.itemId), name: "o/short" },
      { ...entry("item", a!.itemId), name: `x/${objectName().slice(2)}` },
      { ...entry("item", a!.itemId), fingerprint: "zz" },
      { ...entry("item", a!.itemId), content_sha256: `A${hex32().slice(1)}` },
      { ...entry("item", a!.itemId), version_id: "has a space" },
      { ...entry("item", a!.itemId), size: "-1" },
      { ...entry("item", a!.itemId), kind: "snapshot" },
      { ...entry("item", a!.itemId), item_id: "not-a-uuid" },
      entry("item", null),
      { ...entry("account", null), item_id: a!.itemId },
    ]) {
      expect(await record(a!.id, [good, bad]), JSON.stringify(Object.keys(bad))).toBe("22023");
    }
    expect(await record(a!.id, {})).toBe("22023");
    expect(await record(a!.id, Array.from({ length: 1001 }, () => entry("item", a!.itemId)))).toBe("22023");
    expect(await record(null, [good])).toBe("42501");
    expect(await rowsOf(a!.id)).toEqual(before);

    for (const limit of [0, 1001]) {
      const { error } = await admin.rpc("backup_objects_of", { p_user_id: a!.id, p_after: null, p_limit: limit });
      expect(error?.code).toBe("22023");
    }
  });

  it("cannot be used by a visitor or a signed-in person", async () => {
    const before = await rowsOf(a!.id);
    const put = { p_user_id: a!.id, p_put: [entry("item", a!.imageItemId)], p_forget: before.map((row) => row.name), p_checked: true };
    for (const client of [anon, b!.client]) {
      expect((await client.rpc("backup_record", put)).error).not.toBeNull();
      const listed = await client.rpc("backup_objects_of", { p_user_id: a!.id, p_after: null, p_limit: 10 });
      expect(listed.error).not.toBeNull();
      expect(listed.data).toBeNull();
      expect((await client.rpc("count_backup_read", { p_user_id: a!.id, p_bytes: 1 })).error).not.toBeNull();
    }
    expect(await rowsOf(a!.id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("what the backup reads, in the egress estimate", () => {
  let saved: { counted_cycle_bytes: string | null; counted_cycle_start: string | null } | undefined;

  beforeAll(async () => {
    [saved] = await sql`select counted_cycle_bytes::text, counted_cycle_start::text from private.capacity where id`;
  });

  afterAll(async () => {
    if (saved) await sql`update private.capacity set counted_cycle_bytes = ${saved.counted_cycle_bytes}::bigint, counted_cycle_start = ${saved.counted_cycle_start}::date where id`;
  });

  const counted = async () => {
    const [row] = await sql`select counted_cycle_bytes::text as bytes from private.capacity where id`;
    return BigInt(row.bytes ?? "0");
  };
  const imagesServed = async () => {
    const [row] = await sql`select coalesce(sum(month_units), 0)::text as units from private.request_counts where kind = 'image'`;
    return row.units as string;
  };
  const count = async (bytes: number) => {
    const { data, error } = await admin.rpc("count_backup_read", { p_user_id: a!.id, p_bytes: bytes });
    if (error) throw new Error(`count_backup_read: ${error.code}`);
    return BigInt(data as number);
  };

  it("adds to the cycle's count, not to the pictures served or to the person's allowance, and answers the estimate", async () => {
    // One byte first, so the count is in this cycle.
    await count(1);
    const served = await imagesServed();
    const before = await counted();
    const answered = await count(0);
    expect(await counted()).toBe(before);
    expect(await count(1000)).toBe(answered + 1000n);
    expect(await counted()).toBe(before + 1000n);
    expect(await imagesServed()).toBe(served);
  });

  it("refuses a count out of bounds or for no account", async () => {
    const before = await counted();
    for (const [userId, bytes, code] of [
      [a!.id, -1, "22023"],
      [a!.id, 10_000_000_001, "22023"],
      [null, 5, "42501"],
    ] as const) {
      const { error } = await admin.rpc("count_backup_read", { p_user_id: userId, p_bytes: bytes });
      expect(error?.code).toBe(code);
    }
    expect(await counted()).toBe(before);
  });
});

// ---------------------------------------------------------------------------

// USE-246 (decision 217): each backup run reads back the app's triggers on
// the sign-in service's and storage's tables, as the backup role, which has
// no right on either schema. Each change below is made as the table's owner,
// the service's own role, as an upgrade of the service would make it, and
// put back in a `finally` from the definition read before it. A run that
// crashes in between leaves its stack failing the list check in
// tests/db/catalog.test.ts until the stack is reset.
describe("the trigger check, as the backup role", () => {
  const GOOGLE = "google_identity_allowed";
  const MULTIPART = "items_no_multipart";
  let reader: BackupDatabase | undefined;
  /** A connection as one of Supabase's own roles, with the local stack's credentials: the database owner may not switch to them. */
  const asRole = (username: string) => {
    const url = new URL(local.dbUrl);
    url.username = username;
    return postgres(url.href, { max: 1, onnotice: () => {} });
  };
  // The sign-in service's own role, which owns auth.identities.
  const authOwner = asRole("supabase_auth_admin");
  // Storage's own role, which owns storage.s3_multipart_uploads.
  const storageOwner = asRole("supabase_storage_admin");
  const before = new Map<string, string>();

  /** The field the run would report, from what the role reads now. */
  const field = async () => triggersField(triggerAlarms(await reader!.triggers()));

  beforeAll(async () => {
    // Read as the check reads them, so every name in them is written in full.
    const rows = await sql.begin(async (tx) => {
      await tx`set local search_path = ''`;
      return tx`
        select t.tgname as name, pg_catalog.pg_get_triggerdef(t.oid) as definition from pg_catalog.pg_trigger t
         where t.tgrelid in ('auth.identities'::regclass, 'storage.s3_multipart_uploads'::regclass) and t.tgname in (${GOOGLE}, ${MULTIPART})`;
    });
    for (const row of rows) before.set(row.name as string, row.definition as string);
    await sql.unsafe(`alter role ${ROLE} login password '${password}'`);
    reader = openBackupDatabase({ status: "ok", host, port, database, username: ROLE, password, ca: null });
  });

  afterAll(async () => {
    await reader?.close();
    await authOwner.end({ timeout: 5 });
    await storageOwner.end({ timeout: 5 });
    await sql.unsafe(`alter role ${ROLE} nologin password null`);
  });

  /** The Google trigger as it was read before: made again if it is gone, replaced if not, and on. */
  async function putGoogleBack() {
    await authOwner.unsafe(before.get(GOOGLE)!.replace(/^CREATE TRIGGER /, "CREATE OR REPLACE TRIGGER "));
    await authOwner.unsafe(`alter table auth.identities enable trigger ${GOOGLE}`);
  }

  it("reports ok on a fresh stack, reading all sixteen as listed, with no right on auth or storage", async () => {
    for (const name of [GOOGLE, MULTIPART]) expect(before.get(name), name).toBe(EXPECTED_TRIGGERS.find((trigger) => trigger.name === name)!.definition);
    const rows = await reader!.triggers();
    // A positive case: the check reads the real rows, all sixteen.
    expect(rows.map((row) => `${row.schema}.${row.table}.${row.name}`).sort()).toEqual(EXPECTED_TRIGGERS.map((trigger) => `${trigger.schema}.${trigger.table}.${trigger.name}`).sort());
    expect(triggersField(triggerAlarms(rows))).toBe("ok");
    const [rights] = await sql`
      select has_schema_privilege(${ROLE}, 'auth', 'usage') as auth, has_schema_privilege(${ROLE}, 'storage', 'usage') as storage,
             has_table_privilege(${ROLE}, 'auth.identities', 'select') as identities, has_table_privilege(${ROLE}, 'storage.objects', 'select') as objects`;
    expect({ ...rights }).toEqual({ auth: false, storage: false, identities: false, objects: false });
  });

  it("reports the Google trigger missing when it is dropped", async () => {
    try {
      await authOwner.unsafe(`drop trigger ${GOOGLE} on auth.identities`);
      expect(await field()).toBe(`missing:${GOOGLE}`);
    } finally {
      await putGoogleBack();
    }
    expect(await field()).toBe("ok");
  });

  it("reports the Google trigger changed when it calls another function", async () => {
    await sql.unsafe("create function private.use246_test_probe() returns trigger language plpgsql as $$ begin return new; end $$");
    try {
      await sql.unsafe("grant execute on function private.use246_test_probe() to supabase_auth_admin");
      const other = before.get(GOOGLE)!.replace(/^CREATE TRIGGER /, "CREATE OR REPLACE TRIGGER ").replace(`private.${GOOGLE}()`, "private.use246_test_probe()");
      expect(other).toContain("EXECUTE FUNCTION private.use246_test_probe()");
      await authOwner.unsafe(other);
      const rows = await reader!.triggers();
      expect(rows.find((row) => row.name === GOOGLE)).toMatchObject({ enabled: "O", definition: expect.stringContaining("private.use246_test_probe()") });
      expect(triggersField(triggerAlarms(rows))).toBe(`changed:${GOOGLE}`);
    } finally {
      await putGoogleBack();
      await sql.unsafe("drop function if exists private.use246_test_probe()");
    }
    expect(await field()).toBe("ok");
  });

  it("reports the Google trigger changed when it is turned off, though its definition is the same", async () => {
    try {
      await authOwner.unsafe(`alter table auth.identities disable trigger ${GOOGLE}`);
      const rows = await reader!.triggers();
      expect(rows.find((row) => row.name === GOOGLE)).toMatchObject({ definition: before.get(GOOGLE), enabled: "D" });
      expect(triggersField(triggerAlarms(rows))).toBe(`changed:${GOOGLE}`);
    } finally {
      await putGoogleBack();
    }
    expect(await field()).toBe("ok");
  });

  it("reports a storage trigger missing when it is dropped", async () => {
    try {
      await storageOwner.unsafe(`drop trigger ${MULTIPART} on storage.s3_multipart_uploads`);
      expect(await field()).toBe(`missing:${MULTIPART}`);
    } finally {
      // Made again as its migration made it, by the database owner.
      await sql.unsafe(before.get(MULTIPART)!.replace(/^CREATE TRIGGER /, "CREATE OR REPLACE TRIGGER "));
    }
    expect(await field()).toBe("ok");
  });

  it("leaves the run's one connection open when its own time runs out, so the backup goes on", async () => {
    // Another session holds the items table, so an account read waits on the reader's one connection, and the check queues behind it.
    const locker = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      let locked = () => {};
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holding = locker.begin(async (tx) => {
        await tx`lock table public.items in access exclusive mode`;
        locked();
        await released;
      });
      await isLocked;
      const reading = reader!.readAccount(a!.id, (found) => ({ account: false, items: [...found.items.keys()] }));
      await expect.poll(async () => (await sql`select count(*)::int as n from pg_stat_activity where usename = ${ROLE} and wait_event_type = 'Lock'`)[0].n).toBe(1);

      const cutOff = await reader!.triggers(300).catch((error: unknown) => error);
      expect(cutOff).toBeInstanceOf(DumpError);
      expect((cutOff as DumpError).code).toBe("deadline");

      release();
      await holding;
      // Had the cut-off ended the connection, this read would fail with it.
      const read = await reading;
      expect([...read.items.keys()].sort()).toEqual([a!.itemId, a!.imageItemId].sort());
      expect(await field()).toBe("ok");
    } finally {
      release();
      await locker.end({ timeout: 5 });
    }
  });
});
