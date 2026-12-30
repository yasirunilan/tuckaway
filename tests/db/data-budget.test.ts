import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { createQueue } from "@/lib/worker/queue";

import { seededRandom } from "../fixtures/word-cases";
import { admin, anon, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, signInWithCode, waiterOf, type TestUser } from "./helpers";

// Each account's image allowance per billing cycle (USE-166, decision 145,
// threat 240): what counts against it (the image route's sent units and the
// worker's file reads), where it is refused (the route's first count and the
// worker's question before a read), who can call what, the cycle it starts
// again at, and that no account reaches or changes another's. The image
// route's own replies are in tests/db/image-route.test.ts, and since USE-183
// its file's own count, which is refused at the allowance too, in
// tests/db/image-file-count.test.ts.
//
// This file changes the one allowance and the cycle day every account's
// count is read against, and adds to the one count of the cycle, so it runs
// alone (tests/db/stack-alone.json).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });
const queue = createQueue(admin);

const UNIT = 262_144;
const MB = 1_000_000;
const NO_LIMIT = 9_999_999;

let a: TestUser;
let b: TestUser;
const made: string[] = [];
let saved: { account_budget_mb: number; cycle_day: number; counting_from: string };

beforeAll(async () => {
  [saved] = (await sql`select account_budget_mb, cycle_day, counting_from::text from private.capacity`) as unknown as [typeof saved];
  // As in tests/db/capacity.test.ts: a project long past its push, where cycle_day alone gives the cycle.
  await sql`update private.capacity set counting_from = '2000-01-01'`;
  a = await createUserWithData("allowance-a");
  b = await createUserWithData("allowance-b");
  await parkQueuedJobs(a, b);
});

afterAll(async () => {
  try {
    await sql`update private.capacity set account_budget_mb = ${saved.account_budget_mb}, cycle_day = ${saved.cycle_day}, counting_from = ${saved.counting_from}::date`;
    await deleteUser(a);
    await deleteUser(b);
    for (const id of made) await deleteAccount(id);
  } finally {
    await sql.end();
  }
});

