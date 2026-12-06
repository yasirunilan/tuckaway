import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

// These tests read the database catalog, so they also cover tables added later.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

afterAll(() => sql.end());

describe("every table, including ones added in future", () => {
  it("has row-level security switched on", async () => {
    const open = await sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`;
    expect(open.map((row) => row.relname)).toEqual([]);
  });

  it("carries a user_id column", async () => {
    const missing = await sql`
      select t.table_name from information_schema.tables t
      where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and not exists (
          select 1 from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = t.table_name
            and c.column_name = 'user_id' and c.is_nullable = 'NO')`;
    expect(missing.map((row) => row.table_name)).toEqual([]);
  });

  it("gives signed-out visitors no privileges", async () => {
    const tables = await sql`
      select table_name, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and grantee in ('anon', 'PUBLIC')`;
    const columns = await sql`
      select table_name, column_name from information_schema.role_column_grants
      where table_schema = 'public' and grantee in ('anon', 'PUBLIC')`;
    expect([...tables, ...columns]).toEqual([]);
  });

  it("gives signed-in users no privilege on the job queue or on when an account was last served", async () => {
    // Either would let a user forge their place in the queue (threats 10 and 91).
    const tables = await sql`
      select table_name, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name in ('jobs', 'queue_served') and grantee = 'authenticated'`;
    const columns = await sql`
      select table_name, column_name from information_schema.role_column_grants
      where table_schema = 'public' and table_name in ('jobs', 'queue_served') and grantee = 'authenticated'`;
    expect([...tables, ...columns]).toEqual([]);
    // Both tables exist, so the empty lists above are about privileges.
    const [{ n }] = await sql`select count(*)::int as n from pg_class where oid in ('public.jobs'::regclass, 'public.queue_served'::regclass)`;
    expect(n).toBe(2);
  });

  it("only has policies that compare user_id with the signed-in user", async () => {
    const policies = await sql`
      select tablename, policyname, roles::text[] as roles, coalesce(qual, with_check) as rule
      from pg_policies where schemaname = 'public'`;
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) {
      expect(policy.roles, policy.policyname).toEqual(["authenticated"]);
      expect(policy.rule, policy.policyname).toMatch(/auth\.uid\(\).*= user_id/);
    }
  });
});

describe("the rest of the schema", () => {
  it("has no view that runs with its creator's rights", async () => {
    const views = await sql`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('v', 'm')
        and not coalesce(c.reloptions::text[] @> array['security_invoker=true'], false)`;
    expect(views.map((row) => row.relname)).toEqual([]);
  });

  // Every function a signed-in user can call through the API, exactly. A
  // function runs code inside the database on a user's request, so each one
  // is reviewed before it is listed: add a line here only together with
  // cross-account tests for the function (threat 8). One entry per line, in
  // alphabetical order.
  const API_FUNCTIONS = [
    { name: "check_import", arguments: "p_import_id uuid", definer: true },
    { name: "delete_item", arguments: "p_item_id uuid", definer: true },
    { name: "import_backlog", arguments: "", definer: false },
    { name: "record_export_images", arguments: "p_count integer, p_cap integer", definer: true },
    { name: "record_search_embedding", arguments: "p_tokens integer", definer: true },
    { name: "retry_item", arguments: "p_item_id uuid", definer: true },
    { name: "search_items", arguments: "p_query text, p_embedding double precision[], p_embedding_model text, p_min_similarity double precision, p_limit integer", definer: false },
  ];
  // The uuid parameters a user may pass: an item id and an import id, each
  // checked against auth.uid() inside its function (tests/db/retry.test.ts,
  // tests/db/imports.test.ts, tests/db/delete.test.ts). Never a user.
  const UUID_PARAMETERS: Record<string, string[]> = { retry_item: ["p_item_id"], check_import: ["p_import_id"], delete_item: ["p_item_id"] };

  it("exposes exactly the reviewed functions to signed-in users", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
      order by p.proname, 2`;
    expect(functions.map((row) => ({ ...row }))).toEqual(API_FUNCTIONS);
  });

  it("exposes no function to signed-out visitors or to everyone", async () => {
    const functions = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and (has_function_privilege('anon', p.oid, 'execute')
          -- a grant to PUBLIC, which every role inherits
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'))`;
    expect(functions.map((row) => row.proname)).toEqual([]);
  });

  it("lets no API function name a user, and keeps the service key away from them", async () => {
    // The user is always the session's. A uuid parameter would be a way to
    // name another one, so the only ones allowed are those in UUID_PARAMETERS. The functions a user can call are for users:
    // the service role, which bypasses row-level security, cannot run them.
    const functions = await sql`
      select p.proname as name,
             (select coalesce(array_agg(a.name order by a.position), '{}')
                from unnest(p.proargtypes::oid[], p.proargnames) with ordinality as a(type, name, position)
               where a.type = 'uuid'::regtype) as uuid_parameters,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
      order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual(
      API_FUNCTIONS.map(({ name }) => ({ name, uuid_parameters: UUID_PARAMETERS[name] ?? [], service_role: false })),
    );
  });

  // Every function only the service role can call, exactly. The service key
  // bypasses row-level security, so these are the functions whose own
  // `user_id` filters are the barrier: add a line here only together with
  // cross-account tests for the function. One entry per line, in
  // alphabetical order.
  const SERVICE_FUNCTIONS = [
    "capture_id_deleted",
    "capture_with_token",
    "claim_jobs",
    "complete_enrich_job",
    "create_capture_token",
    "fail_job",
    "release_job",
    "verify_capture_token",
  ];

  it("lets the service role call exactly the reviewed functions that signed-in users cannot", async () => {
    const functions = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and has_function_privilege('service_role', p.oid, 'execute')
        and not has_function_privilege('authenticated', p.oid, 'execute')
      order by p.proname`;
    expect(functions.map((row) => row.proname)).toEqual(SERVICE_FUNCTIONS);
  });

  it("pins the search path of every privileged function", async () => {
    const unpinned = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting like 'search_path=%')`;
    expect(unpinned.map((row) => row.proname)).toEqual([]);
  });

  it("keeps every storage bucket private", async () => {
    const buckets = await sql`select id, public from storage.buckets`;
    expect(buckets.map((row) => ({ ...row }))).toEqual([{ id: "items", public: false }]);
  });

  it("applies storage policies only to signed-in users in their own folder", async () => {
    const policies = await sql`
      select policyname, cmd, roles::text[] as roles, coalesce(qual, with_check) as rule
      from pg_policies where schemaname = 'storage' and tablename = 'objects'`;
    expect(policies.map((policy) => policy.cmd).sort()).toEqual(["DELETE", "INSERT", "SELECT"]);
    for (const policy of policies) {
      expect(policy.roles, policy.policyname).toEqual(["authenticated"]);
      expect(policy.rule, policy.policyname).toMatch(/bucket_id = 'items'[\s\S]*foldername\(name\)[\s\S]*auth\.uid\(\)/);
    }
  });
});
