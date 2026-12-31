import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// A migration that replaces a function to change one statement copies the
// rest of it from the migration that made it. These hold each such copy to
// its source: with that one change undone, the two are the same code, so
// nothing else the function does changed with it.

const migration = (file: string) => readFileSync(path.join(process.cwd(), "supabase", "migrations", file), "utf8");

/** The function `name`'s definition in `sql`, from `create` to the end of its body. */
function definition(sql: string, name: string): string {
  const start = sql.search(new RegExp(`^create (or replace )?function ${name.replace(".", "\\.")}\\(`, "m"));
  if (start < 0) throw new Error(`No definition of ${name}.`);
  return sql.slice(start, sql.indexOf("\n$$;", start) + 4);
}

/** A definition's code: without comments, with `create or replace` as `create`, and every run of white space as one space. */
function code(definition: string): string {
  return definition
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .replace(/^create or replace function/, "create function")
    .replace(/\s+/g, " ");
}

// USE-203: the removals of old sign-in email records choose their rows once,
// in an array, where they chose them with `in`, which a plan may run again
// for each row.
describe("20261221200000_sign_in_emails_bounded.sql", () => {
  const bounded = migration("20261221200000_sign_in_emails_bounded.sql");
  const once = ["where ctid = any (array(select e.ctid", "for update skip locked));"];
  const perRow = ["where ctid in (select e.ctid", "for update skip locked);"];
  const count = (text: string, part: string) => text.split(part).length - 1;

  it.each([
    ["public.check_capacity", "20261218100000_sign_in_emails_sweep.sql", 1000],
    ["private.count_sign_in_email", "20261216180000_sign_in_emails.sql", 100],
  ])("copies %s from %s, changing only how its removal chooses its rows, at most %i", (name, source, limit) => {
    const copy = code(definition(bounded, name));
    const original = code(definition(migration(source), name));
    for (const part of once) expect(count(copy, part)).toBe(1);
    for (const part of perRow) expect(count(original, part)).toBe(1);
    expect(copy.replace(once[0], perRow[0]).replace(once[1], perRow[1])).toBe(original);
    expect(copy.match(/ limit (\d+) for update skip locked/)?.[1]).toBe(String(limit));
  });

  it("keeps their grants as they were", () => {
    expect(bounded).toContain(
      "revoke all on function public.check_capacity(integer, bigint, bigint, bigint, integer) from public, anon, authenticated, service_role;\n" +
        "grant execute on function public.check_capacity(integer, bigint, bigint, bigint, integer) to service_role;",
    );
    expect(bounded).toContain("revoke all on function private.count_sign_in_email() from public, anon, authenticated, service_role;");
    expect(bounded).not.toMatch(/grant [^;]*count_sign_in_email/);
  });
});