beforeEach(async () => {
  await sql`update private.capacity set account_budget_mb = 300, cycle_day = 1`;
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

type Units = { allowed: boolean; retry_after_seconds: number; budget_resets_at: string | null };
/** A direct call with limits of the caller's choosing, as a script could make. */
async function take(user: { client: TestUser["client"] }, rate: number, sent: number, perDay = NO_LIMIT) {
  const { data, error } = await user.client.rpc("take_image_units", { p_units: rate, p_sent_units: sent, p_per_minute: NO_LIMIT, p_per_day: perDay });
  return { units: (Array.isArray(data) ? data[0] : data) as Units, error };
}
const countRead = (userId: string | null, bytes: number) => admin.rpc("count_file_read", { p_user_id: userId, p_bytes: bytes });
const fileBudget = async (userId: string) => {
  const { data, error } = await admin.rpc("file_read_budget", { p_user_id: userId });
  if (error) throw new Error(`file_read_budget: ${error.code}`);
  return data as string | null;
};
type Mine = { used_bytes: number; budget_bytes: number; resets_at: string; reached: boolean };
async function mine(user: { client: TestUser["client"] }): Promise<Mine> {
  const { data, error } = await user.client.rpc("data_budget_for_me");
  if (error) throw new Error(`data_budget_for_me: ${error.code}`);
  return data[0];
}
type Row = { month_start: string; month_units: string; month_read_bytes: string; day_count: number; sent_day_units: number | null };
async function row(user: { id: string }): Promise<Row | null> {
  const [found] = await sql<Row[]>`
    select month_start::text, month_units::text, month_read_bytes::text, day_count, sent_day_units
      from private.request_counts where user_id = ${user.id} and kind = 'image'`;
  return found ? { ...found } : null;
}
/** The moment the counts next start again, as the database works it out for today. */
const turnover = async () => new Date((await sql`select private.capacity_turnover_after((now() at time zone 'utc')::date) as at`)[0].at).toISOString();
/** The cycle's count on the capacity row: the worker's reads and departed accounts' units. */
const counted = async () => Number((await sql`select coalesce(counted_cycle_bytes, 0)::text as bytes from private.capacity`)[0].bytes);
/** A signed-in account of its own, with no items, for a test that deletes it. */
async function signedIn(name: string) {
  const email = `${name}-${randomUUID()}@example.com`;
  const id = await createAccount(email);
  made.push(id);
  return { id, client: await signInWithCode(email) };
}

describe("one account and another (CLAUDE.md rule 1)", () => {
  it("counts A's units and reads on A's row only, and shows B only B's figures", async () => {
    expect((await take(a, 1, 0)).error).toBeNull();
    expect((await take(a, 0, 2)).error).toBeNull();
    expect((await countRead(a.id, 5000)).error).toBeNull();
    expect(await row(a)).toMatchObject({ month_units: "2", month_read_bytes: "5000", day_count: 1 });
    expect(await row(b)).toBeNull();

    expect(await mine(a)).toMatchObject({ used_bytes: 2 * UNIT + 5000, budget_bytes: 300 * MB, reached: false });
    expect(await mine(b)).toMatchObject({ used_bytes: 0, budget_bytes: 300 * MB, reached: false });
  });

  it("refuses A at its allowance and leaves B to read, in the route's count and the worker's question", async () => {
    await sql`update private.capacity set account_budget_mb = 10`;
    expect((await countRead(a.id, 10 * MB)).error).toBeNull();
    expect((await take(a, 1, 0)).units.allowed).toBe(false);
    expect(await fileBudget(a.id)).not.toBeNull();
    expect((await mine(a)).reached).toBe(true);

    expect((await take(b, 1, 0)).units).toEqual({ allowed: true, retry_after_seconds: 0, budget_resets_at: null });
    expect(await fileBudget(b.id)).toBeNull();
    expect(await mine(b)).toMatchObject({ used_bytes: 0, reached: false });
  });

  it("leaves A's row alone when another account is deleted", async () => {
    await take(a, 0, 3);
    await countRead(a.id, 7000);
    const before = await row(a);
    const c = await signedIn("allowance-c");
    await take(c, 0, 5);
    await countRead(c.id, 9000);
    expect(await row(c)).not.toBeNull();
    await deleteAccount(c.id);
    expect(await row(c)).toBeNull();
    expect(await row(a)).toEqual(before);
  });
});

describe("who can call what", () => {
  it("lets only the service role ask file_read_budget and count a read, for one named account", async () => {
    for (const client of [anon, a.client]) {
      expect((await client.rpc("file_read_budget", { p_user_id: a.id })).error?.code).toBe("42501");
      expect((await client.rpc("count_file_read", { p_user_id: a.id, p_bytes: 1 })).error?.code).toBe("42501");
    }
    expect(await row(a)).toBeNull();
    expect((await admin.rpc("file_read_budget", { p_user_id: null })).error?.code).toBe("42501");
    // The positive side.
    expect(await fileBudget(a.id)).toBeNull();
    expect((await countRead(a.id, 1)).error).toBeNull();
    expect((await row(a))?.month_read_bytes).toBe("1");
  });

  it("lets only a signed-in session take its own units and read its own allowance, never the service role", async () => {
    expect((await anon.rpc("take_image_units", { p_units: 1, p_sent_units: 0, p_per_minute: 9, p_per_day: 9 })).error?.code).toBe("42501");
    expect((await anon.rpc("data_budget_for_me")).error?.code).toBe("42501");
    expect((await admin.rpc("take_image_units", { p_units: 1, p_sent_units: 0, p_per_minute: 9, p_per_day: 9 })).error?.code).toBe("42501");
    expect((await admin.rpc("data_budget_for_me")).error?.code).toBe("42501");
    expect((await take(a, 1, 0)).error).toBeNull();
    expect((await a.client.rpc("data_budget_for_me")).error).toBeNull();
  });

  it.each([
    [-1, 0],
    [41, 0],
    [0, 41],
    [0, -1],
    [0, 0],
  ])("refuses %i rate and %i sent units, counting nothing", async (rate, sent) => {
    expect((await take(a, rate, sent)).error?.code).toBe("22023");
    expect(await row(a)).toBeNull();
  });

  it("grants no role any new private function, and keeps the new public ones to their one role", async () => {
    const rows = await sql`
      select p.oid::regprocedure::text as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'private' and p.proname in ('capacity_turnover_after', 'data_budget_used', 'data_budget_reached', 'count_image_sent'))
          or (n.nspname = 'public' and p.proname in ('take_image_units', 'file_read_budget', 'data_budget_for_me', 'take_image_request', 'count_file_read', 'take_image_file'))
       order by p.oid::regprocedure::text collate "C"`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { name: "count_file_read(uuid,integer)", anon: false, authenticated: false, service_role: true },
      { name: "data_budget_for_me()", anon: false, authenticated: true, service_role: false },
      { name: "file_read_budget(uuid)", anon: false, authenticated: false, service_role: true },
      { name: "private.capacity_turnover_after(date)", anon: false, authenticated: false, service_role: false },
      { name: "private.capacity_turnover_after(date,smallint)", anon: false, authenticated: false, service_role: false },
      { name: "private.count_image_sent(uuid,integer)", anon: false, authenticated: false, service_role: false },
      { name: "private.data_budget_reached(uuid)", anon: false, authenticated: false, service_role: false },
      { name: "private.data_budget_used(uuid,date)", anon: false, authenticated: false, service_role: false },
      { name: "take_image_file(uuid,text,integer,integer)", anon: false, authenticated: true, service_role: false },
      { name: "take_image_request(integer,integer,integer)", anon: false, authenticated: true, service_role: false },
      { name: "take_image_units(integer,integer,integer,integer)", anon: false, authenticated: true, service_role: false },
    ]);
  });
});

