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

  it("gives signed-in users no privilege on the job queue, on when an account was last served, or on the clean-up queue", async () => {
    // Any would let a user forge their place in a queue (threats 10 and 91),
    // or mark a stored image clean that is not (USE-58, threat 135).
    const tables = await sql`
      select table_name, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name in ('jobs', 'queue_served', 'image_cleanups') and grantee = 'authenticated'`;
    const columns = await sql`
      select table_name, column_name from information_schema.role_column_grants
      where table_schema = 'public' and table_name in ('jobs', 'queue_served', 'image_cleanups') and grantee = 'authenticated'`;
    expect([...tables, ...columns]).toEqual([]);
    // The tables exist, so the empty lists above are about privileges.
    const [{ n }] = await sql`select count(*)::int as n from pg_class where oid in ('public.jobs'::regclass, 'public.queue_served'::regclass, 'public.image_cleanups'::regclass)`;
    expect(n).toBe(3);
  });

  it("lets the service role read the clean-up queue and change six of its columns, and nothing more", async () => {
    // Rows are added only by the insert trigger and the migration, and go
    // only with their item (USE-58).
    const tables = await sql`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'image_cleanups' and grantee = 'service_role' order by 1`;
    expect(tables.map((row) => row.privilege_type)).toEqual(["SELECT"]);
    const updatable = await sql`
      select column_name from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'image_cleanups' and grantee = 'service_role' and privilege_type = 'UPDATE' order by 1`;
    expect(updatable.map((row) => row.column_name)).toEqual(["attempts", "last_error", "lock_token", "locked_at", "run_after", "status"]);
  });

  it("lets signed-in users only read item_content, and the service role write the AI's columns only (USE-50)", async () => {
    // The owner's corrections go through correct_item alone, and the worker's
    // key can never replace one (threats 10 and 161).
    const users = await sql`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'item_content' and grantee = 'authenticated' order by 1`;
    expect(users.map((row) => row.privilege_type)).toEqual(["SELECT"]);
    const userColumns = await sql`
      select column_name, privilege_type from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'item_content' and grantee = 'authenticated' and privilege_type <> 'SELECT'`;
    expect(userColumns).toEqual([]);
    const table = await sql`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'item_content' and grantee = 'service_role' order by 1`;
    expect(table.map((row) => row.privilege_type)).toEqual(["DELETE", "REFERENCES", "SELECT", "TRIGGER", "TRUNCATE"]);
    const columns = await sql`
      select privilege_type, array_agg(column_name::text order by column_name) as columns from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'item_content' and grantee = 'service_role' and privilege_type in ('INSERT', 'UPDATE')
      group by privilege_type order by 1`;
    expect(columns.map((row) => ({ ...row }))).toEqual([
      { privilege_type: "INSERT", columns: ["extracted_text", "item_id", "item_type", "model", "summary", "tags", "title", "user_id"] },
      { privilege_type: "UPDATE", columns: ["extracted_text", "item_type", "model", "summary", "tags", "title"] },
    ]);
  });

  it("keeps the owner's title and tag rules as table checks, run by functions only the service role may call (USE-50)", async () => {
    const checks = await sql`
      select conname from pg_constraint where conrelid = 'public.item_content'::regclass and conname like 'item_content_owner_%' order by 1`;
    expect(checks.map((row) => row.conname)).toEqual(["item_content_owner_tags_added_are_plain", "item_content_owner_tags_apart", "item_content_owner_tags_removed_bounded", "item_content_owner_title_is_plain"]);
    const rules = await sql`
      select p.proname as name, p.provolatile = 'i' as immutable, p.prosecdef as definer,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('anon', p.oid, 'execute') as anon
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname in ('is_plain_title', 'is_owner_tag', 'are_owner_tags', 'are_removed_tags', 'effective_tags')
      order by 1`;
    expect(rules.map((row) => ({ ...row }))).toEqual(
      ["are_owner_tags", "are_removed_tags", "effective_tags", "is_owner_tag", "is_plain_title"].map((name) => ({ name, immutable: true, definer: false, service_role: true, authenticated: false, anon: false })),
    );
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
    { name: "ai_budget_for_me", arguments: "", definer: true },
    { name: "check_import", arguments: "p_import_id uuid", definer: true },
    { name: "correct_item", arguments: "p_item_id uuid, p_title text, p_tags_added text[], p_tags_removed text[]", definer: true },
    { name: "delete_item", arguments: "p_item_id uuid", definer: true },
    { name: "import_backlog", arguments: "", definer: false },
    { name: "record_export_images", arguments: "p_count integer, p_cap integer", definer: true },
    { name: "record_search_embedding", arguments: "p_tokens integer", definer: true },
    { name: "retry_item", arguments: "p_item_id uuid", definer: true },
    { name: "search_items", arguments: "p_query text, p_embedding double precision[], p_embedding_model text, p_min_similarity double precision, p_limit integer", definer: false },
    { name: "session_is_live", arguments: "", definer: false },
  ];
  // The uuid parameters a user may pass: an item id and an import id, each
  // checked against auth.uid() inside its function (tests/db/retry.test.ts,
  // tests/db/imports.test.ts, tests/db/delete.test.ts, tests/db/correct.test.ts). Never a user.
  const UUID_PARAMETERS: Record<string, string[]> = { retry_item: ["p_item_id"], check_import: ["p_import_id"], delete_item: ["p_item_id"], correct_item: ["p_item_id"] };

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
    "ai_budget_for_job",
    "capture_id_deleted",
    "capture_with_token",
    "claim_image_cleanups",
    "claim_jobs",
    "complete_enrich_job",
    "create_capture_token",
    "fail_job",
    "finish_image_cleanup",
    "record_ai_credit",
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

  // Our code inside every write the sign-in service makes to an account:
  // refusing a password or a phone number (USE-29, threat 12) and reopening
  // the interval between codes when one is used (USE-31, threat 148). Each
  // runs as the sign-in service only (tests/db/no-password.test.ts,
  // tests/db/sign-in-codes.test.ts).
  it("has exactly the reviewed triggers on the sign-in service's accounts", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      { name: "refuse_account_password", function: "private.refuse_account_password()" },
      { name: "reopen_code_window", function: "private.reopen_code_window()" },
    ]);
  });

  it("gives the clean-up's two functions exactly their reviewed parameters, with the caller's rights", async () => {
    // tests/db/image-cleanup.test.ts holds their cross-account tests (USE-58).
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('claim_image_cleanups', 'finish_image_cleanup')
      order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "claim_image_cleanups", arguments: "p_limit integer, p_visibility_seconds integer", definer: false },
      { name: "finish_image_cleanup", arguments: "p_item_id uuid, p_user_id uuid, p_lock_token uuid, p_file_path text, p_error_code text, p_retryable boolean", definer: false },
    ]);
  });

  it("pins the search path of every privileged function", async () => {
    const unpinned = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private', 'guard') and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting like 'search_path=%')`;
    expect(unpinned.map((row) => row.proname)).toEqual([]);
  });

  // USE-52 replaced release_job and claim_jobs with longer signatures. The
  // old ones are dropped, never left beside the new ones with their grants.
  it("keeps one signature of each replaced queue function, the newest", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('claim_jobs', 'release_job')
      order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "claim_jobs", arguments: "p_limit integer, p_global_max integer, p_per_user_max integer, p_visibility_seconds integer, p_item_kinds text[], p_skip_job_ids uuid[]" },
      {
        name: "release_job",
        arguments:
          "p_job_id uuid, p_user_id uuid, p_lock_token uuid, p_error_code text, p_give_back_attempt boolean, p_not_before_seconds integer, p_ai_input_tokens bigint, p_ai_output_tokens bigint, p_embedding_tokens bigint, p_next_utc_day boolean, p_count_config_answer boolean",
      },
    ]);
  });

  it("keeps every storage bucket private", async () => {
    const buckets = await sql`select id, public from storage.buckets`;
    expect(buckets.map((row) => ({ ...row }))).toEqual([{ id: "items", public: false }]);
  });

  it("applies storage policies only to signed-in users in their own folder", async () => {
    const policies = await sql`
      select policyname, cmd, roles::text[] as roles, permissive, coalesce(qual, with_check) as rule
      from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE'`;
    expect(policies.map((policy) => policy.cmd).sort()).toEqual(["DELETE", "INSERT", "SELECT"]);
    for (const policy of policies) {
      expect(policy.roles, policy.policyname).toEqual(["authenticated"]);
      expect(policy.rule, policy.policyname).toMatch(/bucket_id = 'items'[\s\S]*foldername\(name\)[\s\S]*auth\.uid\(\)/);
    }
  });

  // USE-48: storage does not run the Data API's pre-request, so one
  // restrictive policy refuses an ended session's token for every command.
  // Written with `(select ...)` so it runs once per statement, not per row.
  it("refuses an ended session's token in storage, for every command, with exactly one restrictive policy", async () => {
    const policies = await sql`
      select policyname, cmd, roles::text[] as roles, qual, with_check
      from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'RESTRICTIVE'`;
    expect(policies.map((policy) => ({ ...policy }))).toEqual([
      { policyname: "items_files_live_session", cmd: "ALL", roles: ["authenticated"], qual: "( SELECT guard.session_live() AS session_live)", with_check: "( SELECT guard.session_live() AS session_live)" },
    ]);
  });
});