// USE-265: a stopped account's capture tokens find no owner and it gets no
// new one, and the review sign-in asks the same function whether the review
// account is stopped. Each of the three keeps the rest of its source. A
// restart starts a stopped account afresh, and keeps the rest of its source
// too.
describe("20261223060000_stopped_account_checks.sql", () => {
  const stopped = migration("20261223060000_stopped_account_checks.sql");

  it.each([
    [
      "public.verify_capture_token",
      "20261209080000_request_limits.sql",
      [["where t.token_hash = p_token_hash and t.revoked_at is null and not private.account_stopped(t.user_id);", "where t.token_hash = p_token_hash and t.revoked_at is null;"]],
    ],
    [
      "public.create_capture_token",
      "20261205130000_capture_tokens.sql",
      [[" if private.account_stopped(p_user_id) then raise exception 'A stopped account can''t have new capture tokens.' using errcode = 'TA003'; end if;", ""]],
    ],
    [
      "public.review_sign_in",
      "20261220120000_review_account.sql",
      [
        [" v_email text; v_minute", " v_email text; v_banned timestamptz; v_minute"],
        ["pg_catalog.lower(u.email) into v_user, v_email from", "pg_catalog.lower(u.email), u.banned_until into v_user, v_email, v_banned from"],
        ["if private.account_stopped(v_user) then", "if v_banned is not null and v_banned > pg_catalog.now() then"],
      ],
    ],
  ] as const)("copies %s from %s, changing only its check of whether the account is stopped", (name, source, changes) => {
    let copy = code(definition(stopped, name));
    for (const [made, was] of changes) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration(source), name)));
  });

  it("copies private.restart_account from 20261209080000_request_limits.sql, adding only what it does for a stopped account", () => {
    const changes = [
      [" v_users uuid[]; v_user uuid; begin", " v_users uuid[]; begin"],
      [
        " v_user := v_users[1]; if not private.account_stopped(v_user) then update auth.users set banned_until = null where id = v_user; return; end if;" +
          " perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;" +
          " update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;" +
          " update auth.users set banned_until = null where id = v_user; delete from auth.sessions s where s.user_id = v_user; end;",
        " update auth.users set banned_until = null where id = v_users[1]; end;",
      ],
    ] as const;
    let copy = code(definition(stopped, "private.restart_account"));
    for (const [made, was] of changes) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration("20261209080000_request_limits.sql"), "private.restart_account")));
  });

  it("keeps their grants as they were", () => {
    // Its grants are for its two new functions, and restart_account's revoke is the one it had.
    const grants = stopped.split("\n").filter((line) => /^(?:grant|revoke)\b/.test(line));
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.filter((line) => /verify_capture_token|create_capture_token|review_sign_in/.test(line))).toEqual([]);
    expect(grants.filter((line) => /restart_account/.test(line))).toEqual(["revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;"]);
    expect(migration("20261209080000_request_limits.sql")).toContain("revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;");
  });
});

// USE-301 (decision 232): the owner's three functions that take an address
// check it first, through the one shared check, and look the account up with
// the value it returned. Each keeps the rest of its source, and its revoke.
describe("20261223130000_plain_address.sql", () => {
  const plain = migration("20261223130000_plain_address.sql");
  const checked = (refusal: string) => [
    ` v_email text; v_users uuid[];`,
    ` v_users uuid[];`,
    ` begin v_email := private.plain_address(p_email); if v_email is null then ${refusal} end if; select`,
    ` begin select`,
  ];
  const raise = "raise exception 'That address is not plain. Nothing was changed.' using errcode = '22023';";

  it.each([
    ["private.delete_account", "20261216160000_delete_account.sql", "return 'not_plain';", "pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')))"],
    ["private.stop_account", "20261222150000_deletion_rows_first.sql", raise, "pg_catalog.lower(pg_catalog.btrim(p_email))"],
    ["private.restart_account", "20261223060000_stopped_account_checks.sql", raise, "pg_catalog.lower(pg_catalog.btrim(p_email))"],
  ] as const)("copies %s from %s, changing only its check of the address and the lookup that uses it", (name, source, refusal, lookup) => {
    const [declared, wasDeclared, check, wasCheck] = checked(refusal);
    const changes = [
      [declared, wasDeclared],
      [check, wasCheck],
      ["where pg_catalog.lower(u.email) = v_email;", `where pg_catalog.lower(u.email) = ${lookup};`],
    ] as const;
    let copy = code(definition(plain, name));
    for (const [made, was] of changes) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration(source), name)));
    expect(plain).toContain(`revoke all on function ${name}(text) from public, anon, authenticated, service_role;`);
  });

  it("adds the check with no grant, and grants nothing else", () => {
    const grants = plain.split("\n").filter((line) => /^(?:grant|revoke)\b/.test(line));
    expect(grants).toEqual([
      "revoke all on function private.plain_address(text) from public, anon, authenticated, service_role;",
      "revoke all on function private.delete_account(text) from public, anon, authenticated, service_role;",
      "revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;",
      "revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;",
    ]);
  });

  it("is the one migration that defines the check", () => {
    const dir = path.join(process.cwd(), "supabase", "migrations");
    const defining = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .filter((file) => /^create (or replace )?function private\.plain_address\(/m.test(migration(file)));
    expect(defining).toEqual(["20261223130000_plain_address.sql"]);
  });
});

