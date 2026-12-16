import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { makeSignUpAccount } from "@/lib/auth/sign-up";
import type { SignUpSettings } from "@/lib/auth/sign-up-settings";
import { createQueue, type CapacityCheckArgs } from "@/lib/worker/queue";

import { admin, anon, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, signInWithCode, type TestUser } from "./helpers";

// Sign-ups that close by themselves before a free limit runs out (USE-108,
// decision 140, threat 235): the measures, the latch the owner clears, the
// image count behind the egress estimate, who may call what, and the seam
// with the create-account step (USE-106). The limits are arguments, so each
// test crosses the share with small numbers instead of filling the database.
//
// This file sets the one latch every sign-up reads, sums every account's
// image count and every stored file, and changes the cap on accounts, so it
// runs alone (tests/db/stack-alone.json).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { askSignUpState, noBotCheckYet, runSignUp } = await import("@/lib/auth/sign-up-flow");

const queue = createQueue(admin);
/** Far above anything a local stack holds: a measure checked against it is never over. */
const HUGE = 9_000_000_000_000_000;
const UNIT = 262_144;

let a: TestUser;
let b: TestUser;
const made: string[] = [];
let limits: { items_max: number; items_per_day: number; files_bytes_max: string; accounts_max: number };

beforeAll(async () => {
  [limits] = (await sql`select items_max, items_per_day, files_bytes_max::text, accounts_max from private.account_limits()`) as unknown as [typeof limits];
  // Each holds one stored image, so storage is never empty here.
  a = await createUserWithData("capacity-a");
  b = await createUserWithData("capacity-b");
  await parkQueuedJobs(a, b);
});

afterAll(async () => {
  try {
    await sql`update private.capacity set closed_at = null, closed_for = null, cycle_day = 1`;
    await setAccountsMax(limits.accounts_max);
    await deleteUser(a);
    await deleteUser(b);
    for (const id of made) await deleteAccount(id);
  } finally {
    await sql.end();
  }
});

