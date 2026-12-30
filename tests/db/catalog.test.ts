import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { EXPECTED_TRIGGERS } from "@/lib/worker/backup/triggers";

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
    // It reads, and writes the AI's columns below; it never deletes or empties the table: a row goes with its item.
    expect(table.map((row) => row.privilege_type)).toEqual(["SELECT"]);
    const columns = await sql`
      select privilege_type, array_agg(column_name::text order by column_name) as columns from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'item_content' and grantee = 'service_role' and privilege_type in ('INSERT', 'UPDATE')
      group by privilege_type order by 1`;
    // USE-137: the AI's sealed columns and the item's words. No readable
    // column is left to grant (USE-143).
    const AI_COLUMNS = ["extracted_text_sealed", "head_words", "item_type_sealed", "model", "summary_sealed", "tags_sealed", "text_words", "title_sealed", "words_version"];
    expect(columns.map((row) => ({ ...row, columns: [...row.columns].sort() }))).toEqual([
      { privilege_type: "INSERT", columns: [...AI_COLUMNS, "item_id", "user_id"].sort() },
      { privilege_type: "UPDATE", columns: AI_COLUMNS },
    ]);
  });

  it("lets signed-in users choose an item's sealed columns when saving it, and change none of them afterwards (USE-85, USE-143)", async () => {
    // The "don't analyze" mark changes after saving only through analyze_item
    // and the setting's trigger (threat 188). Table-level SELECT can show up
    // per column, so only INSERT and UPDATE are pinned here.
    const columns = await sql`
      select privilege_type, array_agg(column_name::text order by column_name) as columns from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'items' and grantee = 'authenticated' and privilege_type in ('INSERT', 'UPDATE')
      group by privilege_type order by 1`;
    // The readable note was the one column a user could change; it went with
    // USE-143, and its grant with it.
    expect(columns.map((row) => ({ ...row }))).toEqual([
      { privilege_type: "INSERT", columns: ["file_path", "id", "import_id", "kind", "own_words", "shared_title_sealed", "skip_ai", "source_url_sealed", "user_note_sealed", "words_version"] },
    ]);
    const tables = await sql`
      select privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'items' and grantee = 'authenticated' order by 1`;
    expect(tables.map((row) => row.privilege_type)).toEqual(["SELECT"]);
    const [mark] = await sql`
      select has_column_privilege('authenticated', 'public.items', 'skip_ai', 'UPDATE') as update,
             has_column_privilege('authenticated', 'public.items', 'skip_ai', 'INSERT') as insert`;
    expect({ ...mark }).toEqual({ update: false, insert: true });
    // Why an item couldn't be read is written by fail_job and cleared by
    // retry_item, never by the owner (USE-207, threat 268). They read it.
    const [failure] = await sql`
      select has_column_privilege('authenticated', 'public.items', 'read_failure', 'UPDATE') as update,
             has_column_privilege('authenticated', 'public.items', 'read_failure', 'INSERT') as insert,
             has_column_privilege('authenticated', 'public.items', 'read_failure', 'SELECT') as select,
             has_column_privilege('anon', 'public.items', 'read_failure', 'SELECT') as anon`;
    expect({ ...failure }).toEqual({ update: false, insert: false, select: true, anon: false });
    // The title a sharing app sent with a link is chosen once, when the link
    // is saved, and deleted only by the reading that replaces it (USE-209,
    // threat 273): never changed through the API.
    const [shared] = await sql`
      select has_column_privilege('authenticated', 'public.items', 'shared_title_sealed', 'UPDATE') as update,
             has_column_privilege('authenticated', 'public.items', 'shared_title_sealed', 'INSERT') as insert,
             has_column_privilege('authenticated', 'public.items', 'shared_title_sealed', 'SELECT') as select,
             has_column_privilege('anon', 'public.items', 'shared_title_sealed', 'SELECT') as anon,
             has_column_privilege('service_role', 'public.items', 'shared_title_sealed', 'UPDATE') as service_update`;
    expect({ ...shared }).toEqual({ update: false, insert: true, select: true, anon: false, service_update: true });
  });

  // USE-136, decision 125; USE-143. The column grants pinned above say who
  // writes which: the worker's key the AI's, and no API role the others
  // (USE-137).
  it("keeps every content value in a sealed bytea column with no default, held to its shape, and no readable twin (USE-143)", async () => {
    const SIZES: Record<string, Record<string, number>> = {
      item_content: { extracted_text: 800029, item_type: 229, owner_tags_added: 1690, owner_tags_removed: 9750, owner_title: 829, summary: 16029, tags: 4890, title: 2029 },
      // USE-209: 200 characters of at most four bytes, sealed: 800 + 29.
      items: { final_url: 2077, shared_title: 829, source_url: 8221, user_note: 40029 },
    };
    const columns = await sql`
      select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and table_name in ('items', 'item_content') and column_name like '%\\_sealed' order by 1, 2`;
    expect(columns.map((row) => ({ ...row }))).toEqual(
      Object.entries(SIZES).flatMap(([table, sizes]) =>
        Object.keys(sizes).map((column) => ({ table_name: table, column_name: `${column}_sealed`, data_type: "bytea", is_nullable: "YES", column_default: null })),
      ),
    );
    // Only a link has an address it led to or a title its sharing app sent.
    const shape = (column: string, most: number) =>
      column === "final_url" || column === "shared_title"
        ? `CHECK (((${column}_sealed IS NULL) OR ((kind = 'link'::text) AND ((octet_length(${column}_sealed) >= 29) AND (octet_length(${column}_sealed) <= ${most})) AND (SUBSTRING(${column}_sealed FROM 1 FOR 1) = '\\x01'::bytea))))`
        : `CHECK (((${column}_sealed IS NULL) OR (((octet_length(${column}_sealed) >= 29) AND (octet_length(${column}_sealed) <= ${most})) AND (SUBSTRING(${column}_sealed FROM 1 FOR 1) = '\\x01'::bytea))))`;
    const checks = await sql`
      select conrelid::regclass::text as table_name, conname, pg_get_constraintdef(oid) as definition from pg_constraint
      where contype = 'c' and conrelid in ('public.items'::regclass, 'public.item_content'::regclass) and (conname like '%\\_sealed\\_shape' or conname like '%\\_one\\_form')
      order by 1, 2`;
    // The one-form checks went with the readable columns.
    expect(checks.map((row) => ({ ...row }))).toEqual(
      Object.entries(SIZES).flatMap(([table, sizes]) =>
        Object.entries(sizes)
          .map(([column, most]) => ({ table_name: table, conname: `${table}_${column}_sealed_shape`, definition: shape(column, most) }))
          .sort((one, two) => (one.conname < two.conname ? -1 : 1)),
      ),
    );
    expect(checks).toHaveLength(12);
    // Made again on the sealed columns: dropping a readable one would have
    // dropped it without a word, and a link or a note could hold nothing.
    const [payload] = await sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'public.items'::regclass and conname = 'items_kind_has_payload'`;
    expect(payload.definition).toBe(
      "CHECK ((((kind = 'link'::text) AND (source_url_sealed IS NOT NULL)) OR ((kind = 'image'::text) AND (file_path IS NOT NULL)) OR ((kind = 'note'::text) AND (user_note_sealed IS NOT NULL))))",
    );
  });

  // small_file_path (USE-115) is a name the database makes from the item's own
  // ids, like file_path: never content, and its check holds it to that.
  // items.read_failure (USE-207) is not content: like status, it is one of a
  // few fixed words chosen by Tuckaway's code, and holds nothing the person
  // saved and nothing a site sent (rule 8). The next test holds it to them.
  it("has no text, text list or tsvector column on items, item_content or item_embeddings but kind, status, read_failure, file_path, small_file_path and model (USE-143, USE-207)", async () => {
    const columns = await sql`
      select table_name || '.' || column_name as name from information_schema.columns
       where table_schema = 'public' and table_name in ('items', 'item_content', 'item_embeddings')
         and (data_type in ('text', 'character varying', 'character', 'tsvector', 'json', 'jsonb') or (data_type = 'ARRAY' and udt_name not in ('_int4')))
       order by 1`;
    expect(columns.map((row) => row.name)).toEqual(["item_content.model", "item_embeddings.model", "items.file_path", "items.kind", "items.read_failure", "items.small_file_path", "items.status"]);
    // The positive side: the sealed columns are there to be found by the same read.
    const [{ count }] = await sql`
      select count(*)::int as count from information_schema.columns
       where table_schema = 'public' and table_name in ('items', 'item_content') and data_type = 'bytea'`;
    expect(count).toBe(12);
  });

  it("holds why an item couldn't be read to six fixed words, on a failed item only, with no default (USE-207, threat 268)", async () => {
    const [column] = await sql`
      select data_type, is_nullable, column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'items' and column_name = 'read_failure'`;
    expect({ ...column }).toEqual({ data_type: "text", is_nullable: "YES", column_default: null });
    const checks = await sql`
      select conname, pg_get_constraintdef(oid) as definition from pg_constraint
       where conrelid = 'public.items'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%read_failure%' order by 1`;
    expect(checks.map((row) => ({ ...row }))).toEqual([
      {
        conname: "items_read_failure_known",
        definition: "CHECK ((read_failure = ANY (ARRAY['refused'::text, 'gone'::text, 'unsupported'::text, 'not_allowed'::text, 'missing'::text, 'unreachable'::text])))",
      },
      { conname: "items_read_failure_only_failed", definition: "CHECK (((read_failure IS NULL) OR (status = 'failed'::text)))" },
    ]);
  });

  it("moves item_content's updated_at on a new description, the model included, and on nothing the owner changes (decision 126, USE-143)", async () => {
    const [trigger] = await sql`
      select pg_get_triggerdef(t.oid) as definition from pg_trigger t
       where t.tgrelid = 'public.item_content'::regclass and t.tgname = 'item_content_touch_updated_at'`;
    expect(trigger.definition).toBe(
      "CREATE TRIGGER item_content_touch_updated_at BEFORE UPDATE OF title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, model ON public.item_content FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at()",
    );
  });

  it("holds an item's small copy's name to the two its own ids make, on an image with an original, found by an index of its own (USE-115)", async () => {
    const [shape] = await sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'public.items'::regclass and conname = 'items_small_file_path_shape'`;
    expect(shape.definition).toBe(
      "CHECK (((small_file_path IS NULL) OR ((kind = 'image'::text) AND (file_path IS NOT NULL) AND ((small_file_path = ((((user_id)::text || '/'::text) || (id)::text) || '.small.jpg'::text)) OR (small_file_path = ((((user_id)::text || '/'::text) || (id)::text) || '.small.webp'::text))))))",
    );
    const [index] = await sql`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'items_user_small_file_idx'`;
    expect(index.indexdef).toBe("CREATE INDEX items_user_small_file_idx ON public.items USING btree (user_id, small_file_path) WHERE (small_file_path IS NOT NULL)");
    // No role writes it but attach_small_image.
    const [grants] = await sql`
      select has_column_privilege('authenticated', 'public.items', 'small_file_path', 'insert') as insert,
             has_column_privilege('authenticated', 'public.items', 'small_file_path', 'update') as update,
             has_column_privilege('authenticated', 'public.items', 'small_file_path', 'select') as select`;
    expect({ ...grants }).toEqual({ insert: false, update: false, select: true });
  });

  it("moves an item's updated_at on every change but the small copy's name (USE-115)", async () => {
    const [trigger] = await sql`
      select pg_get_triggerdef(t.oid) as definition from pg_trigger t
       where t.tgrelid = 'public.items'::regclass and t.tgname = 'items_touch_updated_at'`;
    expect(trigger.definition).toBe(
      "CREATE TRIGGER items_touch_updated_at BEFORE UPDATE ON public.items FOR EACH ROW WHEN ((NOT (old.small_file_path IS DISTINCT FROM new.small_file_path))) EXECUTE FUNCTION private.touch_updated_at()",
    );
  });

  it("keeps the small copies' sent bytes on the image count with their own cycle, both or neither, and the day's with sent_day (USE-115)", async () => {
    const checks = await sql`
      select pg_get_constraintdef(oid) as definition from pg_constraint
       where conrelid = 'private.request_counts'::regclass
         and (pg_get_constraintdef(oid) like '%month_sent%' or pg_get_constraintdef(oid) like '%sent_day_small%')
       order by pg_get_constraintdef(oid) collate "C"`;
    expect(checks.map((row) => row.definition)).toEqual([
      "CHECK (((month_sent_start IS NULL) = (month_sent_bytes IS NULL)))",
      "CHECK (((sent_day IS NULL) = (sent_day_small_bytes IS NULL)))",
      "CHECK ((month_sent_bytes >= 0))",
      "CHECK ((sent_day_small_bytes >= 0))",
    ]);
    const columns = await sql`
      select column_name, data_type, is_nullable from information_schema.columns
       where table_schema = 'private' and table_name = 'request_counts' and (column_name like 'month_sent%' or column_name = 'sent_day_small_bytes')
       order by 1`;
    expect(columns.map((row) => ({ ...row }))).toEqual([
      { column_name: "month_sent_bytes", data_type: "bigint", is_nullable: "YES" },
      { column_name: "month_sent_start", data_type: "date", is_nullable: "YES" },
      { column_name: "sent_day_small_bytes", data_type: "integer", is_nullable: "YES" },
    ]);
  });

  it("lets the items bucket take only the sealed label (USE-143, threat 217)", async () => {
    const [bucket] = await sql`select allowed_mime_types from storage.buckets where id = 'items'`;
    expect(bucket.allowed_mime_types).toEqual(["application/octet-stream"]);
  });

  it("names no dropped column, word index or search function in any function of public or private (USE-143)", async () => {
    // Postgres does not track what a function's body names, so a function
    // that still read a dropped column would fail only when called.
    const functions = await sql`
      select n.nspname || '.' || p.proname as name, pg_get_function_result(p.oid) as result,
             regexp_replace(p.prosrc, '--[^\n]*', '', 'g') as source
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.prokind = 'f'
       order by 1`;
    expect(functions.length).toBeGreaterThan(40);
    const DROPPED = ["source_url", "final_url", "user_note", "owner_title", "owner_tags_added", "owner_tags_removed", "extracted_text", "item_type", "ai_title", "search_text", "search_items", "search_words", "tags_to_text", "effective_tags", "is_plain_title", "are_owner_tags", "are_removed_tags", "is_owner_tag"];
    const named = new RegExp(`(?<![\\w])(${DROPPED.join("|")})(?!\\w)`);
    // Generic names are looked for where a column is named: after a table's
    // alias, or set in an update. `q.title` in search_sealed_items is the
    // name of one of its own terms' fields, not a column.
    const column = /(?<![\w])(?!q\.)\w+\.(title|summary|tags)(?!\w)|\bset\s+(title|summary|tags)\s*=/;
    const offending = functions.filter(({ source, result }) => named.test(source) || named.test(result ?? "") || column.test(source)).map(({ name }) => name);
    expect(offending).toEqual([]);
    // The check reads the bodies it says it reads: one function that names a sealed column.
    expect(functions.some(({ source }) => /\buser_note_sealed\b/.test(source))).toBe(true);
  });

  // USE-209 added why a link couldn't be read and the title its sharing app
  // sent, so the app opens that title only when it shows it.
  it("has search_sealed_items return the sealed values only (USE-143, USE-209)", async () => {
    const [row] = await sql`
      select pg_get_function_result(p.oid) as result from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'search_sealed_items'`;
    expect(row.result).toBe(
      "TABLE(id uuid, kind text, status text, skip_ai boolean, created_at timestamp with time zone, file_path text, small_file_path text, matched text[], " +
        "source_url_sealed bytea, user_note_sealed bytea, owner_title_sealed bytea, title_sealed bytea, read_failure text, shared_title_sealed bytea)",
    );
  });

  // USE-209 dropped and made search_sealed_items again, to return two more
  // columns. A function made again starts from the default grants and no
  // comment, so the migration gives back exactly what it had: run by the
  // caller's rights, with its search path empty, callable by signed-in users
  // only, and no comment.
  it("gives search_sealed_items back exactly its grants, rights, settings and comment (USE-209)", async () => {
    const [row] = await sql`
      select p.proacl::text as acl, p.prosecdef as definer, p.provolatile::text as volatility, p.proconfig as config,
             obj_description(p.oid, 'pg_proc') as comment,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'search_sealed_items'`;
    expect({ ...row }).toEqual({
      acl: "{postgres=X/postgres,authenticated=X/postgres}",
      definer: false,
      volatility: "s",
      config: ['search_path=""'],
      comment: null,
      anon: false,
      service_role: false,
      authenticated: true,
    });
    // complete_enrich_job was made again with create or replace, which keeps them: the worker's only.
    const [complete] = await sql`
      select p.proacl::text as acl, p.prosecdef as definer, p.proconfig as config, obj_description(p.oid, 'pg_proc') as comment
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'complete_enrich_job'`;
    expect({ ...complete }).toEqual({ acl: "{postgres=X/postgres,service_role=X/postgres}", definer: false, config: ['search_path=""'], comment: null });
  });

  it("keeps word fingerprints as bounded lists of numbers with the version that made them, and compares them with intarray (USE-138)", async () => {
    const columns = await sql`
      select table_name, column_name, udt_name, is_nullable, column_default from information_schema.columns
      where table_schema = 'public' and table_name in ('items', 'item_content') and column_name like '%words%' order by 1, 2`;
    const column = (table: string, name: string, type: string) => ({ table_name: table, column_name: name, udt_name: type, is_nullable: "YES", column_default: null });
    expect(columns.map((row) => ({ ...row }))).toEqual([
      column("item_content", "head_words", "_int4"),
      column("item_content", "text_words", "_int4"),
      column("item_content", "words_version", "int2"),
      column("items", "own_words", "_int4"),
      column("items", "words_version", "int2"),
    ]);
    const bounded = (name: string, most: number) => `CHECK (((${name} IS NULL) OR ((cardinality(${name}) <= ${most}) AND (array_position(${name}, NULL::integer) IS NULL))))`;
    const checks = await sql`
      select conname, pg_get_constraintdef(oid) as definition from pg_constraint
      where contype = 'c' and conrelid in ('public.items'::regclass, 'public.item_content'::regclass) and conname like '%\_words\_%' order by 1`;
    expect(checks.map((row) => [row.conname, row.definition])).toEqual([
      ["item_content_head_words_bounded", bounded("head_words", 8192)],
      ["item_content_text_words_bounded", bounded("text_words", 16384)],
      ["item_content_words_have_version", "CHECK ((((head_words IS NULL) AND (text_words IS NULL)) = (words_version IS NULL)))"],
      ["items_own_words_bounded", bounded("own_words", 8192)],
      ["items_words_have_version", "CHECK (((own_words IS NULL) = (words_version IS NULL)))"],
    ]);
    const [extension] = await sql`
      select n.nspname as schema from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'intarray'`;
    expect(extension?.schema).toBe("extensions");
  });

  it("only has permissive policies that compare user_id with the signed-in user", async () => {
    const policies = await sql`
      select tablename, policyname, roles::text[] as roles, coalesce(qual, with_check) as rule
      from pg_policies where schemaname = 'public' and permissive = 'PERMISSIVE'`;
    expect(policies.length).toBeGreaterThan(0);
    for (const policy of policies) {
      expect(policy.roles, policy.policyname).toEqual(["authenticated"]);
      expect(policy.rule, policy.policyname).toMatch(/auth\.uid\(\).*= user_id/);
    }
  });

  // USE-49 (and USE-48's session check): a second layer beside the Data API's
  // pre-request, which is a role setting that a restore can lose. Every table
  // a signed-in user can reach in any way carries exactly one restrictive
  // policy asking both rules, for every command; a table nobody signed in can
  // reach has none. A new table that gives signed-in users a privilege fails
  // here until it has its guard.
  it("guards every table a signed-in user can reach with exactly one restrictive policy, and no other table", async () => {
    const tables = await sql`
      select c.relname as table,
             has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
               or has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') as reachable,
             coalesce((select json_agg(json_build_object('name', p.policyname, 'cmd', p.cmd, 'roles', p.roles::text[], 'qual', p.qual, 'with_check', p.with_check) order by p.policyname)
                         from pg_policies p
                        where p.schemaname = 'public' and p.tablename = c.relname and p.permissive = 'RESTRICTIVE'), '[]'::json) as restrictive
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
      order by c.relname`;
    const reachable = tables.filter((row) => row.reachable).map((row) => row.table);
    // Positive case: the tables a signed-in user reads and writes are here.
    // account_keys (USE-134): its own row, read only.
    expect(reachable).toEqual(["account_keys", "capture_tokens", "imports", "item_content", "item_deletions", "item_embeddings", "items", "usage", "user_settings"]);
    const rule = "( SELECT guard.request_allowed() AS request_allowed)";
    for (const row of tables) {
      const expected = row.reachable ? [{ name: `${row.table}_guard`, cmd: "ALL", roles: ["authenticated"], qual: rule, with_check: rule }] : [];
      expect(row.restrictive, row.table).toEqual(expected);
    }
  });
});

// USE-398, decision 240. Every table a signed-in user can add to or change
// through the API counts that write towards the account's pace. A new grant
// fails here until its table has the trigger, and a new function that writes
// for a session until it is sorted below (tests/db/write-pace.test.ts).
describe("the pace of an account's writes (USE-398)", () => {
  const PACE = "EXECUTE FUNCTION private.write_pace()";
  const paceTriggers = async () =>
    (await sql`select t.tgrelid::regclass::text as table, pg_get_triggerdef(t.oid) as definition, t.tgenabled as enabled
                 from pg_trigger t where t.tgname = 'a_write_pace' and not t.tgisinternal order by t.tgrelid::regclass::text collate "C"`).map((row) => ({ ...row }));

  it("counts every way a signed-in user can write to a table themselves, and lets them delete no row", async () => {
    const writable = await sql`
      select c.relname as table,
             has_table_privilege('authenticated', c.oid, 'INSERT') or has_any_column_privilege('authenticated', c.oid, 'INSERT') as insert,
             has_table_privilege('authenticated', c.oid, 'UPDATE') or has_any_column_privilege('authenticated', c.oid, 'UPDATE') as update,
             has_table_privilege('authenticated', c.oid, 'DELETE') as delete,
             exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'a_write_pace' and t.tgenabled = 'O' and t.tgtype & 7 = 7) as insert_counted,
             exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'a_write_pace' and t.tgenabled = 'O' and t.tgtype & 19 = 19) as update_counted
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')
       order by c.relname`;
    for (const row of writable) {
      if (row.insert) expect(row.insert_counted, `insert on ${row.table}`).toBe(true);
      if (row.update) expect(row.update_counted, `update on ${row.table}`).toBe(true);
    }
    expect(writable.filter((row) => row.delete).map((row) => row.table)).toEqual([]);
    const deletes = await sql`select tablename, policyname from pg_policies where schemaname = 'public' and cmd = 'DELETE'`;
    expect(deletes).toHaveLength(0);
    // Positive case: the tables a signed-in user writes are found.
    expect(writable.filter((row) => row.insert || row.update).map((row) => [row.table, row.insert, row.update])).toEqual([
      ["capture_tokens", false, true],
      ["imports", true, false],
      ["items", true, false],
      ["user_settings", true, true],
    ]);
  });

  it("has exactly the reviewed triggers, each on, and each the first of its table's", async () => {
    expect(await paceTriggers()).toEqual([
      { table: "account_keys", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT ON public.account_keys FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "auth.mfa_factors", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT ON auth.mfa_factors FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "capture_tokens", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT OR UPDATE ON public.capture_tokens FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "imports", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT ON public.imports FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "item_content", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT ON public.item_content FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "items", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT ON public.items FOR EACH ROW ${PACE}`, enabled: "O" },
      { table: "user_settings", definition: `CREATE TRIGGER a_write_pace BEFORE INSERT OR UPDATE ON public.user_settings FOR EACH ROW WHEN ((CURRENT_USER = 'authenticated'::name)) ${PACE}`, enabled: "O" },
    ]);
    // Triggers of one kind run in the order of their names.
    const earlier = await sql`
      select c.relname as table, t.tgname as name
        from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'auth') and not t.tgisinternal and t.tgtype & 3 = 3 and t.tgname collate "C" < 'a_write_pace'
         and exists (select 1 from pg_trigger p where p.tgrelid = c.oid and p.tgname = 'a_write_pace')`;
    expect(earlier).toHaveLength(0);
  });

  it("has one database API: GraphQL is off", async () => {
    expect(await sql`select 1 from pg_extension where extname = 'pg_graphql'`).toHaveLength(0);
  });

  it("knows of every function a session can call that writes: two write what the caller sends, and are counted; the others write a few short values", async () => {
    const functions = await sql`
      select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.provolatile = 'v' and has_function_privilege('authenticated', p.oid, 'execute') order by 1`;
    // correct_item through item_content's trigger, create_account_key through its own table's.
    const COUNTED = ["correct_item", "create_account_key"];
    const SHORT = ["analyze_item", "attach_small_image", "check_import", "delete_item", "delete_own_account", "record_export_images", "record_search_embedding", "retry_item", "take_image_file", "take_image_request", "take_image_units", "take_request", "take_small_image_file"];
    expect(functions.map((row) => row.name)).toEqual([...COUNTED, ...SHORT].sort());
  });

  it("has a counter of its own for every account the limit allows, and keeps the counters and their functions from every API role", async () => {
    const [limits] = await sql`select l.accounts_max from private.account_limits() l`;
    const sequences = await sql`
      select c.relname as name,
             (select coalesce(array_agg(r.rolname::text), '{}') from pg_roles r
               where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin', 'supabase_storage_admin')
                 and has_sequence_privilege(r.rolname, c.oid, 'SELECT, USAGE, UPDATE')) as reach
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'private' and c.relkind = 'S' and c.relname like 'write\\_pace\\_%'`;
    expect(sequences.map((row) => row.name).sort()).toEqual(Array.from({ length: 128 }, (_, i) => `write_pace_${i}`).sort());
    expect(sequences.flatMap((row) => row.reach)).toEqual([]);
    // The last one is shared, by those who find all the others in use.
    expect(limits.accounts_max).toBeGreaterThan(0);
    expect(limits.accounts_max).toBeLessThan(sequences.length - 1);

    const callers = await sql`
      select p.oid::regprocedure::text as function,
             (select coalesce(array_agg(r.rolname::text), '{}') from pg_roles r
               where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin', 'supabase_storage_admin') and has_function_privilege(r.rolname, p.oid, 'execute')) as reach
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like '%write\\_pace%' order by p.oid::regprocedure::text collate "C"`;
    expect(callers.map((row) => ({ ...row }))).toEqual([
      { function: "private.take_write_pace(uuid,bigint,integer,integer)", reach: [] },
      { function: "private.write_pace()", reach: ["supabase_auth_admin"] },
      { function: "private.write_pace_counter(uuid,bigint)", reach: [] },
      { function: "write_pace_wait()", reach: ["authenticated"] },
    ]);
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
    { name: "analyze_item", arguments: "p_item_id uuid", definer: true },
    // USE-115: records the caller's own item's small copy, once its file is checked (tests/db/small-images.test.ts).
    { name: "attach_small_image", arguments: "p_item_id uuid, p_extension text", definer: true },
    { name: "check_import", arguments: "p_import_id uuid", definer: true },
    { name: "correct_item", arguments: "p_item_id uuid, p_owner_title_sealed bytea, p_owner_tags_added_sealed bytea, p_owner_tags_removed_sealed bytea, p_head_words integer[], p_words_version smallint, p_expected_updated_at timestamp with time zone, p_expected_owner_changed_at timestamp with time zone", definer: true },
    // USE-134: the account's own content key, made once, for auth.uid() only (tests/db/account-keys.test.ts).
    { name: "create_account_key", arguments: "p_kek_id text, p_wrapped bytea", definer: true },
    // USE-166: the caller's own image allowance, for auth.uid() only (tests/db/data-budget.test.ts).
    { name: "data_budget_for_me", arguments: "", definer: true },
    { name: "delete_item", arguments: "p_item_id uuid", definer: true },
    // USE-105: deletes the caller's own account, after an email code from the last 10 minutes (tests/db/delete-account.test.ts).
    { name: "delete_own_account", arguments: "", definer: true },
    { name: "import_backlog", arguments: "", definer: false },
    { name: "my_limits", arguments: "", definer: true },
    // USE-110: whether the caller is the review account, for auth.uid() only (tests/db/review-account.test.ts).
    { name: "my_review_account", arguments: "", definer: true },
    { name: "record_export_images", arguments: "p_count integer, p_cap integer", definer: true },
    { name: "record_search_embedding", arguments: "p_tokens integer", definer: true },
    { name: "retry_item", arguments: "p_item_id uuid", definer: true },
    // USE-138: search by word fingerprints, the caller's own rows only (tests/db/search-fingerprints.test.ts).
    // USE-211: it runs only SQL written in advance ("the functions that receive the search words", below).
    { name: "search_sealed_items", arguments: "p_title integer[], p_about integer[], p_text integer[], p_note integer[], p_link integer[], p_embedding double precision[], p_embedding_model text, p_min_similarity double precision, p_strong_similarity double precision, p_limit integer", definer: false },
    { name: "session_state", arguments: "", definer: false },
    // USE-183: the image route's count of one of the caller's own files, before storage is asked for it, for auth.uid() only (tests/db/image-file-count.test.ts).
    { name: "take_image_file", arguments: "p_item_id uuid, p_if_none_match text, p_per_minute integer, p_per_day integer, OUT outcome text, OUT retry_after_seconds integer, OUT budget_resets_at timestamp with time zone, OUT file_bytes integer, OUT etag text", definer: true },
    // USE-130: the image route's count, in units, for auth.uid() only (tests/db/image-route.test.ts).
    { name: "take_image_request", arguments: "p_units integer, p_per_minute integer, p_per_day integer, OUT allowed boolean, OUT retry_after_seconds integer", definer: true },
    // USE-166: the image route's count since then, rate and sent units, for auth.uid() only (tests/db/data-budget.test.ts).
    { name: "take_image_units", arguments: "p_units integer, p_sent_units integer, p_per_minute integer, p_per_day integer, OUT allowed boolean, OUT retry_after_seconds integer, OUT budget_resets_at timestamp with time zone", definer: true },
    { name: "take_request", arguments: "p_kind text, p_per_minute integer, p_per_day integer, OUT allowed boolean, OUT retry_after_seconds integer", definer: true },
    // USE-115: the image route's count of the caller's own small copy, by its stored length, before storage is asked for it, for auth.uid() only (tests/db/small-image-count.test.ts, tests/db/data-budget.test.ts).
    { name: "take_small_image_file", arguments: "p_item_id uuid, p_if_none_match text, OUT outcome text, OUT retry_after_seconds integer, OUT budget_resets_at timestamp with time zone, OUT file_bytes integer, OUT etag text", definer: true },
    // USE-398: how long the caller's own account waits before it may write again, for auth.uid() only (tests/db/write-pace.test.ts).
    { name: "write_pace_wait", arguments: "", definer: true },
  ];
  // The uuid parameters a user may pass: an item id and an import id, each
  // checked against auth.uid() inside its function (tests/db/retry.test.ts,
  // tests/db/imports.test.ts, tests/db/delete.test.ts, tests/db/correct.test.ts,
  // tests/db/analyze.test.ts, tests/db/image-file-count.test.ts,
  // tests/db/small-images.test.ts, tests/db/small-image-count.test.ts).
  // Never a user.
  const UUID_PARAMETERS: Record<string, string[]> = {
    retry_item: ["p_item_id"],
    analyze_item: ["p_item_id"],
    attach_small_image: ["p_item_id"],
    check_import: ["p_import_id"],
    delete_item: ["p_item_id"],
    correct_item: ["p_item_id"],
    take_image_file: ["p_item_id"],
    take_small_image_file: ["p_item_id"],
  };

  it("exposes exactly the reviewed functions to signed-in users", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
      order by p.proname, 2`;
    expect(functions.map((row) => ({ ...row }))).toEqual(API_FUNCTIONS);
  });

  it("names no readable content column in the three functions that store content, so none can write one (USE-137, threat 217)", async () => {
    const functions = await sql`
      select p.proname, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') as source from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('capture_with_token', 'complete_enrich_job', 'correct_item') order by 1`;
    expect(functions.map((row) => row.proname)).toEqual(["capture_with_token", "complete_enrich_job", "correct_item"]);
    for (const { proname, source } of functions) {
      for (const column of ["source_url", "final_url", "user_note", "title", "summary", "item_type", "tags", "extracted_text", "owner_title", "owner_tags_added", "owner_tags_removed"]) {
        expect(source, `${proname} and ${column}`).not.toMatch(new RegExp(`\\b${column}\\b`));
      }
      expect(source, proname).toMatch(/\b(tags|owner_title|user_note)_sealed\b/);
    }
  });

  // USE-209, threat 273: the title a sharing app sent is written only by the
  // signed-in session's insert, deleted only by the reading that replaces it,
  // and read only by search. fail_job, retry_item, analyze_item and
  // delete_item don't name it, so they leave it as it is; no function a
  // session can call changes it.
  it("names a link's shared title in complete_enrich_job and search_sealed_items only (USE-209)", async () => {
    const functions = await sql`
      select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f'
         and regexp_replace(p.prosrc, '--[^\n]*', '', 'g') ~ 'shared_title'
       order by 1`;
    expect(functions.map((row) => row.name)).toEqual(["public.complete_enrich_job", "public.search_sealed_items"]);
  });

  // USE-203 (20261221200000) made check_capacity choose the old sign-in
  // email rows once, in an array, so no plan removes more than 1,000 a run.
  // USE-115 replaces check_capacity again, for its egress sum alone, from
  // that copy: a replacement made from an older copy would quietly undo the
  // fix, and fails here (arch110, USE-115).
  it("keeps USE-203's one choice of old sign-in email rows in check_capacity", async () => {
    const [row] = await sql`select regexp_replace(prosrc, '--[^\n]*', '', 'g') as source from pg_proc where oid = 'public.check_capacity(integer, bigint, bigint, bigint, integer)'::regprocedure`;
    expect(row.source).toContain("= any (array(");
    expect(row.source).not.toMatch(/\bctid\s+in\s*\(/);
    // And the egress sum is USE-115's, with the small copies' real bytes.
    expect(row.source).toContain("private.capacity_served(v_cycle)");
  });

  // USE-106: sign_up_state, the one function a signed-out visitor may call.
  // It answers open, full or closed, never a number, and nothing about any
  // address (tests/db/sign-up.test.ts). USE-104 added full_hour, full_day
  // and full_month, still words (tests/db/sign-in-emails.test.ts).
  it("exposes exactly sign_up_state to signed-out visitors, and nothing to everyone", async () => {
    const functions = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and (has_function_privilege('anon', p.oid, 'execute')
          -- a grant to PUBLIC, which every role inherits
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'))`;
    expect(functions.map((row) => row.proname)).toEqual(["sign_up_state"]);
    const [state] = await sql`
      select pg_get_function_identity_arguments(p.oid) as arguments, pg_get_function_result(p.oid) as result, p.prosecdef as definer,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated, has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'sign_up_state'`;
    expect({ ...state }).toEqual({ arguments: "", result: "text", definer: true, authenticated: false, service_role: false, everyone: false });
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
    // USE-142: the rewrap lane's three, one account at a time (tests/db/rewrap.test.ts).
    "account_key_for_rewrap",
    "account_keys_to_rewrap",
    "ai_admit_job",
    "ai_budget_for_job",
    "ai_check_app",
    // USE-47: the backup's record of what it stored, one account a call
    // (tests/db/backup.test.ts).
    "backup_objects_of",
    "backup_record",
    "capture_id_deleted",
    "capture_token_limits",
    "capture_token_space",
    "capture_with_token",
    // USE-108: the scheduled run's capacity check, tied to no account and
    // answering four numbers (tests/db/capacity.test.ts). Since USE-99 it
    // also removes sign-in email records over 40 days old
    // (tests/db/sign-in-emails.test.ts).
    "check_capacity",
    "claim_embed_jobs",
    "claim_image_cleanups",
    "claim_jobs",
    "cleanup_account_key",
    "complete_enrich_job",
    // USE-47: the backup's reads, for the egress estimate, one account a call
    // (tests/db/backup.test.ts).
    "count_backup_read",
    // USE-108: the worker's file reads, for the egress estimate, one account
    // a call (tests/db/capacity.test.ts).
    "count_file_read",
    "create_capture_token",
    "fail_job",
    // USE-166: whether the read's own account is at its image allowance (tests/db/data-budget.test.ts).
    "file_read_budget",
    "finish_embed_job",
    "finish_image_cleanup",
    "job_account_key",
    "list_orphan_files",
    "orphan_file_owners",
    "record_ai_credit",
    "record_ai_quota",
    "release_job",
    // USE-106: the sign-up module's address check, and the scheduled run's
    // removal of sign-ups nobody claimed (tests/db/sign-up.test.ts).
    "remove_unclaimed_sign_up",
    // USE-110: the review sign-in module's check and count, for the marked
    // account only (tests/db/review-account.test.ts).
    "review_sign_in",
    "rewrap_account_key",
    "sign_up_address_taken",
    "token_account_key",
    "unclaimed_sign_ups",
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
  // refusing a password or a phone number (USE-29, threat 12). It runs as the
  // sign-in service only (tests/db/no-password.test.ts). The trigger that
  // reopened the interval between codes (USE-31) was dropped in USE-119, when
  // that interval became a minute (tests/db/sign-in-codes.test.ts). USE-106
  // added the cap on accounts, checked at a sign-up's first sign-in
  // (tests/db/sign-up.test.ts). USE-104 added the count of sign-in emails
  // (tests/db/sign-in-emails.test.ts). USE-395 bounds the details an account
  // keeps about itself there (tests/db/account-bounds.test.ts).
  it("has exactly the reviewed triggers on the sign-in service's accounts", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      { name: "account_details_bounded", function: "private.account_details_bounded()" },
      { name: "count_sign_in_email", function: "private.count_sign_in_email()" },
      { name: "refuse_account_password", function: "private.refuse_account_password()" },
      { name: "sign_up_claim", function: "private.sign_up_claim()" },
    ]);
  });

  // USE-106: the cap is checked at a sign-up's first sign-in, and only
  // there. Its `when` is what keeps it to that (tests/db/sign-up.test.ts).
  it("checks the cap only at a sign-up's first sign-in", async () => {
    const [row] = await sql`
      select pg_get_triggerdef(t.oid) as definition from pg_trigger t
      where t.tgrelid = 'auth.users'::regclass and t.tgname = 'sign_up_claim'`;
    expect(row.definition).toBe(
      "CREATE TRIGGER sign_up_claim BEFORE UPDATE OF last_sign_in_at ON auth.users FOR EACH ROW WHEN (((old.last_sign_in_at IS NULL) AND (new.last_sign_in_at IS NOT NULL) AND COALESCE((old.raw_user_meta_data ? 'tuckaway_sign_up'::text), false))) EXECUTE FUNCTION private.sign_up_claim()",
    );
  });

  // USE-104: one row per email sent, from the sign-in service's own sent
  // columns, never confirmation_sent_at, which an invitation that is never
  // sent stamps too (threat 37, decision 138).
  it("counts sign-in emails only from the code, change-of-address and reauthentication columns", async () => {
    const [row] = await sql`
      select pg_get_triggerdef(t.oid) as definition from pg_trigger t
      where t.tgrelid = 'auth.users'::regclass and t.tgname = 'count_sign_in_email'`;
    expect(row.definition).toBe(
      "CREATE TRIGGER count_sign_in_email AFTER UPDATE OF recovery_sent_at, email_change_sent_at, reauthentication_sent_at ON auth.users FOR EACH ROW WHEN ((((new.recovery_sent_at IS NOT NULL) AND (new.recovery_sent_at IS DISTINCT FROM old.recovery_sent_at)) OR ((new.email_change_sent_at IS NOT NULL) AND (new.email_change_sent_at IS DISTINCT FROM old.email_change_sent_at)) OR ((new.reauthentication_sent_at IS NOT NULL) AND (new.reauthentication_sent_at IS DISTINCT FROM old.reauthentication_sent_at)))) EXECUTE FUNCTION private.count_sign_in_email()",
    );
    const [source] = await sql`select prosrc from pg_proc where oid = 'private.count_sign_in_email()'::regprocedure`;
    expect(source.prosrc).not.toMatch(/confirmation_sent_at|invited_at/);
  });

  // USE-101: the account's space for files, held where storage records every
  // file it keeps (tests/db/file-limit.test.ts). The storage service's own
  // triggers on the table are its business and not listed. USE-108 counts
  // egress where Supabase sends bytes, never on a write to storage, so no
  // capacity trigger belongs here (QA round 2 on PR #141;
  // tests/db/capacity.test.ts).
  it("has exactly the reviewed trigger of ours on storage's files", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid join pg_namespace n on n.oid = p.pronamespace
      where t.tgrelid = 'storage.objects'::regclass and not t.tgisinternal and n.nspname not in ('storage')
      order by 1`;
    expect(triggers.map((row) => ({ name: row.name, function: row.function }))).toEqual([{ name: "items_file_limit", function: "private.file_limit_check()" }]);
    expect(triggers[0].definition).toContain("BEFORE INSERT OR UPDATE OF metadata, user_metadata, name, bucket_id ON storage.objects FOR EACH ROW WHEN ((new.bucket_id = 'items'::text))");
  });

  // USE-101: no S3 multipart upload into the items bucket, whose parts no limit could count.
  it("has exactly the reviewed trigger of ours on storage's multipart uploads", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid join pg_namespace n on n.oid = p.pronamespace
      where t.tgrelid = 'storage.s3_multipart_uploads'::regclass and not t.tgisinternal and n.nspname not in ('storage')
      order by 1`;
    expect(triggers.map((row) => ({ name: row.name, function: row.function }))).toEqual([{ name: "items_no_multipart", function: "private.refuse_multipart()" }]);
    expect(triggers[0].definition).toContain("BEFORE INSERT OR UPDATE ON storage.s3_multipart_uploads FOR EACH ROW WHEN ((new.bucket_id = 'items'::text))");
  });

  // USE-119: a Google identity only for an address Google is authoritative
  // for, and only on its own account (tests/db/google-identities.test.ts).
  it("has exactly the reviewed trigger on the sign-in service's identities", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.identities'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      { name: "google_identity_allowed", function: "private.google_identity_allowed()" },
    ]);
  });

  // USE-237 (decision 206): a session's renewal takes the account's row
  // first, without waiting, or it would wait for a deletion while it holds
  // its session, which the deletion's cascade then waits for
  // (tests/db/delete-account.test.ts).
  it("has exactly the reviewed trigger on the sign-in service's refresh tokens, for the service only, taking a key share on the account without waiting", async () => {
    const triggers = await sql`
      select t.tgname as name, t.tgenabled::text as enabled, p.oid::regprocedure::text as function, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.refresh_tokens'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      {
        name: "refresh_takes_account_first",
        enabled: "O",
        function: "private.refresh_takes_account_first()",
        definition:
          "CREATE TRIGGER refresh_takes_account_first BEFORE UPDATE OF revoked ON auth.refresh_tokens FOR EACH ROW EXECUTE FUNCTION private.refresh_takes_account_first()",
      },
    ]);

    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.refresh_takes_account_first()'::regprocedure`;
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body).toMatch(/\bif\s+not\s+coalesce\(new\.revoked,\s*false\)\s+then\s+return\s+new;\s+end\s+if;/);
    expect(body).toMatch(/\bfrom\s+auth\.users\s+u\s+where\s+u\.id\s*=\s*new\.user_id::uuid\s+for\s+key\s+share\s+nowait\s*;/);
    expect(body.match(/\bfor\s+(key\s+share|share|no\s+key\s+update|update)\b/g)).toEqual(["for key share"]);

    const runners = await sql`
      select r.rolname as role, has_function_privilege(r.rolname, 'private.refresh_takes_account_first()', 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin') order by 1`;
    expect(runners.map((runner) => ({ ...runner }))).toEqual([
      { role: "anon", allowed: false },
      { role: "authenticated", allowed: false },
      { role: "service_role", allowed: false },
      { role: "supabase_auth_admin", allowed: true },
    ]);
  });

  // USE-49: the app code must follow the email code within 15 minutes, an
  // account has one authenticator, and removing it through the sign-in
  // service needs a code from the last 5 minutes (tests/db/second-step.test.ts).
  // USE-110: the review account can't have one (tests/db/review-account.test.ts).
  // USE-228 and USE-236: confirming and removing an app take the account's
  // row first (tests/db/delete-account.test.ts). USE-398: adding one counts
  // toward the pace of the account's writes (tests/db/write-pace.test.ts).
  it("has exactly the reviewed triggers on the sign-in service's sessions and authenticators, each for the service only", async () => {
    const triggers = await sql`
      select t.tgrelid::regclass::text as "table", t.tgname as name, p.oid::regprocedure::text as function,
             pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid in ('auth.sessions'::regclass, 'auth.mfa_factors'::regclass, 'auth.mfa_challenges'::regclass, 'auth.mfa_amr_claims'::regclass)
        and not t.tgisinternal
      order by 1, 2`;
    expect(triggers.map((row) => ({ table: row.table, name: row.name, function: row.function }))).toEqual([
      { table: "auth.mfa_challenges", name: "confirm_takes_account_first", function: "private.confirm_takes_account_first()" },
      { table: "auth.mfa_factors", name: "a_write_pace", function: "private.write_pace()" },
      { table: "auth.mfa_factors", name: "one_authenticator", function: "private.one_authenticator()" },
      { table: "auth.mfa_factors", name: "removal_needs_code", function: "private.removal_needs_code()" },
      { table: "auth.mfa_factors", name: "removal_takes_account_first", function: "private.removal_takes_account_first()" },
      { table: "auth.mfa_factors", name: "review_account_no_factor", function: "private.review_account_no_factor()" },
      { table: "auth.sessions", name: "second_step_in_time", function: "private.second_step_in_time()" },
    ]);
    const definitions = triggers.map((row) => row.definition as string);
    expect(definitions[0]).toMatch(/BEFORE UPDATE OF verified_at ON auth\.mfa_challenges FOR EACH ROW/);
    expect(definitions[1]).toMatch(/BEFORE INSERT ON auth\.mfa_factors FOR EACH ROW/);
    expect(definitions[2]).toMatch(/BEFORE UPDATE OF status ON auth\.mfa_factors FOR EACH ROW/);
    expect(definitions[3]).toMatch(/BEFORE DELETE ON auth\.mfa_factors FOR EACH ROW/);
    expect(definitions[4]).toMatch(/BEFORE DELETE ON auth\.mfa_factors FOR EACH ROW/);
    expect(definitions[5]).toMatch(/BEFORE INSERT OR UPDATE OF status ON auth\.mfa_factors FOR EACH ROW/);
    expect(definitions[6]).toMatch(/BEFORE UPDATE OF aal ON auth\.sessions FOR EACH ROW/);

    const runners = await sql`
      select f.name, r.rolname, has_function_privilege(r.rolname, f.name::regprocedure, 'execute') as allowed
      from unnest(array['private.second_step_in_time()', 'private.one_authenticator()', 'private.removal_needs_code()', 'private.review_account_no_factor()', 'private.confirm_takes_account_first()', 'private.removal_takes_account_first()', 'private.write_pace()']) as f(name)
      cross join pg_roles r
      where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin')
      order by 1, 2`;
    for (const row of runners) expect(row.allowed, `${row.name} ${row.rolname}`).toBe(row.rolname === "supabase_auth_admin");
    expect(runners).toHaveLength(28);
  });

  // USE-228 (decision 204): the confirmation's lock on the account never
  // waits, or the confirmation would wait for a deletion while it holds the
  // challenge, which the deletion's cascade then waits for.
  it("takes only a key share on the account at a confirmation's challenge, without waiting, with the caller's rights and its pinned search path", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.confirm_takes_account_first()'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body).toMatch(/\bfrom\s+auth\.users\s+u\s+where\s+u\.id\s*=\s*v_user\s+for\s+key\s+share\s+nowait\s*;/);
    expect(body.match(/\bfor\s+(key\s+share|share|no\s+key\s+update|update)\b/g)).toEqual(["for key share"]);
    expect(body).not.toMatch(/\b(insert|delete|raise)\b|\bupdate\s+(auth|public|private)\./);
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
  });

  // USE-236 (decision 211): a removal's lock on the account never waits, or
  // the removal would wait for a deletion while it holds the factor, which the
  // deletion's cascade then waits for. Only a confirmed app's: every setup
  // sweeps all accounts' old unconfirmed apps, and a lock there would let one
  // account's deletion fail another's setup.
  it("takes only a key share on the account at a confirmed app's removal, without waiting, with the caller's rights and its pinned search path", async () => {
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.removal_takes_account_first()'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body).toMatch(/\bif\s+old\.status::text\s*<>\s*'verified'\s+then\s+return\s+old\s*;\s*end\s+if\s*;/);
    expect(body).toMatch(/\bfrom\s+auth\.users\s+u\s+where\s+u\.id\s*=\s*old\.user_id\s+for\s+key\s+share\s+nowait\s*;/);
    expect(body.match(/\bfor\s+(key\s+share|share|no\s+key\s+update|update)\b/g)).toEqual(["for key share"]);
    expect(body.match(/\bnowait\b/g)).toEqual(["nowait"]);
    expect(body).not.toMatch(/\b(insert|delete|raise)\b|\bupdate\s+(auth|public|private)\./);
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
  });

  // USE-246 (decision 217): the backup run's list of the app's triggers on
  // Supabase's own tables, which it reads back at every run, can't fall
  // behind the migrations. Ours there call a function in one of our own
  // schemas, whichever it is; Supabase's own call functions in `auth` or
  // `storage`. Read as the check reads them, with an empty search path.
  const appTriggersOnSupabaseTables = async (tx: postgres.TransactionSql) => {
    await tx`set local search_path = ''`;
    return tx`
      select n.nspname as schema, c.relname as table, t.tgname as name, pg_catalog.pg_get_triggerdef(t.oid) as definition, t.tgenabled::text as enabled
        from pg_catalog.pg_trigger t
        join pg_catalog.pg_class c on c.oid = t.tgrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        join pg_catalog.pg_proc p on p.oid = t.tgfoid
        join pg_catalog.pg_namespace fn on fn.oid = p.pronamespace
       where n.nspname in ('auth', 'storage') and fn.nspname not in ('auth', 'storage') and not t.tgisinternal`;
  };

  it("has exactly the backup run's list of triggers on the sign-in service's and storage's tables, each on", async () => {
    const rows = await sql.begin(appTriggersOnSupabaseTables);
    type Listed = { schema: string; table: string; name: string; definition: string };
    const sorted = (triggers: readonly Listed[]) =>
      triggers.map(({ schema, table, name, definition }) => ({ schema, table, name, definition })).sort((x, y) => (`${x.schema}.${x.table}.${x.name}` < `${y.schema}.${y.table}.${y.name}` ? -1 : 1));
    expect(sorted(rows as unknown as Listed[])).toEqual(sorted(EXPECTED_TRIGGERS));
    expect(rows.filter((row) => row.enabled !== "O").map((row) => row.name)).toEqual([]);
  });

  // USE-246, QA on #217: the list check once read only triggers whose
  // function is in `private` or `public`, so one whose function is in `guard`
  // or `backup` could be added without the list, or the backup run, knowing.
  // Made in one transaction that is rolled back.
  it("finds a trigger of ours on those tables whichever of our schemas its function is in", async () => {
    const ROLLBACK = new Error("roll back");
    const listed = await sql
      .begin(async (tx) => {
        await tx`create function guard.catalog_probe() returns trigger language plpgsql as $$ begin return new; end $$`;
        await tx`create function backup.catalog_probe() returns trigger language plpgsql as $$ begin return new; end $$`;
        await tx`create trigger catalog_probe before insert on auth.mfa_challenges for each row execute function guard.catalog_probe()`;
        await tx`create trigger catalog_probe before insert on storage.s3_multipart_uploads for each row execute function backup.catalog_probe()`;
        const rows = await appTriggersOnSupabaseTables(tx);
        throw Object.assign(ROLLBACK, { names: rows.map((row) => `${row.schema}.${row.table}.${row.name}`) });
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
        return (error as Error & { names: string[] }).names;
      });
    expect(listed).toContain("auth.mfa_challenges.catalog_probe");
    expect(listed).toContain("storage.s3_multipart_uploads.catalog_probe");
    expect(listed).toHaveLength(EXPECTED_TRIGGERS.length + 2);
    const [{ left }] = await sql`select count(*)::int as left from pg_catalog.pg_proc where proname = 'catalog_probe'`;
    expect(left).toBe(0);
  });

  // USE-243 (decision 213): the deletion locks an account's rows in the
  // sign-in service's auth.identities with its owner's rights. That owner
  // must be postgres, whose SELECT and UPDATE there were checked on the
  // hosted project (comment 74f5adf4 on USE-243); the README's note checks
  // them again.
  it("runs the deletion, which locks identities, as postgres, with its owner's rights and a pinned search path", async () => {
    const [row] = await sql`
      select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig::text[] as config
        from pg_proc p
       where p.oid = 'private.delete_account_now(uuid)'::regprocedure`;
    expect({ ...row }).toEqual({ owner: "postgres", definer: true, config: ['search_path=""'] });
    const [grants] = await sql`
      select has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read, has_table_privilege('postgres', 'auth.identities', 'UPDATE') as can_lock`;
    expect({ ...grants }).toEqual({ can_read: true, can_lock: true });
  });

  // USE-245 (decision 213): the scheduled removal of sign-ups nobody claimed
  // locks a sign-up's rows in auth.identities with its owner's rights too,
  // so that owner must be postgres as well, with the grants above.
  it("runs the removal of sign-ups nobody claimed, which locks identities, as postgres, with its owner's rights and a pinned search path", async () => {
    const [row] = await sql`
      select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig::text[] as config
        from pg_proc p
       where p.oid = 'public.remove_unclaimed_sign_up(uuid)'::regprocedure`;
    expect({ ...row }).toEqual({ owner: "postgres", definer: true, config: ['search_path=""'] });
  });

  // USE-242 (decision 208): a sign-in in progress may get an account only
  // while that account exists (tests/db/flow-state-guard.test.ts). No column
  // list and no `when`, or Postgres would refuse the sign-in service's own
  // migrations a change of the column's type; the column read through
  // to_jsonb, so a renamed or dropped one lets every row through; and only
  // the lock a foreign key's check takes.
  it("has exactly the reviewed trigger on the sign-in service's sign-ins in progress, which fails open and takes only a foreign key's lock, for the service only", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.flow_state'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      {
        name: "flow_state_account_exists",
        function: "private.flow_state_account_exists()",
        definition: "CREATE TRIGGER flow_state_account_exists BEFORE INSERT OR UPDATE ON auth.flow_state FOR EACH ROW EXECUTE FUNCTION private.flow_state_account_exists()",
      },
    ]);
    const [row] = await sql`select prosrc as body, prosecdef as definer, proconfig::text[] as config from pg_proc where oid = 'private.flow_state_account_exists()'::regprocedure`;
    const body = (row.body as string).replace(/--[^\n]*/g, "");
    expect(body).toMatch(/\bv_user\s+text\s*:=\s*pg_catalog\.to_jsonb\(new\)\s*->>\s*'user_id'\s*;/);
    expect(body).not.toMatch(/\b(new|old)\.user_id\b/);
    expect(body).toMatch(/\bfrom\s+auth\.users\s+u\s+where\s+u\.id\s*=\s*v_user::uuid\s+for\s+key\s+share\s*;/);
    expect(body.match(/\bfor\s+(key\s+share|share|no\s+key\s+update|update)\b/g)).toEqual(["for key share"]);
    expect(body).not.toMatch(/\b(insert|delete|nowait|skip\s+locked)\b|\bupdate\s+(auth|public|private)\./);
    expect(body).toContain("raise exception 'flow_state_account_missing' using errcode = 'foreign_key_violation';");
    expect({ definer: row.definer, config: row.config }).toEqual({ definer: false, config: ['search_path=""'] });
    const runners = await sql`
      select r.rolname, has_function_privilege(r.rolname, 'private.flow_state_account_exists()'::regprocedure, 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin') order by 1`;
    expect(runners.map((row) => ({ ...row }))).toEqual([
      { rolname: "anon", allowed: false },
      { rolname: "authenticated", allowed: false },
      { rolname: "service_role", allowed: false },
      { rolname: "supabase_auth_admin", allowed: true },
    ]);
  });

  // USE-110: the review account can't have a capture token, however one is
  // added (tests/db/review-account.test.ts). Before insert, so it also stands
  // in front of create_capture_token's own count.
  it("has exactly the reviewed triggers on capture tokens", async () => {
    const triggers = await sql`
      select t.tgname as name, p.oid::regprocedure::text as function, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'public.capture_tokens'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ name: row.name, function: row.function }))).toEqual([
      { name: "a_write_pace", function: "private.write_pace()" },
      { name: "capture_tokens_before_update", function: "private.capture_tokens_before_update()" },
      { name: "review_account_no_token", function: "private.review_account_no_token()" },
    ]);
    expect(triggers[2].definition).toMatch(/BEFORE INSERT ON public\.capture_tokens FOR EACH ROW/);
    const runners = await sql`
      select r.rolname, has_function_privilege(r.rolname, 'private.review_account_no_token()'::regprocedure, 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin') order by 1`;
    expect(runners.map((row) => row.allowed)).toEqual([false, false, false, false]);
  });

  // USE-134: the three doors to an account's content key. They run with
  // their owner's rights, because nobody may write account_keys, and each
  // finds its one account itself: the session's, a live token's owner, or a
  // running job's user under its lock (tests/db/account-keys.test.ts).
  // USE-142 added the rewrap lane's three, for the service role only, which
  // read one account's row and replace it only while it holds what was read
  // (tests/db/rewrap.test.ts).
  it("gives the content key's seven functions exactly their reviewed parameters and callers, with their owner's rights", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, pg_get_function_result(p.oid) as result, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like '%account_key%'
      order by p.proname`;
    const result = "TABLE(kek_id text, wrapped bytea)";
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "account_key_for_rewrap", arguments: "p_user_id uuid", result, definer: true, anon: false, authenticated: false, service_role: true },
      { name: "account_keys_to_rewrap", arguments: "p_kek_id text, p_limit integer", result: "SETOF uuid", definer: true, anon: false, authenticated: false, service_role: true },
      // USE-140: the image clean-up's key, for one running claim; it reads and never inserts.
      { name: "cleanup_account_key", arguments: "p_item_id uuid, p_user_id uuid, p_lock_token uuid", result, definer: true, anon: false, authenticated: false, service_role: true },
      { name: "create_account_key", arguments: "p_kek_id text, p_wrapped bytea", result, definer: true, anon: false, authenticated: true, service_role: false },
      { name: "job_account_key", arguments: "p_job_id uuid, p_user_id uuid, p_lock_token uuid, p_kek_id text, p_wrapped bytea", result, definer: true, anon: false, authenticated: false, service_role: true },
      {
        name: "rewrap_account_key",
        arguments: "p_user_id uuid, p_old_kek_id text, p_old_wrapped bytea, p_new_kek_id text, p_new_wrapped bytea",
        result: "boolean",
        definer: true,
        anon: false,
        authenticated: false,
        service_role: true,
      },
      { name: "token_account_key", arguments: "p_token_hash text, p_kek_id text, p_wrapped bytea", result, definer: true, anon: false, authenticated: false, service_role: true },
    ]);
  });

  it("lets signed-in users only read account_keys, and nobody else reach it, the service role included (USE-134)", async () => {
    const tables = await sql`
      select grantee, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and table_name = 'account_keys' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')`;
    expect(tables).toEqual([]);
    const columns = await sql`
      select grantee, privilege_type, array_agg(column_name::text order by column_name) as columns from information_schema.role_column_grants
      where table_schema = 'public' and table_name = 'account_keys' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')
      group by grantee, privilege_type order by 1, 2`;
    expect(columns.map((row) => ({ ...row }))).toEqual([{ grantee: "authenticated", privilege_type: "SELECT", columns: ["created_at", "kek_id", "user_id", "wrapped"] }]);
    const policies = await sql`
      select policyname, permissive, cmd, roles::text[] as roles, qual, with_check from pg_policies
      where schemaname = 'public' and tablename = 'account_keys' order by policyname`;
    expect(policies.map((row) => ({ ...row }))).toEqual([
      { policyname: "account_keys_guard", permissive: "RESTRICTIVE", cmd: "ALL", roles: ["authenticated"], qual: "( SELECT guard.request_allowed() AS request_allowed)", with_check: "( SELECT guard.request_allowed() AS request_allowed)" },
      { policyname: "account_keys_select_own", permissive: "PERMISSIVE", cmd: "SELECT", roles: ["authenticated"], qual: "(( SELECT auth.uid() AS uid) = user_id)", with_check: null },
    ]);
    const checks = await sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'public.account_keys'::regclass and contype = 'c' order by 1`;
    expect(checks.map((row) => ({ ...row }))).toEqual([
      // One written form for a key id since USE-153 (decision 124): k0, or k1 to k999 with no leading zero.
      { conname: "account_keys_kek_id_format", definition: "CHECK ((kek_id ~ '^k(0|[1-9][0-9]{0,2})$'::text))" },
      { conname: "account_keys_wrapped_shape", definition: "CHECK (((octet_length(wrapped) = 61) AND (SUBSTRING(wrapped FROM 1 FOR 1) = '\\x01'::bytea)))" },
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

  it("gives the embed-only lane's two functions exactly their reviewed parameters, with the caller's rights (USE-51)", async () => {
    // tests/db/embed-only.test.ts holds their cross-account tests.
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('claim_embed_jobs', 'finish_embed_job')
      order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "claim_embed_jobs", arguments: "p_limit integer, p_global_max integer, p_per_user_max integer, p_skip_background_users uuid[], p_skip_users uuid[]", definer: false },
      {
        name: "finish_embed_job",
        arguments:
          "p_job_id uuid, p_user_id uuid, p_lock_token uuid, p_outcome text, p_error_code text, p_wait_seconds integer, p_next_utc_day boolean, p_embedding double precision[], p_embedding_model text, p_embedding_tokens bigint",
        definer: false,
      },
    ]);
  });

  // USE-207: the one sorting of a stored code into why an item couldn't be
  // read. fail_job runs with its caller's rights, so the service role runs it
  // too; nobody else does (tests/db/read-failure.test.ts sorts every code).
  it("lets only the service role sort a failure code, with the caller's rights and a pinned search path", async () => {
    const functions = await sql`
      select p.oid::regprocedure::text as name, pg_get_function_result(p.oid) as result, p.prosecdef as definer, p.provolatile as volatility,
             p.proconfig as config,
             has_function_privilege('public', p.oid, 'execute') as everyone,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname = 'read_failure'`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      {
        name: "private.read_failure(text,integer,integer)",
        result: "text",
        definer: false,
        volatility: "i",
        config: ['search_path=""'],
        everyone: false,
        anon: false,
        authenticated: false,
        service_role: true,
      },
    ]);
  });

  it("keeps embed-only jobs to one open per account, and to the background lane (USE-51)", async () => {
    const indexes = await sql`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'jobs' and indexname in ('jobs_one_open_reindex_per_user_idx', 'jobs_item_kind_created_idx') order by 1`;
    expect(indexes.map((row) => row.indexname)).toEqual(["jobs_item_kind_created_idx", "jobs_one_open_reindex_per_user_idx"]);
    expect(indexes[1].indexdef).toMatch(/UNIQUE INDEX .* \(user_id\) WHERE \(\(kind = 'reindex'::text\) AND \(status = ANY \(ARRAY\['queued'::text, 'running'::text\]\)\)\)/);
    const [check] = await sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'public.jobs'::regclass and conname = 'jobs_reindex_is_background'`;
    expect(check.definition).toBe("CHECK (((kind <> 'reindex'::text) OR (priority = 1)))");
  });

  it("pins the search path of every privileged function", async () => {
    const unpinned = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private', 'guard', 'backup') and p.prosecdef
        and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting like 'search_path=%')`;
    expect(unpinned.map((row) => row.proname)).toEqual([]);
  });

  // USE-52 replaced release_job and claim_jobs with longer signatures, and
  // USE-56 and USE-69 claim_jobs again. The old ones are dropped, never left
  // beside the new ones with their grants.
  it("keeps one signature of each replaced queue function, the newest", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('claim_jobs', 'release_job')
      order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      {
        name: "claim_jobs",
        arguments: "p_limit integer, p_global_max integer, p_per_user_max integer, p_visibility_seconds integer, p_item_kinds text[], p_skip_job_ids uuid[], p_skip_background_users uuid[], p_skip_users uuid[]",
      },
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

  // USE-48 and USE-49: storage does not run the Data API's pre-request, so one
  // restrictive policy refuses an ended session's token, and one that has
  // given only the email code on an account with an authenticator app, for
  // every command. Written with `(select ...)` so it runs once per statement,
  // not per row. USE-28 adds the one other restrictive policy: a signed-in
  // user's insert must use a name the app makes (tests/db/orphan-files.test.ts).
  it("refuses an ended or email-code session's token in storage, for every command, with exactly one restrictive session policy beside the app-names rule, the no-download-links rule and the no-direct-reads rule", async () => {
    const policies = await sql`
      select policyname, cmd, roles::text[] as roles, qual, with_check
      from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'RESTRICTIVE' order by policyname`;
    expect(policies.map((policy) => ({ ...policy }))).toEqual([
      {
        policyname: "items_files_app_names",
        cmd: "INSERT",
        roles: ["authenticated"],
        qual: null,
        // USE-115: and the small copy's name beside the original's.
        with_check:
          "((bucket_id <> 'items'::text) OR (name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$'::text) OR (name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.small\\.(jpg|webp)$'::text))",
      },
      { policyname: "items_files_guard", cmd: "ALL", roles: ["authenticated"], qual: "( SELECT guard.request_allowed() AS request_allowed)", with_check: "( SELECT guard.request_allowed() AS request_allowed)" },
      // USE-133: a session sees a row of the items bucket only to upload, look up,
      // list and remove, never to download (tests/db/direct-reads.test.ts). An allow-list.
      {
        policyname: "items_files_no_direct_reads",
        cmd: "SELECT",
        roles: ["authenticated"],
        qual: "((bucket_id <> 'items'::text) OR (COALESCE(current_setting('storage.operation'::text, true), ''::text) = ANY (ARRAY['storage.object.upload'::text, 'object.get_authenticated_info'::text, 'object.head_authenticated_info'::text, 'storage.object.info_authenticated'::text, 'storage.object.list'::text, 'storage.object.delete_many'::text])))",
        with_check: null,
      },
      // USE-130: no session signs a download link for the items bucket (tests/db/image-route.test.ts).
      {
        policyname: "items_files_no_download_links",
        cmd: "SELECT",
        roles: ["authenticated"],
        qual: "((bucket_id <> 'items'::text) OR ((COALESCE(current_setting('storage.operation'::text, true), ''::text) <> ALL (ARRAY['storage.object.sign'::text, 'storage.object.sign_many'::text])) AND (NOT ((COALESCE(current_setting('request.method'::text, true), ''::text) = 'POST'::text) AND (COALESCE(current_setting('request.path'::text, true), ''::text) ~~ '%/object/sign/%'::text)))))",
        with_check: null,
      },
    ]);
  });
});

describe("the session check (USE-48)", () => {
  it("runs before every Data API request: the setting is on the role PostgREST connects as", async () => {
    const [{ rolconfig }] = await sql`select rolconfig from pg_roles where rolname = 'authenticator'`;
    expect(rolconfig).toContain("pgrst.db_pre_request=guard.check_request");
  });

  // USE-265 added session_status, the one copy of the session test, which the others answer from.
  it("keeps guard to exactly its five functions, with owner's rights and a pinned search path", async () => {
    const functions = await sql`
      select p.proname as name, pg_get_function_identity_arguments(p.oid) as arguments, p.prosecdef as definer,
             exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""') as pinned
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'guard' order by p.proname`;
    expect(functions.map((row) => ({ ...row }))).toEqual([
      { name: "check_request", arguments: "", definer: true, pinned: true },
      { name: "request_allowed", arguments: "", definer: true, pinned: true },
      { name: "second_factor_given", arguments: "", definer: true, pinned: true },
      { name: "session_live", arguments: "", definer: true, pinned: true },
      { name: "session_status", arguments: "", definer: true, pinned: true },
    ]);
  });

  it("lets each API role run the pre-request, only signed-in users ask the rules, and nobody else reaches the schema", async () => {
    const rows = await sql`
      select r.role,
             has_schema_privilege(r.role, 'guard', 'usage') as usage,
             has_schema_privilege(r.role, 'guard', 'create') as create,
             has_function_privilege(r.role, 'guard.check_request()', 'execute') as check_request,
             has_function_privilege(r.role, 'guard.session_live()', 'execute') as session_live,
             has_function_privilege(r.role, 'guard.session_status()', 'execute') as session_status,
             has_function_privilege(r.role, 'guard.second_factor_given()', 'execute') as second_factor_given,
             has_function_privilege(r.role, 'guard.request_allowed()', 'execute') as request_allowed,
             has_function_privilege(r.role, 'public.session_state()', 'execute') as probe
      from (values ('anon'), ('authenticated'), ('service_role')) as r(role) order by r.role`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { role: "anon", usage: true, create: false, check_request: true, session_live: false, session_status: false, second_factor_given: false, request_allowed: false, probe: false },
      { role: "authenticated", usage: true, create: false, check_request: true, session_live: true, session_status: true, second_factor_given: true, request_allowed: true, probe: true },
      { role: "service_role", usage: true, create: false, check_request: true, session_live: false, session_status: false, second_factor_given: false, request_allowed: false, probe: false },
    ]);
    // The old probe is gone, not left beside the new one with its grants.
    const [{ old }] = await sql`select count(*)::int as old from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'session_is_live'`;
    expect(old).toBe(0);
    const open = await sql`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'guard'
        and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0 and acl.privilege_type = 'EXECUTE')`;
    expect(open.map((row) => row.proname)).toEqual([]);
  });

  // USE-265, decision 226: the one answer to whether an account is stopped.
  // The guard's functions and review_sign_in ask it with their owner's
  // rights; verify_capture_token and create_capture_token run as the service
  // role, which alone may run it; restart_account runs as the database
  // owner, in the SQL Editor. The Data API reaches neither schema
  // (tests/db/sessions.test.ts, "a stopped account").
  it("keeps the answer to whether an account is stopped in one function, with owner's rights and a pinned search path, for the service role only", async () => {
    const rows = await sql`
      select pg_get_function_identity_arguments(p.oid) as arguments, pg_get_function_result(p.oid) as result, p.prosecdef as definer, p.provolatile as volatility,
             exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting = 'search_path=""') as pinned,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname = 'account_stopped'`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { arguments: "p_user_id uuid", result: "boolean", definer: true, volatility: "s", pinned: true, anon: false, authenticated: false, service_role: true, everyone: false },
    ]);
  });

  it("has every check of a stopped account ask that one function", async () => {
    const rows = await sql`
      select p.oid::regprocedure::text as name, position('private.account_stopped(' in p.prosrc) > 0 as asks
        from pg_proc p
       where p.oid in ('guard.session_status()'::regprocedure, 'public.verify_capture_token(text,integer,integer)'::regprocedure,
                       'public.create_capture_token(uuid,text,text)'::regprocedure, 'public.review_sign_in(text)'::regprocedure,
                       'private.restart_account(text)'::regprocedure)
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "create_capture_token(uuid,text,text)", asks: true },
      { name: "guard.session_status()", asks: true },
      { name: "private.restart_account(text)", asks: true },
      { name: "review_sign_in(text)", asks: true },
      { name: "verify_capture_token(text,integer,integer)", asks: true },
    ]);
    // The others answer from session_status. Only account_stopped reads the ban; stop_account sets it and restart_account clears it.
    const banReaders = await sql`
      select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private', 'guard') and regexp_replace(p.prosrc, '--[^\n]*', '', 'g') ~ 'banned_until'
       order by 1`;
    expect(banReaders.map((row) => row.name)).toEqual(["private.account_stopped", "private.restart_account", "private.stop_account"]);
  });
});