// USE-262 (decision 234): the stop takes the deletion's step 0 first and the
// account's row `for update` after the setting, and removes the count rows it
// made; the renewal's trigger takes the account's row at every write that
// sets revoked. Each keeps the rest of its source, and its grants.
describe("20261223150000_stop_in_deletion_order.sql", () => {
  const inOrder = migration("20261223150000_stop_in_deletion_order.sql");

  it("copies private.stop_account from 20261223130000_plain_address.sql, adding only the deletion's step 0, its removal of the rows it made, and the lock on the account's row", () => {
    const changes = [
      [" v_user uuid; v_made text[]; begin", " v_user uuid; begin"],
      [
        " v_user := v_users[1]; with made as ( insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)" +
          " select v_user, k.kind, pg_catalog.now(), 0, (pg_catalog.now() at time zone 'utc')::date, 0" +
          " from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search']) as k(kind) order by k.kind" +
          " on conflict (user_id, kind) do nothing returning kind ) select coalesce(pg_catalog.array_agg(m.kind), '{}') into v_made from made m;" +
          " perform 1 from private.request_counts r where r.user_id = v_user order by r.kind for update; perform 1 from public.capture_tokens",
        " v_user := v_users[1]; perform 1 from public.capture_tokens",
      ],
      [" do update set skip_ai_by_default = true; perform 1 from auth.users u where u.id = v_user for update; update auth.users", " do update set skip_ai_by_default = true; update auth.users"],
      [
        " get diagnostics sessions_ended = row_count; delete from private.request_counts r where r.user_id = v_user and r.kind = any (v_made); end;",
        " get diagnostics sessions_ended = row_count; end;",
      ],
    ] as const;
    let copy = code(definition(inOrder, "private.stop_account"));
    for (const [made, was] of changes) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration("20261223130000_plain_address.sql"), "private.stop_account")));
  });

  it("copies private.refresh_takes_account_first from 20261222140000_delete_account_forgets_last.sql, changing only its first condition", () => {
    const made = " begin if not coalesce(new.revoked, false) then return new; end if;";
    const was = " begin if coalesce(old.revoked, false) or not coalesce(new.revoked, false) then return new; end if;";
    const copy = code(definition(inOrder, "private.refresh_takes_account_first"));
    expect(copy.split(made).length - 1).toBe(1);
    expect(copy.replace(made, was)).toBe(code(definition(migration("20261222140000_delete_account_forgets_last.sql"), "private.refresh_takes_account_first")));
  });

  it("keeps their grants as they were, and leaves the trigger to its source", () => {
    const grants = inOrder.split("\n").filter((line) => /^(?:grant|revoke)\b/.test(line));
    expect(grants).toEqual([
      "revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;",
      "revoke all on function private.refresh_takes_account_first() from public, anon, authenticated, service_role;",
      "grant execute on function private.refresh_takes_account_first() to supabase_auth_admin;",
    ]);
    const source = migration("20261222140000_delete_account_forgets_last.sql");
    for (const line of grants.slice(1)) expect(source).toContain(line);
    expect(migration("20261223130000_plain_address.sql")).toContain(grants[0]);
    expect(inOrder).not.toMatch(/^\s*(create|drop) trigger\b/im);
  });
});

