import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { admin, anon, createAccount, deleteAccount, signInWithCode } from "./helpers";

// USE-109, threats 24, 66 and 278: the owner's weekly totals,
// private.weekly_counts(), run in the SQL Editor, and the one new count behind
// them, each account's searches each day (usage.searches), which take_request
// adds to. Nobody but the database owner may run the totals, and nobody may
// see another account's count; the totals show nothing for fewer than 5
// accounts.
//
// Runs alone (tests/db/stack-alone.json): it marks the one review account on
// the stack, and the totals count every account on it. Its accounts are made
// 30 to 40 weeks ago, where no other test file makes one.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 3, onnotice: () => {} });

const DAY_MS = 86_400_000;
/** A UTC date, `YYYY-MM-DD`, moved by `days`. */
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Run and keep the error code instead of throwing. */
const outcome = (run: Promise<string>) => run.catch((error: { code?: string }) => `error:${error.code ?? "unknown"}`);

afterAll(() => sql.end());

type Signed = { id: string; client: SupabaseClient };

async function signedIn(name: string): Promise<Signed> {
  const email = `weekly-${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  return { id, client: await signInWithCode(email) };
}

/** As the Data API runs a signed-in person's statement. */
function asPerson<T>(user: Signed, run: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    return run(tx);
  }) as Promise<T>;
}

const searchesOn = async (id: string, day: string) =>
  Number((await sql`select coalesce(sum(searches), 0)::int as n from public.usage where user_id = ${id} and day = ${day}::date`)[0].n);
const utcToday = async () => (await sql`select ((now() at time zone 'utc')::date)::text as day`)[0].day as string;

describe("who can run the weekly totals (threat 278)", () => {
  let a: Signed;
  let b: Signed;

  beforeAll(async () => {
    a = await signedIn("reader-a");
    b = await signedIn("reader-b");
  });

  afterAll(async () => {
    await deleteAccount(a.id);
    await deleteAccount(b.id);
  });

  it("is reached by no API role, signed in, signed out or with the service key, whichever schema is asked", async () => {
    for (const [who, client] of [["A", a.client], ["B", b.client], ["a visitor", anon], ["the service key", admin]] as const) {
      for (const [where, call] of [
        ["public", () => client.rpc("weekly_counts")],
        ["private", () => client.schema("private").rpc("weekly_counts")],
      ] as const) {
        const { data, error } = await call();
        expect(error, `${who}, ${where}`).not.toBeNull();
        expect(data, `${who}, ${where}`).toBeNull();
      }
    }
  });

  it("may be run by its owner and no other role, and a signed-in person's own call is refused", async () => {
    const roles = ["anon", "authenticated", "service_role", "authenticator", "supabase_auth_admin", "tuckaway_backup"];
    const rows = await sql`
      select r.role, has_function_privilege(r.role, 'private.weekly_counts(integer)', 'execute') as allowed
        from unnest(${roles}::text[]) as r(role) order by r.role`;
    expect(rows.map((row) => ({ ...row }))).toEqual([...roles].sort().map((role) => ({ role, allowed: false })));
    // The owner, which the SQL Editor runs as, can: so the refusals above are about privileges.
    const [own] = await sql`select has_function_privilege(current_user, 'private.weekly_counts(integer)', 'execute') as allowed`;
    expect(own.allowed).toBe(true);
    const called = asPerson(a, async (tx) => {
      await tx`select * from private.weekly_counts()`;
      return "ran";
    });
    expect(await outcome(called)).toBe("error:42501");
  });
});

describe("each account's searches each day (usage.searches)", () => {
  let a: Signed;
  let b: Signed;

  beforeAll(async () => {
    a = await signedIn("searches-a");
    b = await signedIn("searches-b");
  });

  afterAll(async () => {
    await deleteAccount(a.id);
    await deleteAccount(b.id);
  });

  const take = (user: Signed, kind: string, perMinute: number) => user.client.rpc("take_request", { p_kind: kind, p_per_minute: perMinute, p_per_day: 1000 });

  it("gains one on the caller's own UTC day for each search take_request lets through, and nothing for a refused one or another kind", async () => {
    const today = await utcToday();
    // Two a minute: the third is refused, and counted as a request only.
    const answers = [];
    for (let n = 0; n < 3; n++) answers.push((await take(a, "search", 2)).data?.allowed);
    expect(answers).toEqual([true, true, false]);
    for (const kind of ["item", "export", "capture"]) expect((await take(a, kind, 100)).data?.allowed, kind).toBe(true);
    expect((await take(b, "search", 100)).data?.allowed).toBe(true);
    expect(await searchesOn(a.id, today)).toBe(2);
    expect(await searchesOn(b.id, today)).toBe(1);
  });

  it("is read by its own account only, by nobody signed out, and written by no signed-in person, through the API or in SQL", async () => {
    const day = "2026-01-05";
    await sql`insert into public.usage (user_id, day, searches) values (${a.id}, ${day}, 3), (${b.id}, ${day}, 5)`;
    // Each sees its own row for the day, and none of the other's: both rows are there, for the owner.
    for (const [who, own, count] of [
      [a, a.id, 3],
      [b, b.id, 5],
    ] as const) {
      const seen = await who.client.from("usage").select("user_id, day, searches");
      expect(seen.error).toBeNull();
      expect(seen.data!.length).toBeGreaterThan(0);
      expect(seen.data!.every((row) => row.user_id === own)).toBe(true);
      expect(seen.data!.find((row) => row.day === day)?.searches).toBe(count);
      expect(await searchesOn(own, day)).toBe(count);
    }
    const signedOut = await anon.from("usage").select("user_id, searches");
    expect(signedOut.error?.code).toBe("42501");
    expect(signedOut.data).toBeNull();
    const signedOutInSql = sql.begin(async (tx) => {
      await tx`set local role anon`;
      await tx`select searches from public.usage`;
      return "ran";
    });
    expect(await outcome(signedOutInSql as Promise<string>)).toBe("error:42501");

    const inserted = await a.client.from("usage").insert({ user_id: a.id, day: "2026-01-06", searches: 1 });
    expect(inserted.error?.code).toBe("42501");
    const updated = await a.client.from("usage").update({ searches: 100 }).eq("user_id", a.id);
    expect(updated.error?.code).toBe("42501");
    const insertedInSql = asPerson(a, async (tx) => {
      await tx`insert into public.usage (user_id, day, searches) values (${a.id}, '2026-01-07', 1)`;
      return "ran";
    });
    expect(await outcome(insertedInSql)).toBe("error:42501");
    const updatedInSql = asPerson(a, async (tx) => {
      await tx`update public.usage set searches = 100 where user_id = ${a.id}`;
      return "ran";
    });
    expect(await outcome(updatedInSql)).toBe("error:42501");
    expect(await searchesOn(a.id, day)).toBe(3);
  });
});

describe("the weekly totals, from accounts made 30 to 40 weeks ago", () => {
  /** Every account made here, and their addresses, to clean up and to look for in the answers. */
  const ids: string[] = [];
  const emails: string[] = [];
  /** This week's Monday by the database's clock in UTC, and the Monday 40 weeks before it. */
  let monday: string;
  let base: string;
  let previousReview: string | null = null;
  let deleted: string;
  let noTermsEmail: string;
  const week = (k: number) => shift(base, 7 * k);

  /** An account as the sign-up page leaves it: made at `at`, with a terms record, and signed in to then. */
  async function account(at: string, { terms = true, signedIn = true }: { terms?: boolean; signedIn?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    const email = `weekly-fixture-${id}@example.test`;
    const meta = terms ? { provider: "email", providers: ["email"], tuckaway_terms: "2026-12-20" } : { provider: "email", providers: ["email"] };
    await sql`
      insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, last_sign_in_at, raw_app_meta_data, raw_user_meta_data)
      values ('00000000-0000-0000-0000-000000000000', ${id}, 'authenticated', 'authenticated', ${email}, ${at}::timestamptz, ${at}::timestamptz,
              ${signedIn ? at : null}::timestamptz, ${sql.json(meta)}, '{}'::jsonb)`;
    ids.push(id);
    emails.push(email);
    return id;
  }

  /** One day of an account's counts. */
  const record = (id: string, day: string, { captures = 0, searches = 0, imported = 0 }: { captures?: number; searches?: number; imported?: number }) =>
    sql`insert into public.usage (user_id, day, captures, searches, imported) values (${id}, ${day}::date, ${captures}, ${searches}, ${imported})`;

  /**
   * People made on the Wednesday of week `k`, each saving one item on the
   * given days after the day they were made: the second week is days 7 to 13.
   * `importedOnly` more import 3 items on day 8 and save none.
   */
  async function cohort(k: number, saveDays: number[], importedOnly = 0) {
    const first = shift(week(k), 2);
    for (const after of saveDays) await record(await account(`${first}T12:00:00Z`), shift(first, after), { captures: 1 });
    for (let n = 0; n < importedOnly; n++) await record(await account(`${first}T12:00:00Z`), shift(first, 8), { imported: 3 });
  }

  type Row = { week_starting: string; new_accounts: string; saving_accounts: string; items_saved: string; searches: string; second_week: string };

  /** The totals for 52 weeks, by week, in the session's time zone `zone`. */
  async function totals(zone = "UTC"): Promise<Map<string, Row>> {
    const rows = await sql.begin(async (tx) => {
      await tx`select set_config('timezone', ${zone}, true)`;
      return tx<Row[]>`select week_starting::text as week_starting, new_accounts, saving_accounts, items_saved, searches, second_week from private.weekly_counts(52)`;
    });
    return new Map(rows.map((row) => [row.week_starting, { ...row }]));
  }

  beforeAll(async () => {
    // Accounts a run that stopped part way left behind.
    await sql`delete from auth.users where email like 'weekly-fixture-%@example.test'`;
    // One review account a stack: set aside one that is marked, and mark it again at the end.
    const [marked] = await sql`select u.email from private.review_account r join auth.users u on u.id = r.user_id`;
    previousReview = (marked?.email as string | undefined) ?? null;
    if (previousReview) await sql`select private.unmark_review_account()`;

    monday = (await sql`select ((date_trunc('week', now() at time zone 'utc'))::date)::text as monday`)[0].monday as string;
    base = shift(monday, -280);

    // Second week, read in the row two weeks after each cohort's week. The
    // days are uneven so that a window a day early or late, or imports
    // counted as saves, changes the answer.
    await cohort(0, [7, 7, 7, 7, 7, 7, 7, 7, 7]); // 9 made, all kept: hidden
    await cohort(1, [7, 7, 7, 7, 13, 6, 6, 6, 14], 1); // 10 made, 5 kept
    await cohort(2, [7, 7, 7, 13, 14, 14, 14, 14, 14, 14]); // 10 made, 4 kept
    await cohort(3, [7, 7, 7, 7, 7, 13, 14, 14, 14, 14]); // 10 made, 6 kept

    // Week 6: 4 people, all saving and searching.
    for (let n = 0; n < 4; n++) await record(await account(`${shift(week(6), 2)}T12:00:00Z`), shift(week(6), 3), { captures: 1, searches: 3 });

    // Week 7: 5 people, one of them also importing, and one account of each
    // kind that is never counted, each saving and searching too.
    for (let n = 0; n < 5; n++) await record(await account(`${shift(week(7), 2)}T12:00:00Z`), shift(week(7), 3), { captures: 2, searches: 4, imported: n === 0 ? 50 : 0 });
    const review = await account(`${shift(week(7), 2)}T12:00:00Z`);
    await sql`select private.mark_review_account(${emails[ids.indexOf(review)]})`;
    const noTerms = await account(`${shift(week(7), 2)}T12:00:00Z`, { terms: false });
    noTermsEmail = emails[ids.indexOf(noTerms)];
    const neverSignedIn = await account(`${shift(week(7), 2)}T12:00:00Z`, { signedIn: false });
    for (const id of [review, noTerms, neverSignedIn]) await record(id, shift(week(7), 3), { captures: 7, searches: 7 });

    // Weeks 8 and 9: 4 people each on Wednesday, one more on week 8's last
    // minute and one on week 9's first instant. In week 8 all 5 save and 4
    // search; in week 9, 4 save and all 5 search.
    for (let n = 0; n < 4; n++) await record(await account(`${shift(week(8), 2)}T12:00:00Z`), shift(week(8), 2), { captures: 1, searches: 2 });
    await record(await account(`${shift(week(8), 6)}T23:59:00Z`), shift(week(8), 6), { captures: 1 });
    for (let n = 0; n < 4; n++) await record(await account(`${shift(week(9), 2)}T12:00:00Z`), shift(week(9), 2), { captures: 1, searches: 1 });
    await record(await account(`${week(9)}T00:00:00Z`), week(9), { searches: 1 });

    // Week 10: 5 people saving, one of whom is deleted in a test below.
    for (let n = 0; n < 5; n++) await record(await account(`${shift(week(10), 2)}T12:00:00Z`), shift(week(10), 4), { captures: 1 });
    deleted = ids.at(-1)!;
  });

  afterAll(async () => {
    // Their usage rows and the review mark go with them.
    await sql`delete from auth.users where id = any(${ids}::uuid[])`;
    if (previousReview) await sql`select private.mark_review_account(${previousReview})`;
  });

  it("shows the last complete weeks, newest first, never the current one, and holds the number of weeks to 1 to 52", async () => {
    const weeksOf = async (weeks: number | null | undefined) => {
      const rows =
        weeks === undefined
          ? await sql`select ((date_trunc('week', now() at time zone 'utc'))::date)::text as monday, w.week_starting::text as week from private.weekly_counts() w`
          : await sql`select ((date_trunc('week', now() at time zone 'utc'))::date)::text as monday, w.week_starting::text as week from private.weekly_counts(${weeks}::integer) w`;
      const now = rows[0].monday as string;
      return rows.map((row, n) => {
        // Each row is the week before the one above it, the first the week before this one.
        expect(row.week).toBe(shift(now, -7 * (n + 1)));
        return row.week as string;
      });
    };
    expect(await weeksOf(undefined)).toHaveLength(8);
    expect(await weeksOf(null)).toHaveLength(8);
    expect(await weeksOf(1)).toHaveLength(1);
    expect(await weeksOf(0)).toHaveLength(1);
    expect(await weeksOf(-3)).toHaveLength(1);
    expect(await weeksOf(52)).toHaveLength(52);
    expect(await weeksOf(53)).toHaveLength(52);
    expect(await weeksOf(1000)).toHaveLength(52);
  });

  it("counts an account made on Sunday 23:59 UTC in that week and one made on Monday 00:00 UTC in the next, whatever the session's time zone", async () => {
    for (const zone of ["UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      const rows = await totals(zone);
      expect(rows.get(week(8))?.new_accounts, zone).toBe("5");
      expect(rows.get(week(9))?.new_accounts, zone).toBe("5");
    }
  });

  it("shows a number for 5 accounts or more and `under 5` below, and items and searches only when 5 or more saved or searched", async () => {
    const rows = await totals();
    expect(rows.get(week(6))).toMatchObject({ new_accounts: "under 5", saving_accounts: "under 5", items_saved: "hidden", searches: "hidden" });
    expect(rows.get(week(7))).toMatchObject({ new_accounts: "5", saving_accounts: "5", items_saved: "10", searches: "20" });
    // Each threshold on its own: 5 saved and 4 searched, then 4 saved and 5 searched.
    expect(rows.get(week(8))).toMatchObject({ saving_accounts: "5", items_saved: "5", searches: "hidden" });
    expect(rows.get(week(9))).toMatchObject({ saving_accounts: "under 5", items_saved: "hidden", searches: "5" });
    // The cohorts' own weeks: more than 5 made, as numbers.
    expect([0, 1, 2, 3].map((k) => rows.get(week(k))?.new_accounts)).toEqual(["9", "10", "10", "10"]);
  });

  it("shows the second week exactly only when at least 5 kept saving and at least 5 stopped", async () => {
    const rows = await totals();
    expect(rows.get(week(2))?.second_week).toBe("hidden");
    expect(rows.get(week(3))?.second_week).toBe("5 of 10");
    expect(rows.get(week(4))?.second_week).toBe("under 5 of 10");
    expect(rows.get(week(5))?.second_week).toBe("at least 6 of 10");
  });

  it("leaves out the review account, an account with no terms record, a sign-up never signed in to, and imported items", async () => {
    // Week 7 holds 5 people, who saved 2 each and imported 50 between them,
    // and the three accounts that saved 7 and searched 7 each: one of them
    // counted would make 6 accounts, more items or more searches.
    expect((await sql`select count(*)::int as n from private.review_account`)[0].n).toBe(1);
    expect((await totals()).get(week(7))).toMatchObject({ new_accounts: "5", saving_accounts: "5", items_saved: "10", searches: "20" });
  });

  // The owner runs the README's check with their own address to see whether
  // their account is counted (an account made before sign-ups opened, or
  // with `pnpm owner:create`, has no terms record), and its statement to
  // leave it out when it is.
  it("has the README's check of one's own account say `true` for an account the sign-up page made and `false` for one without the terms record, and its statement leave out that one account", async () => {
    const readme = readFileSync(fileURLToPath(new URL("../../README.md", import.meta.url)), "utf8");
    const checks = readme
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("select raw_app_meta_data ? 'tuckaway_terms' as counted from auth.users"));
    expect(checks).toHaveLength(1);
    expect(checks[0].split("'you@example.com'")).toHaveLength(2);
    const counted = async (email: string) => (await sql.unsafe(checks[0].replace("'you@example.com'", `'${email}'`))).map((row) => row.counted);
    expect(await counted(emails[0])).toEqual([true]);
    expect(await counted(emails[0].toUpperCase())).toEqual([true]);
    expect(await counted(noTermsEmail)).toEqual([false]);

    const removals = readme
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("update auth.users set raw_app_meta_data = raw_app_meta_data - 'tuckaway_terms'"));
    expect(removals).toHaveLength(1);
    expect(removals[0].split("'you@example.com'")).toHaveLength(2);
    // An account made this week, which no week shown holds, so the totals the other cases read stay as they are.
    const own = await account(`${monday}T00:00:00Z`);
    const ownEmail = emails[ids.indexOf(own)];
    const before = await sql`select id, raw_app_meta_data from auth.users where id = any(${ids}::uuid[]) and id <> ${own} order by id`;
    expect(await counted(ownEmail)).toEqual([true]);
    await sql.unsafe(removals[0].replace("'you@example.com'", `'${ownEmail}'`));
    expect(await counted(ownEmail)).toEqual([false]);
    const [left] = await sql`select raw_app_meta_data from auth.users where id = ${own}`;
    expect(left.raw_app_meta_data).toEqual({ provider: "email", providers: ["email"] });
    expect(await sql`select id, raw_app_meta_data from auth.users where id = any(${ids}::uuid[]) and id <> ${own} order by id`).toEqual(before);
  });

  it("drops a deleted account out of past weeks", async () => {
    expect((await totals()).get(week(10))).toMatchObject({ new_accounts: "5", saving_accounts: "5", items_saved: "5" });
    expect((await sql`select private.delete_account_now(${deleted}::uuid) as answer`)[0].answer).toBe("deleted");
    expect((await totals()).get(week(10))).toMatchObject({ new_accounts: "under 5", saving_accounts: "under 5", items_saved: "hidden" });
  });

  it("answers six columns, a date and five of counts and words, and never an id or an address", async () => {
    const rows = await sql`select * from private.weekly_counts(52)`;
    expect(rows).toHaveLength(52);
    expect(rows.columns.map((column) => [column.name, column.type])).toEqual([
      ["week_starting", 1082],
      ["new_accounts", 25],
      ["saving_accounts", 25],
      ["items_saved", 25],
      ["searches", 25],
      ["second_week", 25],
    ]);
    const shapes = /^(\d+|under 5|hidden|under 5 of \d+|at least \d+ of \d+|\d+ of \d+)$/;
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (column === "week_starting") continue;
        expect(value, column).toMatch(shapes);
      }
      const cells = Object.values(row).map(String).join(" ");
      for (const name of [...ids, ...emails]) expect(cells).not.toContain(name);
    }
  });
});