// USE-211 (decision 183, threat 66). Play's Data safety form says that what
// is typed in the search box is processed ephemerally (README, "Why search
// words are processed ephemerally"). In the database that rests on the
// query's word fingerprints and vector meeting only SQL written in advance,
// as values. The database logs a failed statement with its SQL and its
// error's message, so SQL or a message built from them while a search runs
// could carry them into the log. The bodies are read from the catalog, so a
// later migration's version is the one read. The scans for words read them
// as stored, comments and strings included: taking those out with a pattern
// is what a string such as '--' fooled (QA, round 1). The scan for calls
// reads them as Postgres does, with a lexer. A comment can fail these
// tests, never pass one. What they reach is read from the catalog too.
//
// The bar: these tests catch a plausible change, made in the open by
// someone who might miss what it means for privacy. They don't try to
// defeat a migration written to get around them, since whoever can write
// one can also edit this file. So Postgres's own objects (made with the
// database, so with an oid below 16384) and extensions' objects are taken
// as made, and a migration that redefines one of those, like one that
// changes what the database logs, is for review to catch.
describe("the functions that receive the search words (USE-211)", () => {
  // Each is held to every test below. A function of the app's that one of
  // them starts calling fails "name nothing outside Postgres's own schema"
  // until it is listed here, and so held to the same. One entry per line.
  const SEARCH_WORD_FUNCTIONS = [
    // The only one: a search sends its words to the database nowhere else (src/lib/search/search.ts).
    "public.search_sealed_items",
  ];

  // What they name outside Postgres's own schema, besides each other: the
  // tables they read, pgvector's type, intarray's and pgvector's operators,
  // and Supabase's auth.uid(), which takes no argument. A new name fails
  // until it is checked and added here, or, for a function of the app's, to
  // SEARCH_WORD_FUNCTIONS.
  const REACHED = ["auth.uid", "extensions.&", "extensions.<=>", "extensions.vector", "public.item_content", "public.item_embeddings", "public.items"];

  // The functions of Postgres's own that they call. A new one fails until it
  // is checked and added here: some keep or send what they are given
  // (lo_from_bytea, setval, pg_notify), and some run the checks of a type
  // named at run time (pg_input_is_valid, domain_in), and a check can call a
  // function of the app's (QA, round 2).
  const CALLED = ["abs", "array_ndims", "array_position", "array_remove", "bool_or", "cardinality", "count", "generate_series", "sum", "unnest"];

  /** Every version of each listed function, with its body as stored. */
  async function listed() {
    const rows = await sql`
      select n.nspname || '.' || p.proname as name, coalesce(p.proconfig, '{}')::text[] as config, p.provolatile as volatility, p.prosrc as body
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname || '.' || p.proname = any(${SEARCH_WORD_FUNCTIONS}::text[])
       order by 1`;
    // Every listed function is there to be read, so no test passes on nothing.
    expect([...new Set(rows.map((row) => row.name))]).toEqual([...SEARCH_WORD_FUNCTIONS].sort());
    return rows.map((row) => ({ name: row.name as string, config: row.config as string[], volatility: row.volatility as string, body: row.body as string }));
  }

  // EXECUTE, and Postgres's own functions that run a query given as text:
  // query_to_xml and the other *_to_xml functions, ts_stat and ts_rewrite.
  const BUILT_AT_RUN_TIME = /\b(execute|\w*_to_xml\w*|ts_stat|ts_rewrite)\b/i;

  it("run no SQL built at run time", async () => {
    for (const statement of ["RETURN QUERY EXECUTE format('select %L', p_title)", "perform pg_catalog.length('--'); execute 'select 1'", "perform pg_catalog.table_to_xml('public.items'::regclass, true, false, '')"]) {
      expect(statement).toMatch(BUILT_AT_RUN_TIME);
    }
    const functions = await listed();
    expect(functions.filter(({ body }) => BUILT_AT_RUN_TIME.test(body)).map(({ name }) => name)).toEqual([]);
    // The body read is the one that runs a search.
    expect(functions.find(({ name }) => name === "public.search_sealed_items")?.body).toMatch(/\breturn query\b[\s\S]*\bfrom public\.items i\b/);
  });

  it("keep an empty search path, so a name without a schema reaches only Postgres's own", async () => {
    for (const { name, config, volatility, body } of await listed()) {
      expect(config, name).toContain('search_path=""');
      // Postgres refuses SET and RESET in a function that isn't volatile, and
      // set_config() changes the path without them (QA, round 1).
      expect(["i", "s"], name).toContain(volatility);
      expect(body, name).not.toMatch(/\b(set_config|search_path)\b/i);
    }
  });

  // A name after a schema's: a table, function or type, quoted or not, or an operator.
  const NAME = String.raw`"(?:[^"]|"")+"|[a-z_][\w$]*|[-+*/<>=~!@#%^&|\x60?]+`;

  /** What a body names in each of these schemas, as Postgres reads it, and each place it names one other than plainly, as `schema.name`. */
  function reach(body: string, schemas: string[]) {
    const named: string[] = [];
    const unclear: string[] = [];
    for (const schema of schemas) {
      const escaped = schema.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      for (const found of body.matchAll(new RegExp(String.raw`(?<![\w$])"?${escaped}(?![\w$])`, "gi"))) {
        const reference = new RegExp(String.raw`("?)(${escaped})\1\s*\.\s*(${NAME})`, "iy");
        reference.lastIndex = found.index;
        const parts = reference.exec(body);
        if (!parts) {
          unclear.push(body.slice(found.index, found.index + 40));
          continue;
        }
        const name = parts[3].startsWith('"') ? parts[3].slice(1, -1).replaceAll('""', '"') : /^\w/.test(parts[3]) ? parts[3].toLowerCase() : parts[3];
        named.push(`${parts[1] ? parts[2] : parts[2].toLowerCase()}.${name}`);
      }
    }
    return { named, unclear };
  }

  it("name nothing outside Postgres's own schema but what they reach today and each other", async () => {
    // A reference is found however it is written, and one that a comment splits is unclear.
    expect(reach('perform private.helper(p_title); select "private"."helper"(p_title); v := PRIVATE . Helper\n(p_title);', ["private"])).toEqual({
      named: ["private.helper", "private.helper", "private.helper"],
      unclear: [],
    });
    expect(reach("perform private/**/.helper(p_title);", ["private"])).toEqual({ named: [], unclear: ["private/**/.helper(p_title);"] });
    // pg_temp names the session's own temporary schema.
    const schemas = [...(await sql`select nspname from pg_namespace where nspname <> 'pg_catalog'`).map((row) => row.nspname as string), "pg_temp"];
    const named = new Set<string>();
    for (const { name, body } of await listed()) {
      // A name written with Unicode escapes would hide which schema it is in.
      expect(body, name).not.toMatch(/u&"/i);
      const found = reach(body, schemas);
      expect(found.unclear, name).toEqual([]);
      for (const reference of found.named) if (!SEARCH_WORD_FUNCTIONS.includes(reference)) named.add(reference);
    }
    // Exactly today's: nothing new, and the scan finds what a search reaches.
    expect([...named].sort()).toEqual(REACHED);
  });

  it("reach no function, operator, cast or type of the app's but auth.uid(), named or not", async () => {
    // The app's is what was made after Postgres's own and isn't an
    // extension's. A domain's check can call any function, and each of these
    // reaches one without naming it:
    // - a name, an operator or a type written without a schema reaches
    //   Postgres's own schema;
    // - an operator such as extensions.& can be given another pair of types
    //   (QA, round 2);
    // - a cast is used without being named;
    // - a value turned into one of the tables' rows takes each column's type;
    // - an argument or a returned row takes the function's own types.
    // A table's row type belongs to its table, so it is read through its
    // columns.
    const found = await sql`
      with object as (
        select 'pg_proc'::regclass as catalog, p.oid, p.pronamespace as schema, p.proname::text as name from pg_proc p
        union all select 'pg_operator'::regclass, o.oid, o.oprnamespace, o.oprname::text from pg_operator o
        union all select 'pg_type'::regclass, t.oid, t.typnamespace, t.typname::text from pg_type t where t.typrelid = 0
        union all select 'pg_cast'::regclass, c.oid, null, null from pg_cast c
        union all
        select 'pg_type'::regclass, b.oid, null, null
          from pg_attribute a
          join pg_class r on r.oid = a.attrelid join pg_namespace n on n.oid = r.relnamespace
          join pg_type t on t.oid = a.atttypid
          cross join lateral (select case when t.typelem <> 0 and t.typlen = -1 then t.typelem else t.oid end as oid) b
         where n.nspname || '.' || r.relname = any(${REACHED}::text[]) and a.attnum > 0 and not a.attisdropped
        union all
        select 'pg_type'::regclass, b.oid, null, null
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          cross join lateral unnest(coalesce(p.proallargtypes, p.proargtypes::oid[]) || p.prorettype) s(type)
          join pg_type t on t.oid = s.type
          cross join lateral (select case when t.typelem <> 0 and t.typlen = -1 then t.typelem else t.oid end as oid) b
         where n.nspname || '.' || p.proname = any(${SEARCH_WORD_FUNCTIONS}::text[])
      )
      select distinct i.type || ' ' || i.identity as object
        from object x left join pg_namespace n on n.oid = x.schema
        cross join lateral pg_identify_object(x.catalog, x.oid, 0) i
       where (x.schema is null or n.nspname = 'pg_catalog' or n.nspname || '.' || x.name = any(${REACHED}::text[]))
         and x.oid >= 16384
         and not exists (select 1 from pg_depend d where d.classid = x.catalog and d.objid = x.oid and d.deptype = 'e')
       order by 1`;
    // auth.uid() takes no argument, so the search words can't reach it.
    expect(found.map((row) => row.object)).toEqual(["function auth.uid()"]);
  });

  // The words of SQL's own syntax that they put before a parenthesis today,
  // such as `coalesce(` and `exists (`. Each name before a parenthesis must
  // be here or in CALLED, so a new one fails until it is checked and added.
  // None is the name of a function in Postgres's own schema (checked below),
  // so a word here calls nothing.
  const SYNTAX = ["and", "any", "as", "coalesce", "exists", "filter", "from", "greatest", "lateral", "least", "operator", "or", "select"];

  type Token = { kind: "word" | "quoted" | "literal" | "other"; text: string };

  /**
   * A body's tokens as Postgres reads them, without whitespace and comments
   * (block comments nest): words in lower case, quoted names as written,
   * strings and numbers as bare literals, and any other single character.
   * Postgres reads a backslash in a plain string as text, or as an escape
   * when standard_conforming_strings is off; `backslash` picks which.
   */
  function tokens(body: string, backslash: boolean) {
    const plain = backslash ? String.raw`'(?:[^'\\]|\\[\s\S]|'')*'` : String.raw`'(?:[^']|'')*'`;
    const gap = /[ \t\n\r\f\v]+|--[^\n\r]*/y;
    const literal = new RegExp(
      String.raw`[eE]'(?:[^'\\]|\\[\s\S]|'')*'|[uU]&'(?:[^']|'')*'|[bBxX]'[^']*'|${plain}|(\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$)[\s\S]*?\1|\$\d+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`,
      "y",
    );
    const quoted = /"((?:[^"]|"")*)"/y;
    const word = /[A-Za-z_\x80-\uffff][\w$\x80-\uffff]*/y;
    const found: Token[] = [];
    let at = 0;
    const take = (pattern: RegExp) => {
      pattern.lastIndex = at;
      const match = pattern.exec(body);
      if (match) at = pattern.lastIndex;
      return match;
    };
    while (at < body.length) {
      if (body.startsWith("/*", at)) {
        for (let depth = 0; at < body.length; ) {
          if (body.startsWith("/*", at)) {
            depth++;
            at += 2;
          } else if (body.startsWith("*/", at)) {
            at += 2;
            if (--depth === 0) break;
          } else at++;
        }
        continue;
      }
      let match;
      if (take(gap)) continue;
      if (take(literal)) found.push({ kind: "literal", text: "" });
      else if ((match = take(quoted))) found.push({ kind: "quoted", text: match[1].replaceAll('""', '"') });
      // Postgres folds only A to Z.
      else if ((match = take(word))) found.push({ kind: "word", text: match[0].replace(/[A-Z]/g, (letter) => letter.toLowerCase()) });
      else found.push({ kind: "other", text: body[at++] });
    }
    return found;
  }

  /**
   * Each name a body puts before a parenthesis, read both ways, apart from
   * other schemas' names, which reach() checks: a call to a function of
   * Postgres's own schema (without a schema, since the search path is empty,
   * or with pg_catalog's), or a word of SQL's syntax. A quoted name is kept
   * in its quotes, since it is always a function's name, never syntax.
   */
  function calls(body: string) {
    const names = new Set<string>();
    for (const backslash of [false, true]) {
      const list = tokens(body, backslash);
      list.forEach((token, at) => {
        const [schema, before, name] = [list[at - 3], list[at - 2], list[at - 1]];
        if (token.kind !== "other" || token.text !== "(" || (name?.kind !== "word" && name?.kind !== "quoted")) return;
        const text = name.kind === "quoted" ? `"${name.text}"` : name.text;
        if (before?.kind === "other" && before.text === ".") {
          if ((schema?.kind === "word" || schema?.kind === "quoted") && schema.text === "pg_catalog") names.add(text);
        } else if (!(before?.kind === "word" && before.text === "as")) {
          // After `as` a name is an alias with its columns, as in `as x(value)`.
          names.add(text);
        }
      });
    }
    return [...names].sort();
  }

  it("call only today's functions of Postgres's own, with only today's words before a parenthesis", async () => {
    // A call is found however it is written: across comments, nested ones
    // too, and after strings that hold a comment's or a string's marks,
    // with a backslash read either way.
    const samples: [string, string[]][] = [
      ["perform pg_catalog.lo_from_bytea(0, p_title::text::bytea);", ["lo_from_bytea"]],
      ["perform lo_from_bytea /* ( */ (0, p_title::text::bytea);", ["lo_from_bytea"]],
      [`perform pg_catalog /* a /* nested */ comment */ . "lo_from_bytea"(0, p_title::text::bytea);`, ['"lo_from_bytea"']],
      ["perform pg_catalog.length('--'), setval('public.s', p_title[1]); -- '", ["length", "setval"]],
      ["perform pg_catalog.length($q$ ' $q$), pg_notify('c', p_title::text);", ["length", "pg_notify"]],
      [String.raw`perform pg_catalog.length(E'\''), pg_notify('c', p_title::text); -- '`, ["length", "pg_notify"]],
      // The first is seen with standard_conforming_strings on, the second with it off.
      [String.raw`perform pg_catalog.length('\'), pg_notify('c', p_title::text); -- '`, ["length", "pg_notify"]],
      [String.raw`perform pg_catalog.length('\''), pg_notify('c', p_title::text); -- '`, ["length", "pg_notify"]],
      ["-- a comment ends at a carriage return\rperform pg_notify('c', p_title::text);", ["pg_notify"]],
      // Syntax words count, an alias's columns don't, and other schemas' names are reach()'s.
      ["perform 1 from pg_catalog.unnest(a) as x(value) where exists (select 1) and coalesce(a, b) = any (c); perform private.helper(p_title), auth.uid();", ["any", "coalesce", "exists", "unnest"]],
    ];
    for (const [body, called] of samples) expect(calls(body), body).toEqual(called);
    const functions = await listed();
    for (const { name, body } of functions) {
      // Never to be added to CALLED: each runs the checks of a type named at run time (QA, round 2).
      expect(body, name).not.toMatch(/pg_input_(is_valid|error_info)/i);
    }
    // Exactly today's: the scan finds what a search calls, and anything new fails.
    expect([...new Set(functions.flatMap(({ body }) => calls(body)))].sort()).toEqual([...CALLED, ...SYNTAX].sort());
    const syntax = await sql`select proname from pg_proc where pronamespace = 'pg_catalog'::regnamespace and proname = any(${SYNTAX}::text[])`;
    expect(syntax.map((row) => row.proname)).toEqual([]);
    // Each is Postgres's own, and the test above finds no other function of that name there.
    const own = await sql`
      select distinct proname from pg_proc
       where pronamespace = 'pg_catalog'::regnamespace and oid < 16384 and proname = any(${CALLED}::text[])
       order by 1`;
    expect(own.map((row) => row.proname)).toEqual(CALLED);
  });

  // Text written in advance: a message with no placeholder (`%%` prints a
  // percent sign), a condition's name, or options that are each text.
  const TEXT = String.raw`'(?:[^']|'')*'`;
  const OPTION = String.raw`(?:message|detail|hint|errcode|column|constraint|datatype|table|schema)\s*:?=\s*${TEXT}`;
  const OPTIONS = String.raw`using\s+${OPTION}(?:\s*,\s*${OPTION})*`;
  const FIXED_RAISE = new RegExp(
    String.raw`raise\s+(?:(?:debug|log|info|notice|warning|exception)\s+)?(?:'(?:[^'%]|''|%%)*'(?:\s+${OPTIONS})?|(?:sqlstate\s+'\w{5}'|[a-z_]\w*)(?:\s+${OPTIONS})?|${OPTIONS})\s*;`,
    "iy",
  );

  /** Each raise in a body that can carry more than text written in advance, and each assert, whose message is raised too. */
  function loose(body: string) {
    return [...body.matchAll(/(?<![\w$])(raise|assert)(?![\w$])/gi)]
      .filter((found) => {
        if (found[1].toLowerCase() === "assert") return true;
        FIXED_RAISE.lastIndex = found.index;
        return !FIXED_RAISE.test(body);
      })
      .map((found) => body.slice(found.index, found.index + 60));
  }

  it("raise only text written in advance", async () => {
    for (const statement of ["raise notice 'search %', p_title;", "raise exception using message = p_title::text;", "raise;", "raise 'a;b %', p_title;", "assert v_n < 12, p_title::text;"]) {
      expect(loose(statement), statement).toEqual([statement]);
    }
    expect(loose("raise exception using errcode = '22023', message = 'a; fixed, 100%';")).toEqual([]);
    const functions = await listed();
    expect(functions.flatMap(({ name, body }) => loose(body).map((statement) => `${name}: ${statement}`))).toEqual([]);
    // The scan finds the search's one raise, which is fixed text.
    expect(functions.find(({ name }) => name === "public.search_sealed_items")?.body.match(/(?<![\w$])raise(?![\w$])/gi)).toHaveLength(1);
  });
});