// USE-336 (decision 237): the request kind 'status'. The counter, the
// deletion and the stop each learn the kind, and keep the rest of their
// source word for word, comments included, and their grants.
describe("20261223170000_status_requests.sql", () => {
  const status = migration("20261223170000_status_requests.sql");
  const six = "array['capture', 'export', 'image', 'item', 'review', 'search']";
  const seven = "array['capture', 'export', 'image', 'item', 'review', 'search', 'status']";

  it.each([
    ["private.count_request_units", "20261220120000_review_account.sql", "('search', 'export', 'item', 'capture', 'image', 'review', 'status')", "('search', 'export', 'item', 'capture', 'image', 'review')"],
    ["private.delete_account_now", "20261223100000_delete_account_identities_first.sql", seven, six],
    ["private.stop_account", "20261223150000_stop_in_deletion_order.sql", seven, six],
  ])("copies %s from %s, adding only the kind 'status' to its list", (name, source, made, was) => {
    const copy = definition(status, name);
    expect(copy.split(made).length - 1).toBe(1);
    expect(copy.replace(made, was)).toBe(definition(migration(source), name).replace(/^create function/, "create or replace function"));
  });

  it("is the newest definition of each, so the copies are of their latest bodies", () => {
    const dir = path.join(process.cwd(), "supabase", "migrations");
    const files = readdirSync(dir)
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const name of ["private.count_request_units", "private.delete_account_now", "private.stop_account"]) {
      const pattern = new RegExp(`^create (or replace )?function ${name.replace(".", "\\.")}\\(`, "m");
      expect(files.filter((file) => pattern.test(migration(file))).at(-1), name).toBe("20261223170000_status_requests.sql");
    }
  });

  it("allows the kind in the table's check, and keeps the three functions' grants as they were", () => {
    expect(status).toContain(
      "alter table private.request_counts\n  drop constraint request_counts_kind_check,\n  add constraint request_counts_kind_check check (kind in ('search', 'export', 'item', 'capture', 'image', 'review', 'status'));",
    );
    const grants = status.split("\n").filter((line) => /^(?:grant|revoke)\b/.test(line));
    expect(grants).toEqual([
      "revoke all on function private.count_request_units(uuid, text, integer, integer, integer) from public, anon, authenticated, service_role;",
      "grant execute on function private.count_request_units(uuid, text, integer, integer, integer) to service_role;",
      "revoke all on function private.delete_account_now(uuid) from public, anon, authenticated, service_role;",
      "revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;",
    ]);
    for (const line of grants.slice(0, 2)) expect(migration("20261220120000_review_account.sql")).toContain(line);
    expect(migration("20261223100000_delete_account_identities_first.sql")).toContain(grants[2]);
    expect(migration("20261223150000_stop_in_deletion_order.sql")).toContain(grants[3]);
    expect(status).not.toMatch(/^\s*(create|drop) (table|trigger|policy)\b/im);
    expect(status).not.toMatch(/^create (or replace )?function public\.take_request\(/m);
  });
});

// USE-395: what an account can add has an upper bound. These copies each keep
// the rest of their source.
describe("20261223210000_account_record_bounds.sql", () => {
  const bounds = migration("20261223210000_account_record_bounds.sql");
  // Kept if it runs out of time, and never held up by a failure.
  const LEFT_FOR_LATER = " exception when query_canceled then return next; return; when others then null; end;";
  const CLEAN_UP =
    " perform pg_catalog.set_config('enable_nestloop', 'off', true);" +
    " begin execute $q$ delete from auth.refresh_tokens where id = any (array(select t.id from auth.refresh_tokens t" +
    " join (select n.session_id, max(n.id) as id from auth.refresh_tokens n where n.revoked group by n.session_id) newest" +
    " on newest.session_id = t.session_id and t.id < newest.id" +
    " where t.revoked and t.updated_at < pg_catalog.now() - interval '24 hours'" +
    " limit 10000 for update of t skip locked)) $q$;" +
    " execute $q$ delete from auth.refresh_tokens where id = any (array(select t.id from auth.refresh_tokens t" +
    " join (select r.session_id, r.id from (select n.session_id, n.id, pg_catalog.row_number() over (partition by n.session_id order by n.id desc) as place" +
    " from auth.refresh_tokens n where not n.revoked) r where r.place = 20) twentieth" +
    " on twentieth.session_id = t.session_id and t.id < twentieth.id" +
    " where not t.revoked and t.updated_at < pg_catalog.now() - interval '24 hours'" +
    " limit 10000 for update of t skip locked)) $q$;" +
    " execute $q$ delete from auth.mfa_challenges where id = any (array(select c.id from auth.mfa_challenges c where c.created_at < pg_catalog.now() - interval '24 hours'" +
    " limit 10000 for update skip locked)) $q$;" +
    LEFT_FOR_LATER +
    " begin execute $q$ delete from auth.flow_state where id = any (array(select f.id from auth.flow_state f where f.created_at < pg_catalog.now() - interval '24 hours'" +
    " limit 10000 for update skip locked)) $q$;" +
    LEFT_FOR_LATER +
    " begin execute $q$ update auth.sessions s set user_agent = pg_catalog.left(s.user_agent, 500)" +
    " where s.id = any (array(select l.id from auth.sessions l where pg_catalog.octet_length(l.user_agent) > 2000" +
    " limit 10000 for update skip locked)) $q$;" +
    LEFT_FOR_LATER;
  const SIZES =
    " v_text_new := coalesce(pg_catalog.octet_length(p_extracted_text_sealed), 0) + coalesce(pg_catalog.pg_column_size(p_text_words), 0);" +
    " select coalesce(pg_catalog.sum(s.bytes) filter (where s.item_id = v_job.item_id), 0), coalesce(pg_catalog.sum(s.bytes) filter (where s.item_id <> v_job.item_id), 0)" +
    " into v_text_own, v_text_others from (select c.item_id, coalesce(pg_catalog.octet_length(c.extracted_text_sealed), 0) + coalesce(pg_catalog.pg_column_size(c.text_words), 0) as bytes" +
    " from public.item_content c where c.user_id = v_job.user_id) s;" +
    " v_text_full := v_text_new > v_text_own and v_text_others + v_text_new > c_page_text_max;";

  it.each([
    ["public.check_capacity", "20261223000000_small_images.sql", [[CLEAN_UP, ""]]],
    [
      "public.complete_enrich_job",
      "20261223180000_shared_title.sql",
      [
        [" c_page_text_max constant bigint := 104857600;", ""],
        [" v_text_new bigint; v_text_own bigint; v_text_others bigint; v_text_full boolean := false;", ""],
        [SIZES, ""],
        ["extracted_text_sealed = case when v_text_full then c.extracted_text_sealed else p_extracted_text_sealed end,", "extracted_text_sealed = p_extracted_text_sealed,"],
        ["text_words = case when v_text_full then c.text_words else p_text_words end,", "text_words = p_text_words,"],
        ["words_version = case when v_text_full and c.text_words is not null then least(c.words_version, p_words_version) else p_words_version end", "words_version = p_words_version"],
        ["case when v_text_full then null else p_extracted_text_sealed end", "p_extracted_text_sealed"],
        ["case when v_text_full then null else p_text_words end", "p_text_words"],
      ],
    ],
  ] as const)("copies %s from %s, changing only what holds the bound", (name, source, changes) => {
    let copy = code(definition(bounds, name));
    for (const [made, was] of changes) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration(source), name)));
  });
});