describe("the session check (USE-48)", () => {
  it("runs before every Data API request: the setting is on the role PostgREST connects as", async () => {
    const [{ rolconfig }] = await sql`select rolconfig from pg_roles where rolname = 'authenticator'`;
    expect(rolconfig).toContain("pgrst.db_pre_request=guard.check_request");
  });

  it("keeps guard to exactly its two functions, with owner's rights and a pinned search path", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer,
             exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""') as pinned
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'guard' order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "check_request", arguments: "", definer: true, pinned: true },
      { name: "session_live", arguments: "", definer: true, pinned: true },
    ]);
  });

  it("lets each API role run the pre-request, only signed-in users ask the rule, and nobody else reaches the schema", async () => {
    const rows = await sql`
      select r.role,
             has_schema_privilege(r.role, 'guard', 'usage') as usage,
             has_schema_privilege(r.role, 'guard', 'create') as create,
             has_function_privilege(r.role, 'guard.check_request()', 'execute') as check_request,
             has_function_privilege(r.role, 'guard.session_live()', 'execute') as session_live,
             has_function_privilege(r.role, 'public.session_is_live()', 'execute') as probe
      from (values ('anon'), ('authenticated'), ('service_role')) as r(role) order by r.role`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { role: "anon", usage: true, create: false, check_request: true, session_live: false, probe: false },
      { role: "authenticated", usage: true, create: false, check_request: true, session_live: true, probe: true },
      { role: "service_role", usage: true, create: false, check_request: true, session_live: false, probe: false },
    ]);
    const open = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'guard'
        and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0 and acl.privilege_type = 'EXECUTE')`;
    expect(open.map((row) => row.proname)).toEqual([]);
  });
});