describe("at the allowance", () => {
  it("refuses the route's first count with the turnover, still counts its rate, and still counts a file's sent units", async () => {
    await sql`update private.capacity set account_budget_mb = 10`;
    expect((await countRead(a.id, 10 * MB)).error).toBeNull();
    const at = await turnover();

    const { units } = await take(a, 1, 0);
    expect(units.allowed).toBe(false);
    expect(new Date(units.budget_resets_at!).toISOString()).toBe(at);
    expect(Math.abs(units.retry_after_seconds - (Date.parse(at) - Date.now()) / 1000)).toBeLessThan(5);
    expect((await row(a))?.day_count).toBe(1);
    expect(new Date((await fileBudget(a.id))!).toISOString()).toBe(at);
    expect(await mine(a)).toMatchObject({ used_bytes: 10 * MB, budget_bytes: 10 * MB, reached: true, resets_at: expect.any(String) });
    expect(new Date((await mine(a)).resets_at).toISOString()).toBe(at);

    // A file already on its way: its sent units count, and the call is not refused for the allowance.
    expect((await take(a, 1, 2)).units).toEqual({ allowed: true, retry_after_seconds: 0, budget_resets_at: null });
    expect(await row(a)).toMatchObject({ month_units: "2", day_count: 2 });
  });

  it("is lifted at once when the owner raises the allowance", async () => {
    await sql`update private.capacity set account_budget_mb = 10`;
    await countRead(a.id, 10 * MB);
    expect((await take(a, 1, 0)).units.allowed).toBe(false);
    await sql`update private.capacity set account_budget_mb = 20`;
    expect((await take(a, 1, 0)).units.allowed).toBe(true);
    expect(await fileBudget(a.id)).toBeNull();
  });

  it("refuses a setting below 10 MB, above 5000 MB, or none", async () => {
    for (const value of [9, 5001]) await expect(sql`update private.capacity set account_budget_mb = ${value}`).rejects.toMatchObject({ code: "23514" });
    await expect(sql`update private.capacity set account_budget_mb = null`).rejects.toMatchObject({ code: "23502" });
    expect((await sql`select account_budget_mb from private.capacity`)[0].account_budget_mb).toBe(300);
  });

  it("is reached through the old app's take_image_request too, with its own words, before it counts anything as sent", async () => {
    await sql`update private.capacity set account_budget_mb = 10`;
    await countRead(a.id, 10 * MB);
    const { data } = await a.client.rpc("take_image_request", { p_units: 1, p_per_minute: NO_LIMIT, p_per_day: NO_LIMIT });
    expect(data.allowed).toBe(false);
    expect(data.retry_after_seconds).toBeGreaterThan(0);
    expect(await row(a)).toMatchObject({ month_units: "0", day_count: 1 });
  });
});

// The owner's decision 2: a 304 sends no file, so it is not counted.
describe("what counts", () => {
  it("counts sent units only: a 304's call adds to the rate and not to the allowance", async () => {
    await take(a, 1, 0);
    expect(await row(a)).toMatchObject({ month_units: "0", day_count: 1 });
    await take(a, 0, 2);
    expect(await row(a)).toMatchObject({ month_units: "2", day_count: 1 });
    await take(a, 1, 0);
    await take(a, 1, 2);
    expect(await row(a)).toMatchObject({ month_units: "4", day_count: 3 });
  });

  // The route's own second call before USE-183, which an app not yet deployed may still make. Since then the route counts a file before it is read (take_image_file), so a refusal reads nothing and counts nothing sent.
  it("take_image_units still counts a file's sent units when its rate units are refused, as the app before USE-183 needs: its file had left storage", async () => {
    expect((await take(a, 1, 0, 2)).units.allowed).toBe(true);
    const refused = (await take(a, 2, 3, 2)).units;
    expect(refused.allowed).toBe(false);
    expect(refused.budget_resets_at).toBeNull();
    expect(await row(a)).toMatchObject({ month_units: "3", day_count: 3 });
  });

  it("counts at most 400 sent units of one account a UTC day, and 400 more the next", async () => {
    for (let call = 0; call < 30; call++) await take(a, 0, 40);
    expect(await row(a)).toMatchObject({ month_units: "400", sent_day_units: 400 });
    // The next UTC day.
    await sql`update private.request_counts set sent_day = sent_day - 1 where user_id = ${a.id} and kind = 'image'`;
    for (let call = 0; call < 30; call++) await take(a, 0, 40);
    expect(await row(a)).toMatchObject({ month_units: "800", sent_day_units: 400 });
  });

  it("holds the old take_image_request to the same 400 a day", async () => {
    for (let call = 0; call < 30; call++) await a.client.rpc("take_image_request", { p_units: 40, p_per_minute: NO_LIMIT, p_per_day: NO_LIMIT });
    expect(await row(a)).toMatchObject({ month_units: "400", sent_day_units: 400 });
  });

  it("never gives anything back when an item and its file are deleted", async () => {
    await take(a, 0, 3);
    await countRead(a.id, 50_000);
    const used = (await mine(a)).used_bytes;
    expect(used).toBe(3 * UNIT + 50_000);
    const { data, error } = await a.client.rpc("delete_item", { p_item_id: a.imageItemId });
    expect(error).toBeNull();
    expect(data).toBeTruthy();
    await admin.storage.from("items").remove([a.filePath]);
    expect((await mine(a)).used_bytes).toBe(used);
  });
});