// USE-398: an account's writes have a pace. The file rule keeps the rest of
// its source.
describe("20261223220000_write_pace.sql", () => {
  it("copies private.file_limit_check from 20261223210000_account_record_bounds.sql, adding only the count", () => {
    const copy = code(definition(migration("20261223220000_write_pace.sql"), "private.file_limit_check"));
    const added = " if coalesce(auth.jwt() ->> 'role', '') = 'authenticated' then perform private.take_write_pace(auth.uid(), v_details, 2, 0); end if;";
    expect(copy.split(added).length - 1).toBe(1);
    expect(copy.replace(added, "")).toBe(code(definition(migration("20261223210000_account_record_bounds.sql"), "private.file_limit_check")));
  });
});

/** The migrations that define `search_sealed_items`, oldest first. */
function searchMadeBy(): string[] {
  const files = readdirSync(path.join(process.cwd(), "supabase", "migrations")).filter((file) => file.endsWith(".sql"));
  return files.sort().filter((file) => /^create (or replace )?function public\.search_sealed_items\(/m.test(migration(file)));
}

const SEARCH_SIGNATURE = "public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)";
const SEARCH_GRANTS = `revoke execute on function ${SEARCH_SIGNATURE}\n  from public, anon, authenticated, service_role;\ngrant execute on function ${SEARCH_SIGNATURE}\n  to authenticated;`;

// USE-261: search finds a link marked "don't analyze" by the title its
// sharing app sent, too. One condition, and the rest of the function word
// for word, comments included, with its grants.
describe("20261223230000_shared_title_not_analyzed.sql", () => {
  const shown = migration("20261223230000_shared_title_not_analyzed.sql");
  const source = migration("20261223180000_shared_title.sql");
  const name = "public.search_sealed_items";

  it("copies search_sealed_items, changing only which links show their shared title", () => {
    const made = "and (i.read_failure is not null or (i.skip_ai and i.status = 'ready'))";
    const was = "and i.read_failure is not null";
    const copy = definition(shown, name);
    expect(copy.split(made).length - 1).toBe(1);
    expect(copy.replace(made, was)).toBe(definition(source, name).replace(/^create function/, "create or replace function"));
  });

  it("was the newest definition of it before USE-92's, so the copy is of its latest body then", () => {
    expect(searchMadeBy().slice(-3, -1)).toEqual(["20261223180000_shared_title.sql", "20261223230000_shared_title_not_analyzed.sql"]);
  });

  it("keeps its grants, and changes nothing else but the column's comment", () => {
    expect(shown).toContain(SEARCH_GRANTS);
    expect(source).toContain(SEARCH_GRANTS);
    const outside = shown.replace(definition(shown, name), "").replace(SEARCH_GRANTS, "");
    expect(code(outside).trim()).toMatch(/^comment on column public\.items\.shared_title_sealed is '(?:[^']|'')*';$/);
  });
});