beforeEach(async () => {
  await sql`update private.capacity set closed_at = null, closed_for = null, cycle_day = 1`;
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

type Latch = { closed_at: Date | null; closed_for: string | null; reopened_at: Date | null };
const latch = async (): Promise<Latch> => ({ ...(await sql<Latch[]>`select closed_at, closed_for, reopened_at from private.capacity`)[0] });
const stored = async () => ({ ...(await sql`select db_bytes::text, storage_bytes::text, egress_bytes::text from private.capacity`)[0] });

/** What check_capacity measures, read the same way. */
async function measures() {
  const [row] = await sql`
    select (select sum(pg_database_size(oid)) from pg_database where has_database_privilege(oid, 'CONNECT'))::text as db,
           (select coalesce(sum(private.object_bytes(metadata)), 0) from storage.objects)::text as storage`;
  return { db: Number(row.db), storage: Number(row.storage) };
}

const check = (over: Partial<CapacityCheckArgs>) => queue.checkCapacity({ share: 80, dbLimit: HUGE, storageLimit: HUGE, egressLimit: HUGE, otherPercent: 25, ...over });

/** A limit at which `bytes` is about `percent` of it: rounded so that it is no more than that share. */
const limitAt = (bytes: number, percent: number) => Math.ceil((bytes * 100) / percent);
/** A limit at which `bytes` is at least `percent` of it. */
const limitOver = (bytes: number, percent: number) => Math.floor((bytes * 100) / percent);

const takeImage = (user: TestUser, units: number) => user.client.rpc("take_image_request", { p_units: units, p_per_minute: 9_999_999, p_per_day: 9_999_999 });

type Month = { month_start: string | null; month_units: string | null };
async function month(user: TestUser, kind = "image"): Promise<Month | undefined> {
  const [row] = await sql<Month[]>`select month_start::text, month_units::text from private.request_counts where user_id = ${user.id} and kind = ${kind}`;
  return row ? { ...row } : undefined;
}

/** The first day of the cycle `today` is in (null: the database's UTC date), for a cycle that starts on `day`. */
const cycleStart = async (day: number, today: string | null = null) =>
  (await sql`select private.capacity_cycle_start(coalesce(${today}::date, (now() at time zone 'utc')::date), ${day}::smallint)::text as start`)[0].start as string;

const rows = async () => (await sql`select * from private.capacity`).map((row) => ({ ...row }));

describe("the latch", () => {
  it("does not close at 79% of the storage limit, closes at 81%, stays closed when the measure falls, and reopens only by the owner's step", async () => {
    const { storage } = await measures();
    expect(storage).toBeGreaterThan(0);

    const under = await check({ storageLimit: limitAt(storage, 79) });
    expect(under).toMatchObject({ db: 0, egress: 0, closed: false });
    // Rounded down, so 78 when the limit had to be rounded up.
    expect(under.storage).toBeGreaterThanOrEqual(78);
    expect(under.storage).toBeLessThanOrEqual(79);
    expect(await latch()).toMatchObject({ closed_at: null, closed_for: null });
    expect((await anon.rpc("sign_up_state")).data).not.toBe("closed");

    const over = await check({ storageLimit: limitOver(storage, 81) });
    expect(over.closed).toBe(true);
    expect(over.storage).toBeGreaterThanOrEqual(81);
    const closed = await latch();
    expect(closed.closed_for).toBe("storage");
    expect(closed.closed_at).toBeInstanceOf(Date);

    // Down to 50%: still closed, and the first close is kept as it was.
    expect(await check({ storageLimit: limitAt(storage, 50) })).toMatchObject({ storage: 50, closed: true });
    expect(await latch()).toEqual(closed);

    await sql`select private.reopen_signups()`;
    const reopened = await latch();
    expect(reopened).toMatchObject({ closed_at: null, closed_for: null });
    expect(reopened.reopened_at).toBeInstanceOf(Date);
    expect(await check({ storageLimit: limitAt(storage, 50) })).toMatchObject({ closed: false });

    // Still over at the next check: it closes again.
    expect((await check({ storageLimit: limitOver(storage, 81) })).closed).toBe(true);
    expect((await latch()).closed_for).toBe("storage");
  });

  it("closes for the database's size the same way, and records the sizes it measured", async () => {
    const { db } = await measures();
    // The database grows a little between this read and the check, so the margins are wider.
    expect(await check({ dbLimit: limitAt(db, 70) })).toMatchObject({ closed: false });
    const measured = await stored();
    expect(Number(measured.db_bytes)).toBeGreaterThanOrEqual(db);
    expect(Number(measured.storage_bytes)).toBe((await measures()).storage);
    expect(await check({ dbLimit: limitOver(db, 90) })).toMatchObject({ closed: true });
    expect((await latch()).closed_for).toBe("database");
    expect(await check({ dbLimit: limitAt(db, 50) })).toMatchObject({ closed: true });
    await sql`select private.reopen_signups()`;
    expect((await latch()).closed_at).toBeNull();
  });

  it("closes for egress the same way, from the image units counted this cycle and the images stored this cycle", async () => {
    await takeImage(a, 3);
    await takeImage(b, 1);
    const [{ storedThisCycle }] = await sql`
      select coalesce(sum(private.object_bytes(metadata)), 0)::text as "storedThisCycle" from storage.objects
       where bucket_id = 'items' and created_at >= (private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint)::timestamp at time zone 'utc')`;
    const [{ others }] = await sql`
      select coalesce(sum(month_units), 0)::text as others from private.request_counts
       where kind = 'image' and month_start >= private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint) and user_id not in (${a.id}, ${b.id})`;
    // The two accounts' images were stored now, so they are in this cycle.
    expect(Number(storedThisCycle)).toBeGreaterThan(0);
    const egress = Math.ceil(((Number(others) + 4) * UNIT + 2 * Number(storedThisCycle)) * 1.25);

    const under = await check({ egressLimit: limitAt(egress, 79) });
    expect(under.closed).toBe(false);
    expect(under.egress).toBeGreaterThanOrEqual(78);
    expect(under.egress).toBeLessThanOrEqual(79);
    expect(Number((await stored()).egress_bytes)).toBe(egress);
    expect(await check({ egressLimit: limitOver(egress, 81) })).toMatchObject({ closed: true });
    expect((await latch()).closed_for).toBe("egress");
    // A new cycle empties the count, but the latch holds.
    await sql`update private.request_counts set month_start = month_start - 40 where kind = 'image'`;
    expect(await check({ egressLimit: limitOver(egress, 81) })).toMatchObject({ closed: true });
    expect((await latch()).closed_for).toBe("egress");
  });

  it("names the first measure over, in the order database, storage, egress", async () => {
    const { db, storage } = await measures();
    await check({ dbLimit: limitOver(db, 90), storageLimit: limitOver(storage, 90), egressLimit: 1 });
    expect((await latch()).closed_for).toBe("database");
    await sql`select private.reopen_signups()`;
    await check({ storageLimit: limitOver(storage, 90), egressLimit: 1 });
    expect((await latch()).closed_for).toBe("storage");
  });

  it("refuses a share outside 50 to 95, a limit under 1 and an other share outside 0 to 100, changing nothing", async () => {
    const before = await rows();
    for (const args of [{ share: 49 }, { share: 96 }, { dbLimit: 0 }, { storageLimit: -1 }, { egressLimit: 0 }, { otherPercent: -1 }, { otherPercent: 101 }]) {
      const { error } = await admin.rpc("check_capacity", {
        p_share: 80,
        p_db_limit: HUGE,
        p_storage_limit: HUGE,
        p_egress_limit: HUGE,
        p_other_percent: 25,
        ...Object.fromEntries(Object.entries(args).map(([name, value]) => [{ share: "p_share", dbLimit: "p_db_limit", storageLimit: "p_storage_limit", egressLimit: "p_egress_limit", otherPercent: "p_other_percent" }[name]!, value])),
      });
      expect(error?.code, JSON.stringify(args)).toBe("22023");
    }
    expect(await rows()).toEqual(before);
  });

  it("holds one row, whose latch is set and cleared as a pair", async () => {
    expect((await sql`select count(*)::int as n from private.capacity`)[0].n).toBe(1);
    await expect(sql`insert into private.capacity (id) values (false)`).rejects.toThrow();
    await expect(sql`insert into private.capacity default values`).rejects.toThrow();
    await expect(sql`update private.capacity set closed_at = now()`).rejects.toThrow(/capacity_latch_pair/);
    await expect(sql`update private.capacity set closed_for = 'other', closed_at = now()`).rejects.toThrow();
    await expect(sql`update private.capacity set cycle_day = 29`).rejects.toThrow();
  });
});

describe("the image count behind the egress estimate", () => {
  it("adds each image request's units to its own account's count for this cycle, and nobody else's", async () => {
    const start = await cycleStart(1);
    await takeImage(a, 1);
    await takeImage(a, 40);
    expect(await month(a)).toEqual({ month_start: start, month_units: "41" });
    expect(await month(b)).toBeUndefined();
    await takeImage(b, 2);
    expect(await month(b)).toEqual({ month_start: start, month_units: "2" });
    expect(await month(a)).toEqual({ month_start: start, month_units: "41" });
  });

  it("keeps no cycle count on the other kinds", async () => {
    await a.client.rpc("take_request", { p_kind: "search", p_per_minute: 100, p_per_day: 100 });
    expect(await month(a, "search")).toEqual({ month_start: null, month_units: null });
    await expect(sql`update private.request_counts set month_units = 1 where user_id = ${a.id} and kind = 'search'`).rejects.toThrow(/request_counts_month_pair/);
  });

  it("starts again in a new cycle, from the request's own units", async () => {
    const start = await cycleStart(1);
    await takeImage(a, 5);
    // The clock moved on, as the other counts' tests move it: the row's cycle is an earlier one.
    await sql`update private.request_counts set month_start = ${start}::date - 1, month_units = 900 where user_id = ${a.id} and kind = 'image'`;
    await takeImage(a, 3);
    expect(await month(a)).toEqual({ month_start: start, month_units: "3" });
  });

  it("takes the cycle from the stored cycle day, never from the caller", async () => {
    for (const day of [1, 10, 28]) {
      await sql`update private.capacity set cycle_day = ${day}`;
      const start = await cycleStart(day);
      await sql`delete from private.request_counts where user_id = ${a.id}`;
      await takeImage(a, 2);
      expect(await month(a), `cycle day ${day}`).toEqual({ month_start: start, month_units: "2" });
      await sql`update private.request_counts set month_start = ${start}::date - 1 where user_id = ${a.id} and kind = 'image'`;
      await takeImage(a, 1);
      expect(await month(a), `cycle day ${day}`).toEqual({ month_start: start, month_units: "1" });
      await takeImage(a, 1);
      expect(await month(a), `cycle day ${day}`).toEqual({ month_start: start, month_units: "2" });
    }
    // take_image_request has no argument for the cycle: only units and limits.
    const [args] = await sql`select pg_get_function_identity_arguments('public.take_image_request'::regproc) as args`;
    expect(args.args).toBe("p_units integer, p_per_minute integer, p_per_day integer, OUT allowed boolean, OUT retry_after_seconds integer");
  });

  it("finds a cycle's first day across months and years", async () => {
    expect(await cycleStart(1, "2026-12-16")).toBe("2026-12-01");
    expect(await cycleStart(16, "2026-12-16")).toBe("2026-12-16");
    expect(await cycleStart(17, "2026-12-16")).toBe("2026-11-17");
    expect(await cycleStart(10, "2026-01-05")).toBe("2025-12-10");
    expect(await cycleStart(28, "2026-03-01")).toBe("2026-02-28");
    expect(await cycleStart(28, "2026-03-31")).toBe("2026-03-28");
    await expect(sql`select private.capacity_cycle_start('2026-12-16', 29::smallint)`).rejects.toThrow();
    await expect(sql`select private.capacity_cycle_start('2026-12-16', 0::smallint)`).rejects.toThrow();
  });

  it("can only be added to by a direct call: units outside 1 to 40 are refused and count nothing", async () => {
    await takeImage(a, 4);
    for (const units of [0, -5, 41, 1.5]) {
      const { error } = await takeImage(a, units);
      expect(error, String(units)).not.toBeNull();
    }
    expect((await month(a))?.month_units).toBe("4");
    // Signed out, or with the service key, there is no account to count for.
    for (const client of [anon, admin]) {
      expect((await client.rpc("take_image_request", { p_units: 1, p_per_minute: 9, p_per_day: 9 })).error?.code).toBe("42501");
    }
    expect((await month(a))?.month_units).toBe("4");
  });
});

describe("who can call what", () => {
  it("lets only the service role run check_capacity", async () => {
    const args = { p_share: 80, p_db_limit: HUGE, p_storage_limit: HUGE, p_egress_limit: HUGE, p_other_percent: 25 };
    expect((await anon.rpc("check_capacity", args)).error).not.toBeNull();
    expect((await a.client.rpc("check_capacity", args)).error).not.toBeNull();
    // The positive side: the service role's call answers.
    const served = await admin.rpc("check_capacity", args);
    expect(served.error).toBeNull();
    expect(served.data).toEqual([{ db_percent: 0, storage_percent: 0, egress_percent: 0, closed: false }]);
  });

  it("answers four numbers, takes no id, and returns no row of any account", async () => {
    const [row] = await sql`
      select pg_get_function_identity_arguments(p.oid) as arguments, pg_get_function_result(p.oid) as result, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'check_capacity'`;
    expect({ ...row }).toEqual({
      arguments: "p_share integer, p_db_limit bigint, p_storage_limit bigint, p_egress_limit bigint, p_other_percent integer",
      result: "TABLE(db_percent integer, storage_percent integer, egress_percent integer, closed boolean)",
      definer: true,
      anon: false,
      authenticated: false,
      service_role: true,
    });
  });

  it("gives no API role and not the service role any privilege on capacity, which has row-level security on and holds no account's data", async () => {
    const [row] = await sql`
      select c.relrowsecurity as rls,
             has_table_privilege('anon', c.oid, 'select, insert, update, delete') as anon,
             has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') as authenticated,
             has_table_privilege('service_role', c.oid, 'select, insert, update, delete') as service_role,
             (select count(*)::int from pg_policy where polrelid = c.oid) as policies
        from pg_class c where c.oid = 'private.capacity'::regclass`;
    expect({ ...row }).toEqual({ rls: true, anon: false, authenticated: false, service_role: false, policies: 0 });
    // The rule 1 exception (decision 140): no column names or refers to an account.
    const columns = await sql`select column_name, data_type from information_schema.columns where table_schema = 'private' and table_name = 'capacity' order by ordinal_position`;
    expect(columns.map((column) => `${column.column_name} ${column.data_type}`)).toEqual([
      "id boolean",
      "cycle_day smallint",
      "checked_at timestamp with time zone",
      "db_bytes bigint",
      "storage_bytes bigint",
      "egress_bytes bigint",
      "closed_at timestamp with time zone",
      "closed_for text",
      "reopened_at timestamp with time zone",
    ]);
    const [{ references }] = await sql`select count(*)::int as references from pg_constraint where conrelid = 'private.capacity'::regclass and contype = 'f'`;
    expect(references).toBe(0);
    for (const client of [anon, a.client, admin]) {
      const viaApi = await client.schema("private").from("capacity").select("closed_at");
      expect(viaApi.error).not.toBeNull();
      expect(viaApi.data).toBeNull();
    }
  });

  it("lets no API role or the service role reopen sign-ups, read the latch, or find a cycle's start", async () => {
    const rows = await sql`
      select p.proname as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             p.prosecdef as definer
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('reopen_signups', 'signups_closed_by_capacity', 'capacity_cycle_start')
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "capacity_cycle_start", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "reopen_signups", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "signups_closed_by_capacity", anon: false, authenticated: false, service_role: false, definer: true },
    ]);
    await sql`update private.capacity set closed_at = now(), closed_for = 'storage'`;
    for (const client of [anon, a.client, admin]) {
      expect((await client.rpc("reopen_signups")).error).not.toBeNull();
      expect((await client.schema("private").rpc("reopen_signups")).error).not.toBeNull();
    }
    expect((await latch()).closed_for).toBe("storage");
  });
});

// USE-106's seam: one closed state with two causes, the owner's cap of 0 and
// this latch, and one answer for both and for every address (threat 37).
describe("the create-account step while the latch is set", () => {
  const VERSION = "2026-12-01";
  const OPEN: SignUpSettings = { open: true, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: VERSION };
  const SAME_ORIGIN = new Headers({ origin: "http://app.example.test", host: "app.example.test", "sec-fetch-site": "same-origin" });
  const address = (name: string) => `${name}-${randomUUID()}@example.com`;

  function signUp(email: string, calls: string[]) {
    const data = new FormData();
    data.set("email", email);
    data.set("agree", "yes");
    data.set("terms", VERSION);
    return runSignUp(data, {
      headers: async () => SAME_ORIGIN,
      settings: () => OPEN,
      botCheck: noBotCheckYet,
      signUpState: async () => {
        calls.push("state");
        return askSignUpState();
      },
      makeAccount: async (typed, version) => {
        calls.push("make");
        return makeSignUpAccount(typed, version, admin);
      },
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: () => {},
    });
  }

  const accounts = async () => Number((await sql`select count(*) as n from auth.users`)[0].n);

  it("says closed for a new address and an existing one alike, makes nothing, and lets existing accounts sign in", async () => {
    await setAccountsMax(Number((await sql`select private.counted_accounts() as n`)[0].n) + 100);
    expect((await anon.rpc("sign_up_state")).data).toBe("open");

    const existing = address("capacity-existing");
    made.push(await createAccount(existing));
    const { storage } = await measures();
    await check({ storageLimit: limitOver(storage, 81) });
    expect((await anon.rpc("sign_up_state")).data).toBe("closed");

    const before = await accounts();
    const replies = [];
    for (const email of [address("capacity-new"), existing]) {
      const calls: string[] = [];
      replies.push(JSON.stringify(await signUp(email, calls)));
      expect(calls).toEqual(["state"]);
    }
    expect(replies[0]).toBe(JSON.stringify({ step: "refused", reason: "closed" }));
    expect(replies[1]).toBe(replies[0]);
    expect(await accounts()).toBe(before);

    // Existing accounts carry on.
    await expect(signInWithCode(existing)).resolves.toBeDefined();

    await sql`select private.reopen_signups()`;
    expect((await anon.rpc("sign_up_state")).data).toBe("open");
  });

  it("refuses the first sign-in of a sign-up made before the latch closed, until the owner reopens", async () => {
    await setAccountsMax(Number((await sql`select private.counted_accounts() as n`)[0].n) + 100);
    const email = address("capacity-claim");
    expect(await makeSignUpAccount(email, VERSION, admin)).toBe("created");
    const [{ id }] = await sql`select id from auth.users where email = ${email}`;
    made.push(id);

    await sql`update private.capacity set closed_at = now(), closed_for = 'egress'`;
    await expect(signInWithCode(email)).rejects.toThrow();
    expect((await sql`select last_sign_in_at from auth.users where id = ${id}`)[0].last_sign_in_at).toBeNull();

    await sql`select private.reopen_signups()`;
    await expect(signInWithCode(email)).resolves.toBeDefined();
  });
});

async function setAccountsMax(max: number) {
  await sql.unsafe(`create or replace function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
    returns record language sql stable set search_path = '' as $$ select ${limits.items_max}, ${limits.items_per_day}, ${limits.files_bytes_max}::bigint, ${max} $$`);
}
