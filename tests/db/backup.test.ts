import { randomBytes, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { ACCOUNT_TABLES, type CopyBlock, EXCLUDED_TABLES, ITEM_TABLES, openBackupDatabase, type BackupDatabase } from "@/lib/worker/backup/dump";
import { payloadText } from "@/lib/worker/backup/objects";

import { ACCOUNT_OBJECT_TABLES, ITEM_OBJECT_TABLES, loadRows, parsePayload } from "../../scripts/backup-restore.mjs";
import { admin, anon, createUserWithData, deleteAccount, parkQueuedJobs, type TestUser } from "./helpers";

// USE-47: the daily backup's side of the database (decisions 151 to 157,
// threats 140 to 144 and 247 to 249). The read-only role tuckaway_backup
// reads one account at a time through the schema `backup`; the service role
// keeps the backup's record, private.backup_objects, through three
// functions, one account a call; and the restore tool loads an account's
// rows back as they were.
//
// Runs alone (tests/db/stack-alone.json): it adds to the cycle's one count,
// lists every account on the stack, and gives the backup role a login while
// it runs.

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

beforeAll(async () => {
  [a, b] = [await createUserWithData("backup-a"), await createUserWithData("backup-b")];
  // Nothing else changes their rows while they are compared.
  await parkQueuedJobs(a, b);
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

describe("as the backup role", () => {
  let reader: BackupDatabase | undefined;
  // A second connection as the role, for what the job never does. The role takes two.
  let direct: postgres.Sql | undefined;
  const verified = randomUUID();
  const unverified = randomUUID();

  beforeAll(async () => {
    // A verified authenticator, which a restore keeps, and one still being set up, which it does not (decision 161).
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
    expect(accounts).toContainEqual({ userId: a!.id, departed: false, checkedAt: null });
    expect(accounts).toContainEqual({ userId: b!.id, departed: false, checkedAt: null });
    const [{ users }] = await sql`select count(*)::int as users from auth.users`;
    expect(accounts.filter((account) => !account.departed)).toHaveLength(users);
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
    expect(version >= "20261218150000").toBe(true);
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

    expect(await reader!.accounts()).toContainEqual({ userId: gone.id, departed: true, checkedAt: null });
    // The record outlives the account, as it was.
    expect((await rowsOf(gone.id)).map((row) => row.name).sort()).toEqual(kept.map((row) => row.name).sort());
    // Nothing of it is read: the account is gone.
    expect((await reader!.readAccount(gone.id, () => ({ account: true, items: [] }))).accountFingerprint).toBeNull();

    expect(await record(gone.id, [], kept.map((row) => row.name))).toBeNull();
    expect(await rowsOf(gone.id)).toEqual([]);
    expect((await reader!.accounts()).map((account) => account.userId)).not.toContain(gone.id);
  });

  it("gives the restore tool rows it loads back as they were, its devices' tokens revoked", async () => {
    // Read as a run would, written into an object's text and parsed by the restore tool.
    const read = await reader!.readAccount(a!.id, (found) => ({ account: true, items: [...found.items.keys()] }));
    const prepared = {
      accounts: [
        {
          user: a!.id,
          blocks: parsePayload(payloadText(read.account!), ACCOUNT_OBJECT_TABLES),
          items: [...read.itemBlocks].map(([id, blocks]) => ({ id, blocks: parsePayload(payloadText(blocks), ITEM_OBJECT_TABLES) })),
        },
      ],
      bad: [],
    };
    const tables = [...Object.keys(ACCOUNT_OBJECT_TABLES), ...Object.keys(ITEM_OBJECT_TABLES)];
    // Every row of the account, table by table. `kept` reads the sign-in rows as the backup keeps them:
    // codes and links blank, the verified authenticator only.
    const rowsNow = async (tx: postgres.TransactionSql, kept: boolean) => {
      const out: Record<string, unknown> = {};
      for (const table of tables) {
        const source =
          kept && table === "auth.users" ? "backup.auth_user($1)" : kept && table === "auth.mfa_factors" ? "backup.auth_factors($1)" : table;
        const column = table === "auth.users" ? "id" : "user_id";
        const [row] = await tx.unsafe(
          `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb) as rows from ${source} t where t.${column} = $1`,
          [a!.id],
        );
        out[table] = row.rows;
      }
      return out;
    };

    // In one transaction, rolled back: the account deleted, loaded back, compared.
    const rollback = new Error("rollback");
    let compared = false;
    await expect(
      sql.begin(async (tx) => {
        const before = await rowsNow(tx, true);
        expect((before["public.items"] as unknown[]).length).toBe(2);
        expect((before["auth.mfa_factors"] as unknown[]).length).toBe(1);
        expect((before["auth.users"] as { confirmation_token: string }[])[0].confirmation_token).toBe("");

        await tx`delete from auth.users where id = ${a!.id}`;
        // Whatever the account's deletion left, the item tables first.
        for (const table of tables.filter((name) => name.startsWith("public.")).reverse()) await tx.unsafe(`delete from ${table} where user_id = $1`, [a!.id]);
        expect(Object.values(await rowsNow(tx, false)).every((rows) => (rows as unknown[]).length === 0)).toBe(true);

        const columns = new Map<string, string[]>();
        for (const row of await tx`
          select n.nspname || '.' || c.relname as "table", a.attname as "column"
            from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
           where n.nspname in ('auth', 'public') and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''`) {
          columns.set(row.table, [...(columns.get(row.table) ?? []), row.column]);
        }
        // The tool's two transactions, each a savepoint of this one.
        const counts = await loadRows({ begin: (run: (inner: postgres.TransactionSql) => Promise<unknown>) => tx.savepoint(run) }, prepared, columns);
        expect(counts.tokens).toBeGreaterThan(0);

        const after = await rowsNow(tx, false);
        const unrevoked = (rows: unknown) => (rows as { revoked_at: string | null }[]).map((row) => ({ ...row, revoked_at: null }));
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
      { ...entry("item", a!.itemId), content_sha256: hex32().toUpperCase() },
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