// USE-92: a row found by meaning alone, under the close mark, is marked loose.
// Three additions, and the rest of the function word for word, comments
// included, with its grants.
describe("20261223250000_search_loose_meaning.sql", () => {
  const marked = migration("20261223250000_search_loose_meaning.sql");
  const source = migration("20261223230000_shared_title_not_analyzed.sql");
  const name = "public.search_sealed_items";

  it("copies search_sealed_items, adding only the close mark and the marker", () => {
    const added = [
      "  -- Halfway between the floor and the strong mark, never above the strong\n" +
        "  -- mark. Under it, an item found by meaning alone is marked loose (USE-92).\n" +
        "  v_close   double precision;\n",
      "  v_close := least(v_floor + v_span / 2, v_strong);\n",
      ",\n           case when p.by_meaning and (p.in_title or p.in_about or p.in_body or p.in_note or p.in_link) is not true\n" +
        "                     and p.similarity < v_close\n" +
        "                then 'loose' end",
    ];
    let copy = definition(marked, name);
    for (const part of added) {
      expect(copy.split(part).length - 1, part).toBe(1);
      copy = copy.replace(part, "");
    }
    expect(copy).toBe(definition(source, name));
  });

  it("is the newest definition of it, so the copy is of its latest body", () => {
    expect(searchMadeBy().slice(-2)).toEqual(["20261223230000_shared_title_not_analyzed.sql", "20261223250000_search_loose_meaning.sql"]);
  });

  it("keeps its grants, and changes nothing else", () => {
    expect(marked).toContain(SEARCH_GRANTS);
    const outside = marked.replace(definition(marked, name), "").replace(SEARCH_GRANTS, "");
    expect(code(outside).trim()).toBe("");
  });
});

// USE-416: the two counts of an account's files read them another way. What
// they count, the bucket, the folder and the name left out, stays the same.
describe("20261223240000_own_folder_only.sql", () => {
  const own = migration("20261223240000_own_folder_only.sql");
  const inOrder = [
    [" set enable_sort = off", ""],
    [' order by o.name collate "C" offset 0) f', ""],
  ];

  it.each([
    ["private.folder_bytes", "20261209070000_file_limit.sql", [["object_bytes(f.metadata)", "object_bytes(o.metadata)"], ["from (select o.metadata from storage.objects o", "from storage.objects o"]]],
    ["private.folder_files", "20261223210000_account_record_bounds.sql", [["from (select 1 from storage.objects o", "from storage.objects o"]]],
  ])("copies %s from %s, changing only how it reads the files", (name, source, changes) => {
    let copy = code(definition(own, name));
    for (const [made, was] of [...changes, ...inOrder]) {
      expect(copy.split(made).length - 1, made).toBe(1);
      copy = copy.replace(made, was);
    }
    expect(copy).toBe(code(definition(migration(source), name)));
  });

  it("changes nothing but the two functions, and no API role may run either", () => {
    const statements = own.replace(/^--.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "").split(";").map((part) => part.trim().split("\n")[0]).filter(Boolean);
    expect(statements).toEqual([
      "create or replace function private.folder_bytes(p_user_id uuid, p_except text)",
      "revoke all on function private.folder_bytes(uuid, text) from public, anon, authenticated, service_role",
      "create or replace function private.folder_files(p_user_id uuid, p_except text)",
      "revoke all on function private.folder_files(uuid, text) from public, anon, authenticated, service_role",
    ]);
  });
});