describe("the cycle", () => {
  it("starts month_units and month_read_bytes again together at the turnover", async () => {
    await take(a, 0, 3);
    await countRead(a.id, 6000);
    // As if they were counted in the cycle before.
    await sql`update private.request_counts set month_start = month_start - 40 where user_id = ${a.id} and kind = 'image'`;
    expect((await mine(a)).used_bytes).toBe(0);
    await take(a, 0, 1);
    expect(await row(a)).toMatchObject({ month_units: "1", month_read_bytes: "0" });

    await sql`update private.request_counts set month_start = month_start - 40 where user_id = ${a.id} and kind = 'image'`;
    await countRead(a.id, 70);
    expect(await row(a)).toMatchObject({ month_units: "0", month_read_bytes: "70" });
  });

  it("keeps the counts of a cycle the owner moved earlier", async () => {
    await take(a, 0, 2);
    await countRead(a.id, 100);
    // A row whose cycle starts after the one cycle_day now gives: counted, and added to.
    await sql`update private.request_counts set month_start = month_start + 5 where user_id = ${a.id} and kind = 'image'`;
    expect((await mine(a)).used_bytes).toBe(2 * UNIT + 100);
    await take(a, 0, 1);
    await countRead(a.id, 1);
    expect(await row(a)).toMatchObject({ month_units: "3", month_read_bytes: "101" });
  });

  it("turns over the moment capacity_cycle_start next changes, for every day of two years and every cycle day", async () => {
    const [result] = await sql`
      with days as (
        select d::date as today, c::smallint as cycle_day
          from generate_series('2027-01-01'::date, '2028-12-31'::date, interval '1 day') d, generate_series(1, 31) c
      ), turns as (
        select today, cycle_day, private.capacity_turnover_after(today, cycle_day) as at from days
      )
      select count(*)::int as checked,
             count(*) filter (where
               at <> ((at at time zone 'utc')::date)::timestamp at time zone 'utc'
               or (at at time zone 'utc')::date <= today
               or private.capacity_cycle_start((at at time zone 'utc')::date - 1, cycle_day) <> private.capacity_cycle_start(today, cycle_day)
               or private.capacity_cycle_start((at at time zone 'utc')::date, cycle_day) = private.capacity_cycle_start(today, cycle_day))::int as wrong
        from turns`;
    // capacity_cycle_start never goes back as the day moves on, so equal ends mean nothing turned over between.
    expect(result).toEqual({ checked: 731 * 31, wrong: 0 });
  });

  it("answers resets_at as the stored cycle day's next turnover", async () => {
    for (const day of [1, 17, 31]) {
      await sql`update private.capacity set cycle_day = ${day}`;
      expect(new Date((await mine(a)).resets_at).toISOString()).toBe(await turnover());
    }
  });
});

// check_capacity never sums month_read_bytes: the worker's reads are in the
// shared count already, and counting them twice would close sign-ups early.
describe("the shared estimate", () => {
  const egress = async () => (await queue.checkCapacity({ share: 80, dbLimit: 9e15, storageLimit: 9e15, egressLimit: 9e15, otherPercent: 25 })) && Number((await sql`select egress_bytes::text from private.capacity`)[0].egress_bytes);

  it("rises by exactly 1.25 times a read, once", async () => {
    const before = await egress();
    expect((await countRead(a.id, 400_000)).error).toBeNull();
    expect((await row(a))?.month_read_bytes).toBe("400000");
    expect(await egress()).toBe(before + 500_000);
  });

  it("does not move when an account with reads is deleted", async () => {
    const c = await signedIn("allowance-departed");
    await countRead(c.id, 40_000);
    const before = await egress();
    await deleteAccount(c.id);
    expect(await egress()).toBe(before);
  });

  it("still counts a read for an account that is gone, and raises nothing", async () => {
    const gone = randomUUID();
    const before = await counted();
    expect((await countRead(gone, 4000)).error).toBeNull();
    expect(await counted()).toBe(before + 4000);
    expect(await row({ id: gone })).toBeNull();
  });
});

