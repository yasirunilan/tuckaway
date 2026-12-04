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

  it("exposes no function to the API", async () => {
    const functions = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`;
    expect(functions.map((row) => row.proname)).toEqual([]);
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