// USE-115, decision 166: the small copies the image route sends count their
// stored bytes, on their own cycle, beside the originals' units and the
// worker's reads, in the allowance and the shared estimate. Decision 166's
// addendum: within the day's ceiling, which is in bytes and shared with the
// originals' units, so no call of the small count stops an original being
// counted (QA on PR #161). Since arch110's addendum on USE-115 the count is
// take_small_image_file, made before the copy is read, from storage's own
// record of it: here each account's one copy is planted as the owner, with
// the size a count is to find (tests/db/small-image-count.test.ts has the
// function's own cases).
describe("small copies sent", () => {
  /** Each account's one picture with a small copy: its item, and storage's record of the copy, planted as the owner. */
  const copies = new Map<string, { itemId: string; name: string }>();
  type Account = { id: string; client: TestUser["client"] };
  async function copyOf(user: Account) {
    let copy = copies.get(user.id);
    if (!copy) {
      const itemId = randomUUID();
      const name = `${user.id}/${itemId}.small.webp`;
      await sql`insert into public.items (id, user_id, kind, status, file_path, small_file_path, skip_ai) values (${itemId}, ${user.id}, 'image', 'ready', ${`${user.id}/${itemId}.png`}, ${name}, true)`;
      await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size: 30, mimetype: "application/octet-stream" })})`;
      copy = { itemId, name };
      copies.set(user.id, copy);
    }
    return copy;
  }
  /** The route's count of `user`'s small copy, as take_small_image_file with the account's own session. */
  const takeSmall = async (user: Account) => {
    const { data, error } = await user.client.rpc("take_small_image_file", { p_item_id: (await copyOf(user)).itemId, p_if_none_match: null });
    return { answer: (Array.isArray(data) ? data[0] : data) as { outcome: string; file_bytes: number | null } | null, error };
  };
  /** The same, for a copy that storage records at `bytes`. */
  const small = async (user: Account, bytes: number) => {
    const { name } = await copyOf(user);
    await sql`update storage.objects set metadata = jsonb_set(metadata, '{size}', to_jsonb(${bytes}::bigint)) where bucket_id = 'items' and name = ${name}`;
    return takeSmall(user);
  };
  afterAll(async () => {
    const names = [...copies.values()].map((copy) => copy.name);
    if (names.length === 0) return;
    await sql.begin(async (tx) => {
      await tx`select set_config('storage.allow_delete_query', 'true', true)`;
      await tx`delete from storage.objects where bucket_id = 'items' and name = any(${names})`;
    });
    await sql`delete from public.items where id = any(${[...copies.values()].map((copy) => copy.itemId)})`;
  });
  type Sent = {
    sent_day: string | null;
    sent_day_units: number | null;
    sent_day_small_bytes: number | null;
    month_units: string;
    month_sent_start: string | null;
    month_sent_bytes: string | null;
  };
  const sent = async (user: { id: string }): Promise<Sent | null> =>
    (
      await sql<Sent[]>`
        select sent_day::text, sent_day_units, sent_day_small_bytes, month_units::text, month_sent_start::text, month_sent_bytes::text
          from private.request_counts where user_id = ${user.id} and kind = 'image'`
    )[0] ?? null;
  /** data_budget_for_me().used_bytes, as in QA's test. */
  const usedBytes = async (user: { client: TestUser["client"] }) => Number((await mine(user)).used_bytes);
  /** An account's ceiling for a UTC day: capacity_image_units_per_day() units of 256 KiB. */
  const CEILING = 400 * UNIT;
  /** Puts `user`'s image row at a day's counts, as the owner: `day` 0 is today (UTC), -1 the day before. */
  const setDay = (user: { id: string }, day: 0 | -1, units: number, smallBytes: number) =>
    sql`update private.request_counts
           set sent_day = (now() at time zone 'utc')::date + ${day}::int, sent_day_units = ${units}, sent_day_small_bytes = ${smallBytes}
         where user_id = ${user.id} and kind = 'image'`;
  const egress = async () => (await queue.checkCapacity({ share: 80, dbLimit: 9e15, storageLimit: 9e15, egressLimit: 9e15, otherPercent: 25 })) && Number((await sql`select egress_bytes::text from private.capacity`)[0].egress_bytes);

  it("counts each one's exact bytes in A's allowance, beside the units and reads, and nothing of B's", async () => {
    expect((await small(a, 30_029)).answer?.outcome).toBe("allowed");
    expect((await small(a, 61_469)).answer?.outcome).toBe("allowed");
    expect(await sent(a)).toMatchObject({ sent_day_units: 0, sent_day_small_bytes: 30_029 + 61_469, month_sent_bytes: String(30_029 + 61_469) });
    expect((await mine(a)).used_bytes).toBe(30_029 + 61_469);
    expect(await mine(b)).toMatchObject({ used_bytes: 0 });
    expect(await sent(b)).toBeNull();
    await take(a, 0, 1);
    await countRead(a.id, 5000);
    expect((await mine(a)).used_bytes).toBe(UNIT + 5000 + 30_029 + 61_469);
    expect(await fileBudget(a.id)).toBeNull();
  });

  it.each([29, 61_470, 0, -1])("answers unusable for a copy stored at %i bytes, counting nothing", async (bytes) => {
    const { answer, error } = await small(a, bytes);
    expect(error).toBeNull();
    expect(answer).toMatchObject({ outcome: "unusable", file_bytes: null });
    expect(await row(a)).toBeNull();
  });

  it("lets only a signed-in session count its own, and grants no role the estimate's helper", async () => {
    const rows = await sql`
      select p.oid::regprocedure::text as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             p.prosecdef as definer
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'public' and p.proname in ('take_small_image_file', 'attach_small_image'))
          or (n.nspname = 'private' and p.proname in ('capacity_served', 'image_sent_room', 'count_image_sent'))
       order by p.oid::regprocedure::text collate "C"`;
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { name: "attach_small_image(uuid,text)", anon: false, authenticated: true, service_role: false, definer: true },
      { name: "private.capacity_served(date)", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "private.count_image_sent(uuid,integer)", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "private.image_sent_room(date,integer,integer)", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "take_small_image_file(uuid,text)", anon: false, authenticated: true, service_role: false, definer: true },
    ]);
    const args = { p_item_id: (await copyOf(a)).itemId, p_if_none_match: null };
    expect((await admin.rpc("take_small_image_file", args)).error).not.toBeNull();
    expect((await anon.rpc("take_small_image_file", args)).error).not.toBeNull();
  });

  // QA's test (PR #161, finding 1), as written in QA's comment on USE-115,
  // with its 400 counts of 30 bytes now made by take_small_image_file.
  it("still counts an original's sent units after the session counted a 30-byte small copy 400 times", async () => {
    expect((await small(a, 30)).answer?.outcome).toBe("allowed");
    for (let i = 1; i < 400; i++) expect((await takeSmall(a)).answer?.outcome).toBe("allowed");
    expect(await sent(a)).toMatchObject({ sent_day_small_bytes: 12_000, month_sent_bytes: "12000" });
    const before = await usedBytes(a); // data_budget_for_me().used_bytes
    const { error } = await a.client.rpc("take_image_units", { p_units: 0, p_sent_units: 4, p_per_minute: 9_999_999, p_per_day: 9_999_999 });
    expect(error).toBeNull();
    expect((await usedBytes(a)) - before).toBe(4 * 262_144);
  }, 60_000);

  it("takes as many of a small copy's bytes as fit under the day's ceiling, never a slot", async () => {
    await take(a, 1, 0);
    await setDay(a, 0, 0, CEILING - 500);
    const before = await usedBytes(a);
    expect((await small(a, 61_469)).answer?.outcome).toBe("allowed");
    expect(await usedBytes(a)).toBe(before + 500);
    expect(await sent(a)).toMatchObject({ sent_day_units: 0, sent_day_small_bytes: CEILING, month_sent_bytes: "500" });
    expect((await small(a, 30)).answer?.outcome).toBe("allowed");
    expect(await usedBytes(a)).toBe(before + 500);
    await take(a, 0, 4);
    expect(await sent(a)).toMatchObject({ month_units: "0", sent_day_units: 0, sent_day_small_bytes: CEILING });
  });

  it("counts an original's unit while any of it fits", async () => {
    await take(a, 1, 0);
    await setDay(a, 0, 399, 1_000);
    await take(a, 0, 2);
    expect(await sent(a)).toMatchObject({ month_units: "1", sent_day_units: 400, sent_day_small_bytes: 1_000 });
    const used = await usedBytes(a);
    expect((await small(a, 1_000)).answer?.outcome).toBe("allowed");
    await take(a, 0, 1);
    expect(await sent(a)).toMatchObject({ month_units: "1", sent_day_units: 400, sent_day_small_bytes: 1_000, month_sent_bytes: null });
    expect(await usedBytes(a)).toBe(used);
  });

  it("starts the ceiling again on a new UTC day, for both kinds", async () => {
    await take(a, 1, 0);
    // A day both kinds filled: nothing more fits today.
    await setDay(a, 0, 3, CEILING - 3 * UNIT);
    expect((await small(a, 1_000)).answer?.outcome).toBe("allowed");
    expect(await sent(a)).toMatchObject({ month_sent_bytes: null });
    // The next UTC day: a small copy starts both kinds' counts again.
    await sql`update private.request_counts set sent_day = sent_day - 1 where user_id = ${a.id} and kind = 'image'`;
    expect((await small(a, 1_000)).answer?.outcome).toBe("allowed");
    expect(await sent(a)).toMatchObject({ month_sent_bytes: "1000", sent_day_units: 0, sent_day_small_bytes: 1_000 });
    // And the day after: so does an original.
    await sql`update private.request_counts set sent_day = sent_day - 1 where user_id = ${a.id} and kind = 'image'`;
    await take(a, 0, 1);
    expect(await sent(a)).toMatchObject({ month_units: "1", sent_day_units: 1, sent_day_small_bytes: 0 });
  });

  it("counts what fits and no more, for any day's counts and any one call: 100 seeded cases", async () => {
    // The largest allowance, so no case meets it: take_small_image_file refuses there (data_budget).
    await sql`update private.capacity set account_budget_mb = 5000`;
    await take(a, 1, 0);
    const random = seededRandom(115);
    const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
    for (let n = 0; n < 100; n++) {
      const day = random() < 0.5 ? 0 : -1;
      const units = between(0, 400);
      const smallBytes = between(0, Math.max(0, CEILING + UNIT - 1 - units * UNIT));
      await setDay(a, day, units, smallBytes);
      const room = day === -1 ? CEILING : Math.max(0, CEILING - units * UNIT - smallBytes);
      const before = (await sent(a))!;
      const what = `case ${n}: day ${day}, ${units} units, ${smallBytes} small bytes`;
      if (random() < 0.5) {
        const bytes = between(30, 61_469);
        expect((await small(a, bytes)).answer?.outcome, what).toBe("allowed");
        const after = (await sent(a))!;
        expect(Number(after.month_sent_bytes ?? 0) - Number(before.month_sent_bytes ?? 0), `${what}, a small copy of ${bytes}`).toBe(Math.min(bytes, room));
        expect(after.month_units, what).toBe(before.month_units);
      } else {
        const asked = between(1, 40);
        expect((await take(a, 0, asked)).error, what).toBeNull();
        const after = (await sent(a))!;
        expect(Number(after.month_units) - Number(before.month_units), `${what}, ${asked} units`).toBe(Math.min(asked, Math.ceil(room / UNIT)));
        expect(after.month_sent_bytes, what).toBe(before.month_sent_bytes);
      }
    }
  }, 60_000);

  it("keeps the day's small-copy bytes with its sent day, and never below 0", async () => {
    await take(a, 1, 0);
    await setDay(a, 0, 0, 0);
    for (const value of [null, -1]) {
      await expect(sql`update private.request_counts set sent_day_small_bytes = ${value} where user_id = ${a.id} and kind = 'image'`).rejects.toMatchObject({ code: "23514" });
    }
    // The positive cases: any count of 0 or more with its day, or none with none.
    await sql`update private.request_counts set sent_day_small_bytes = 5 where user_id = ${a.id} and kind = 'image'`;
    expect(await sent(a)).toMatchObject({ sent_day_small_bytes: 5 });
    await sql`update private.request_counts set sent_day = null, sent_day_units = null, sent_day_small_bytes = null where user_id = ${a.id} and kind = 'image'`;
    expect(await sent(a)).toMatchObject({ sent_day: null, sent_day_small_bytes: null });
  });

  it("starts the bytes again in a new cycle, and counts them while the originals' count is of an earlier one", async () => {
    await take(a, 0, 3);
    expect((await small(a, 5000)).answer?.outcome).toBe("allowed");
    // Both as if counted in the cycle before.
    await sql`update private.request_counts set month_start = month_start - 40, month_sent_start = month_sent_start - 40 where user_id = ${a.id} and kind = 'image'`;
    expect((await mine(a)).used_bytes).toBe(0);
    expect((await small(a, 700)).answer?.outcome).toBe("allowed");
    expect(await sent(a)).toMatchObject({ month_sent_bytes: "700" });
    expect((await mine(a)).used_bytes).toBe(700);
  });

  it("holds A at the allowance when small copies reach it, in the route's first count and the worker's question, and leaves B", async () => {
    await sql`update private.capacity set account_budget_mb = 10`;
    expect((await take(a, 1, 0)).units.allowed).toBe(true);
    await sql`update private.request_counts set month_sent_start = month_start, month_sent_bytes = ${10 * MB} where user_id = ${a.id} and kind = 'image'`;
    const { units } = await take(a, 1, 0);
    expect(units.allowed).toBe(false);
    expect(new Date(units.budget_resets_at!).toISOString()).toBe(await turnover());
    expect((await mine(a)).reached).toBe(true);
    expect(await fileBudget(a.id)).not.toBeNull();
    expect((await take(b, 1, 0)).units.allowed).toBe(true);
    expect(await fileBudget(b.id)).toBeNull();
  });

  it("raises the shared estimate by exactly 1.25 times a small copy's bytes, and keeps a deleted account's", async () => {
    const before = await egress();
    expect((await small(a, 40_000)).answer?.outcome).toBe("allowed");
    expect(await egress()).toBe(before + 50_000);

    const c = await signedIn("allowance-small-departed");
    expect((await small(c, 40_000)).answer?.outcome).toBe("allowed");
    const served = await egress();
    expect(served).toBe(before + 100_000);
    const kept = await counted();
    await deleteAccount(c.id);
    expect(await counted()).toBe(kept + 40_000);
    expect(await egress()).toBe(served);
  });
});

describe("the clean-up held at the allowance", () => {
  it("goes back in the queue until the next UTC midnight with its attempt given back, and only for its own account", async () => {
    const token = randomUUID();
    await sql`update public.image_cleanups set status = 'running', locked_at = now(), lock_token = ${token}, attempts = 2 where item_id = ${b.imageItemId}`;
    const finish = (userId: string) =>
      admin.rpc("finish_image_cleanup", { p_item_id: b.imageItemId, p_user_id: userId, p_lock_token: token, p_file_path: b.filePath, p_error_code: "data_budget", p_retryable: true });

    expect((await finish(a.id)).data).toBe("stale");
    expect((await finish(b.id)).data).toBe("retry");
    const [held] = await sql`
      select status, attempts, last_error, lock_token, run_after = (((now() at time zone 'utc')::date + 1)::timestamp at time zone 'utc') as midnight
        from public.image_cleanups where item_id = ${b.imageItemId}`;
    expect({ ...held }).toEqual({ status: "queued", attempts: 1, last_error: "data_budget", lock_token: null, midnight: true });
  });
});

describe("the seed on upgrade", () => {
  it("counts twice the images each account stored this cycle on its own row, and makes no row for an account with none", async () => {
    const migration = readFileSync(new URL("../../supabase/migrations/20261217110000_data_budget.sql", import.meta.url), "utf8");
    const from = migration.lastIndexOf("insert into private.request_counts as c (user_id, kind, minute_start");
    expect(from).toBeGreaterThan(0);
    const seed = migration.slice(from);
    const c = await signedIn("allowance-none");
    const ROLLBACK = new Error("roll back");
    const seen = await sql
      .begin(async (tx) => {
        await tx`delete from private.request_counts where user_id in (${a.id}, ${c.id})`;
        // A's stored file from an earlier cycle, which the seed leaves out, and two of this cycle.
        await tx`update storage.objects set created_at = created_at - interval '70 days' where bucket_id = 'items' and name like ${a.id + "/%"}`;
        for (const size of [1000, 2500]) {
          await tx`insert into storage.objects (bucket_id, name, metadata) values ('items', ${`${a.id}/${randomUUID()}.png`}, ${tx.json({ size, mimetype: "application/octet-stream" })})`;
        }
        await tx.unsafe(seed);
        const rows = await tx`select user_id::text, month_units::text, month_read_bytes::text from private.request_counts where kind = 'image' and user_id in (${a.id}, ${c.id})`;
        throw Object.assign(ROLLBACK, { rows: rows.map((r) => ({ ...r })) });
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
        return (error as Error & { rows: Record<string, string>[] }).rows;
      });
    expect(seen).toEqual([{ user_id: a.id, month_units: "0", month_read_bytes: "7000" }]);
  });
});

// Lock order: count_file_read takes the account's row, then capacity, the
// order an account's deletion takes them. Neither waits on the other in a
// cycle, and a read counted while its account is deleted raises nothing.
describe("a read counted while its account is deleted", () => {
  // Both clients send a query only once it is awaited; this sends it now.
  const send = <T,>(query: PromiseLike<T>): Promise<T> => Promise.resolve(query);

  /** `lock` in a transaction kept open until `release` is called, which resolves once it has ended. Resolves once `lock` has run, with the transaction's process id. */
  async function hold(lock: (tx: postgres.TransactionSql) => Promise<unknown>) {
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    let held!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => (held = resolve));
    const done = sql.begin(async (tx) => {
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      await lock(tx);
      held(pid as number);
      await gate;
    });
    return { pid: await Promise.race([ready, done.then(() => 0)]), release: () => (go(), done) };
  }

  async function both(first: "count" | "delete") {
    const c = await signedIn(`allowance-lock-${first}`);
    await countRead(c.id, 1000);
    const before = await counted();
    const holder = await hold((tx) => (first === "count" ? tx`select public.count_file_read(${c.id}::uuid, 1000)` : tx`select private.delete_account_now(${c.id}::uuid)`));
    try {
      const other = first === "count" ? send(sql`select private.delete_account_now(${c.id}::uuid)`) : send(countRead(c.id, 1000));
      // It waits for the first, which still holds what it took.
      await waiterOf(sql, holder.pid, other, first === "count" ? "postgres" : "authenticator");
      const [, answer] = await Promise.all([holder.release(), other]);
      if (first === "delete") expect((answer as { error: unknown }).error).toBeNull();
    } finally {
      await holder.release();
    }
    expect(await row(c)).toBeNull();
    // The read is in the shared count, whichever came first.
    expect(await counted()).toBe(before + 1000);
  }

  it("takes the account's row before the capacity row", async () => {
    await countRead(a.id, 1);
    // The capacity row held, as check_capacity or a deletion's trigger holds it.
    const holder = await hold((tx) => tx`select 1 from private.capacity for update`);
    try {
      const reading = send(countRead(a.id, 1));
      await waiterOf(sql, holder.pid, reading, "authenticator");
      // The read waits for capacity while it holds A's row: in the other order it would hold nothing yet.
      const taken = await sql
        .begin(async (tx) => {
          await tx`set local lock_timeout = '200ms'`;
          await tx`select 1 from private.request_counts where user_id = ${a.id} and kind = 'image' for update`;
          return "free";
        })
        .catch((error: { code?: string }) => (error.code === "55P03" ? "held" : Promise.reject(error)));
      await holder.release();
      expect((await reading).error).toBeNull();
      expect(taken).toBe("held");
    } finally {
      await holder.release();
    }
  });

  it("finishes both when the count comes first", async () => {
    await both("count");
  });

  it("finishes both when the deletion comes first", async () => {
    await both("delete");
  });
});
