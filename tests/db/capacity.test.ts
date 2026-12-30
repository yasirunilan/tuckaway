import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { makeSignUpAccount } from "@/lib/auth/sign-up";
import type { SignUpSettings } from "@/lib/auth/sign-up-settings";
import { DEFAULT_REQUEST_LIMITS } from "@/lib/limits/requests";
import { createQueue, type CapacityCheckArgs } from "@/lib/worker/queue";

import { NO_EMAIL_SHARE, readEmailShare, setEmailShare, type EmailShare } from "./email-share";
import { admin, anon, answerWithoutWaitingFor, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, PNG, signInWithCode, type TestUser } from "./helpers";
import { storeSealedImage } from "./sealed-files";

// Sign-ups that close by themselves before a free limit runs out (USE-108,
// decision 140, threat 235): the measures, the latch the owner clears, the
// egress estimate counted where Supabase sends bytes (the worker's file reads
// and the image route's admitted units), who may call what, and the seam
// with the create-account step (USE-106). The limits are arguments, so each
// test crosses the share with small numbers instead of filling the database.
//
// This file sets the one latch every sign-up reads and the cycle every count
// is kept under, sums every account's image count and every stored file, adds
// to the one count of the cycle, and changes the cap on accounts, so it runs
// alone (tests/db/stack-alone.json).
// Running alone also means nothing else counts meanwhile, so the egress is
// checked to the byte.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { askSignUpState, runSignUp } = await import("@/lib/auth/sign-up-flow");
const { checkBotToken } = await import("@/lib/auth/bot-check");

/**
 * The real security check, switched off as off-host (BOT_CHECK=off): it asks
 * nobody. The check itself is tested in src/lib/auth/bot-check.test.ts and
 * through the built app in tests/built/sign-up.test.ts.
 */
const offHostBotCheck = (token: string | undefined, hostname: string) =>
  checkBotToken(token, hostname, {
    env: { BOT_CHECK: "off" },
    fetcher: async () => {
      throw new Error("The bot check must not reach Cloudflare here.");
    },
    log: () => {},
  });

const queue = createQueue(admin);
/** Far above anything a local stack holds: a measure checked against it is never over. */
const HUGE = 9_000_000_000_000_000;
const UNIT = 262_144;

let a: TestUser;
let b: TestUser;
const made: string[] = [];
let limits: { items_max: number; items_per_day: number; files_bytes_max: string; accounts_max: number };
let countingFrom: string;
let emailShare: EmailShare | undefined;

beforeAll(async () => {
  // Every sign-in here, the test helpers' included, counts against new
  // accounts' share of the sign-in emails (USE-104), which would answer
  // full_hour where these tests expect open. Set out of the way, put back after.
  emailShare = await readEmailShare(sql);
  await setEmailShare(sql, NO_EMAIL_SHARE);
  [limits] = (await sql`select items_max, items_per_day, files_bytes_max::text, accounts_max from private.account_limits()`) as unknown as [typeof limits];
  // The stack was just reset, so the push is today, and no count can be kept under an earlier cycle than
  // yesterday's. Most tests here are of a project long past its push, where cycle_day alone gives the cycle:
  // "the push's cycle" below sets it back. The counts made since the reset are put under the cycle
  // cycle_day 1 gives, as they would have been then.
  [{ countingFrom }] = (await sql`select counting_from::text as "countingFrom" from private.capacity`) as unknown as [{ countingFrom: string }];
  await sql`update private.capacity set counting_from = '2000-01-01',
              counted_cycle_start = least(counted_cycle_start, private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint))
             where counted_cycle_start is not null`;
  await sql`update private.request_counts set month_start = least(month_start, private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint))
             where month_start is not null`;
  // Each holds one stored image, so storage is never empty here.
  a = await createUserWithData("capacity-a");
  b = await createUserWithData("capacity-b");
  await parkQueuedJobs(a, b);
});

afterAll(async () => {
  try {
    await sql`update private.capacity set closed_at = null, closed_for = null, cycle_day = 1, counting_from = ${countingFrom}::date`;
    await setAccountsMax(limits.accounts_max);
    if (emailShare) await setEmailShare(sql, emailShare);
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

/** A direct call with limits of the caller's choosing, as a script could make. */
const takeImage = (user: { client: TestUser["client"] }, units: number) => user.client.rpc("take_image_request", { p_units: units, p_per_minute: 9_999_999, p_per_day: 9_999_999 });
/** The image route's own call, with its default limits (`REQUEST_LIMIT_IMAGE`). */
const routeImage = (user: { client: TestUser["client"] }, units: number) =>
  user.client.rpc("take_image_request", { p_units: units, p_per_minute: DEFAULT_REQUEST_LIMITS.image.perMinute, p_per_day: DEFAULT_REQUEST_LIMITS.image.perDay });

type Month = { month_start: string | null; month_units: string | null };
async function month(user: { id: string }, kind = "image"): Promise<Month | undefined> {
  const [row] = await sql<Month[]>`select month_start::text, month_units::text from private.request_counts where user_id = ${user.id} and kind = ${kind}`;
  return row ? { ...row } : undefined;
}

/** The first day of the cycle `today` is in (null: the database's UTC date), for a cycle that starts on `day`. */
const cycleStart = async (day: number, today: string | null = null) =>
  (await sql`select private.capacity_cycle_start(coalesce(${today}::date, (now() at time zone 'utc')::date), ${day}::smallint)::text as start`)[0].start as string;

const rows = async () => (await sql`select * from private.capacity`).map((row) => ({ ...row }));

type Counted = { start: string | null; bytes: number };
/** The cycle's count on the capacity row: the worker's reads and departed accounts' units. */
const counted = async (): Promise<Counted> => {
  const [row] = await sql`select counted_cycle_start::text as start, counted_cycle_bytes::text as bytes from private.capacity`;
  return { start: row.start, bytes: Number(row.bytes ?? 0) };
};
/** The image units of this cycle, every account, as check_capacity sums them, at cycle day 1. */
const servedUnits = async () =>
  Number(
    (
      await sql`
        select coalesce(sum(month_units), 0)::text as n from private.request_counts
         where kind = 'image' and month_start >= private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint)`
    )[0].n,
  );
/** The small copies' bytes the image route sent this cycle, every account, as check_capacity sums them, at cycle day 1 (USE-115). */
const servedSmallBytes = async () =>
  Number(
    (
      await sql`
        select coalesce(sum(month_sent_bytes), 0)::text as n from private.request_counts
         where kind = 'image' and month_sent_start >= private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint)`
    )[0].n,
  );
/** The egress check_capacity should store at cycle day 1 and a factor of 1.25, worked out here. */
const expectedEgress = async () => {
  const start = await cycleStart(1);
  const count = await counted();
  const inCycle = count.start !== null && count.start >= start ? count.bytes : 0;
  return Math.ceil(((await servedUnits()) * UNIT + (await servedSmallBytes()) + inCycle) * 1.25);
};
/** Run the check, and answer the egress it stored. */
const egressNow = async () => {
  await check({});
  return Number((await stored()).egress_bytes);
};
const countRead = (userId: string | null, bytes: number | null) => admin.rpc("count_file_read", { p_user_id: userId, p_bytes: bytes });
const requestCounts = async () => (await sql`select * from private.request_counts order by user_id, kind`).map((row) => ({ ...row }));
/** A signed-in account of its own, with no items, for a test that deletes it. */
async function signedIn(name: string) {
  const email = `${name}-${randomUUID()}@example.com`;
  const id = await createAccount(email);
  made.push(id);
  return { id, client: await signInWithCode(email) };
}
/**
 * Count a small copy of `user`'s that storage records at `bytes`, as the
 * image route counts it (take_small_image_file, USE-115). The item and
 * storage's record are planted as the owner and removed again after the
 * count, so only the count stays.
 */
async function countSmall(user: { id: string; client: TestUser["client"] }, bytes: number) {
  const itemId = randomUUID();
  const name = `${user.id}/${itemId}.small.webp`;
  await sql`insert into public.items (id, user_id, kind, status, file_path, small_file_path, skip_ai) values (${itemId}, ${user.id}, 'image', 'ready', ${`${user.id}/${itemId}.png`}, ${name}, true)`;
  await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ size: bytes, mimetype: "application/octet-stream" })})`;
  try {
    const { data, error } = await user.client.rpc("take_small_image_file", { p_item_id: itemId, p_if_none_match: null });
    expect(error).toBeNull();
    expect((Array.isArray(data) ? data[0] : data)?.outcome).toBe("allowed");
  } finally {
    await sql.begin(async (tx) => {
      await tx`select set_config('storage.allow_delete_query', 'true', true)`;
      await tx`delete from storage.objects where bucket_id = 'items' and name = ${name}`;
    });
    await sql`delete from public.items where id = ${itemId}`;
  }
}
/** A sealed image of a's of about `size` bytes, in a's folder, stored with a's own session. */
async function storeImage(user: TestUser, size: number): Promise<{ path: string; bytes: number }> {
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.png`;
  const body = new Uint8Array(size);
  body.set(PNG.subarray(0, 8));
  const sealed = await storeSealedImage(user.client, path, user.id, itemId, body);
  return { path, bytes: sealed.length };
}

// Since USE-133 storage refuses a session's copy in the items bucket
// (`items_files_no_direct_reads`, threat 239), so the copy is made with the
// service key once the session's is seen refused: a storage write either way.
async function copyFile(user: TestUser, from: string, to: string): Promise<void> {
  const refused = await user.client.storage.from("items").copy(from, to);
  expect(refused.error?.message).toBe("Object not found");
  expect((await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${to}`).length).toBe(0);
  expect((await admin.storage.from("items").copy(from, to)).error).toBeNull();
}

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
    // The database can grow or shrink at any moment: its own clean-up gives
    // room back too (USE-419). So the check runs until the sizes are the same
    // right before and right after it. What that check answered and recorded is
    // compared once, after the wait: a wrong number fails and isn't tried again.
    // The sizes are set to 0 first, so that none is left from an earlier check.
    const { before, answer, recorded } = await vi.waitFor(
      async () => {
        await sql`update private.capacity set db_bytes = 0, storage_bytes = 0`;
        const before = await measures();
        const answer = await check({ dbLimit: limitAt(before.db, 70) });
        const recorded = await stored();
        expect(await measures()).toEqual(before);
        return { before, answer, recorded };
      },
      { timeout: 10_000, interval: 100 },
    );
    expect(answer).toMatchObject({ closed: false });
    expect({ db: Number(recorded.db_bytes), storage: Number(recorded.storage_bytes) }).toEqual(before);
    // The size can also change between here and the checks below, so their margins are wide.
    const { db } = before;
    expect(await check({ dbLimit: limitOver(db, 90) })).toMatchObject({ closed: true });
    expect((await latch()).closed_for).toBe("database");
    expect(await check({ dbLimit: limitAt(db, 50) })).toMatchObject({ closed: true });
    await sql`select private.reopen_signups()`;
    expect((await latch()).closed_at).toBeNull();
  });

  it("closes for egress the same way, from the image units and the file reads counted this cycle", async () => {
    await takeImage(a, 3);
    await takeImage(b, 1);
    expect((await countRead(a.id, 300_000)).error).toBeNull();
    const count = await counted();
    expect(count.start).toBe(await cycleStart(1));
    expect(count.bytes).toBeGreaterThanOrEqual(300_000);
    const egress = await expectedEgress();
    expect(egress).toBeGreaterThanOrEqual(Math.ceil((4 * UNIT + 300_000) * 1.25));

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
    await expect(sql`update private.capacity set cycle_day = 0`).rejects.toThrow();
    await expect(sql`update private.capacity set cycle_day = 32`).rejects.toThrow();
    await expect(sql`update private.capacity set counted_cycle_bytes = null`).rejects.toThrow(/capacity_counted_pair/);
    await expect(sql`update private.capacity set counted_cycle_bytes = -1`).rejects.toThrow();
    // The 29th to 31st are days a cycle can start on.
    for (const day of [29, 30, 31]) await sql`update private.capacity set cycle_day = ${day}`;
  });
});

// QA on PR #141. Round 1: a sum of the files still stored fell on each
// delete, so saving and deleting moved real egress past the limit unseen.
// Round 2: counting every storage write let one account close sign-ups in
// under a minute by copying and deleting a file, with no real egress. The
// estimate now counts where Supabase sends bytes: the worker's file reads
// (count_file_read) and the image route's admitted units.
describe("the egress estimate", () => {
  it("does not move for storage writes: copy-and-delete and upload-and-delete rounds by one session, with no item and no read", async () => {
    const before = { egress: await egressNow(), counted: await counted(), units: await servedUnits() };
    for (let round = 0; round < 20; round++) {
      const source = await storeImage(a, 1_000_000);
      const copy = `${a.id}/${randomUUID()}.png`;
      await copyFile(a, source.path, copy);
      const removed = await a.client.storage.from("items").remove([source.path, copy]);
      expect(removed.error).toBeNull();
      expect(removed.data).toHaveLength(2);
    }
    for (let round = 0; round < 20; round++) {
      const image = await storeImage(a, 1_000_000);
      expect((await a.client.storage.from("items").remove([image.path])).error).toBeNull();
    }
    expect(await counted()).toEqual(before.counted);
    expect(await servedUnits()).toBe(before.units);
    expect(await egressNow()).toBe(before.egress);
  });

  it("counts the worker's reads and the image route's units to the byte, and no delete of a file, an item or an account lowers it", async () => {
    const c = await createUserWithData("capacity-c");
    made.push(c.id);
    await parkQueuedJobs(c);

    // (i) The worker read 5 MB of c's: deleting the item and its file takes nothing off.
    const start = await counted();
    expect((await countRead(c.id, 5_000_000)).error).toBeNull();
    expect((await counted()).bytes).toBe(start.bytes + 5_000_000);
    const read = await egressNow();
    expect(read).toBe(await expectedEgress());
    // As the app deletes an item (src/lib/items/delete.ts): the file first, then the row, with c's own session.
    const removed = await c.client.storage.from("items").remove([c.filePath]);
    expect(removed.data).toHaveLength(1);
    const deleted = await c.client.rpc("delete_item", { p_item_id: c.imageItemId });
    expect(deleted.error).toBeNull();
    expect((await sql`select 1 from public.items where id = ${c.imageItemId}`).length).toBe(0);
    expect(await egressNow()).toBe(read);

    // (ii) c's images through the route, then c's account is deleted: its units stay, and a's row is left alone.
    await routeImage(a, 2);
    const aRow = await requestCounts().then((rows) => rows.filter((row) => row.user_id === a.id));
    expect(aRow).toHaveLength(1);
    for (let call = 0; call < 3; call++) expect((await routeImage(c, 40)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect((await month(c))?.month_units).toBe("120");
    const served = await egressNow();
    expect(served).toBe(await expectedEgress());
    expect(served).toBeGreaterThan(read);
    const beforeDelete = await counted();
    await deleteAccount(c.id);
    expect(await month(c)).toBeUndefined();
    expect((await counted()).bytes).toBe(beforeDelete.bytes + 120 * UNIT);
    expect(await egressNow()).toBe(served);
    expect(await requestCounts().then((rows) => rows.filter((row) => row.user_id === a.id))).toEqual(aRow);
  });

  // USE-115, decision 166: a small copy counts its stored length, not 256 KiB.
  // Sizes that are multiples of 4, so that 1.25 times them is whole.
  it("counts the small copies the image route sent by their real bytes, and keeps a deleted account's", async () => {
    const e = await signedIn("capacity-small");
    const before = await egressNow();
    expect(before).toBe(await expectedEgress());
    for (const bytes of [30_028, 61_468]) await countSmall(e, bytes);
    const served = await egressNow();
    expect(served).toBe(before + (30_028 + 61_468) * 1.25);
    expect(served).toBe(await expectedEgress());
    // No unit of 256 KiB was counted for them.
    expect((await month(e))?.month_units).toBe("0");

    const beforeDelete = await counted();
    await deleteAccount(e.id);
    expect(await month(e)).toBeUndefined();
    expect((await counted()).bytes).toBe(beforeDelete.bytes + 30_028 + 61_468);
    expect(await egressNow()).toBe(served);
  });

  it("does not carry a deleted account's small copies' bytes from an earlier cycle (USE-115)", async () => {
    const f = await signedIn("capacity-small-old");
    await countSmall(f, 5000);
    await sql`update private.request_counts set month_start = month_start - 40, month_sent_start = month_sent_start - 40 where user_id = ${f.id} and kind = 'image'`;
    const before = await counted();
    await deleteAccount(f.id);
    expect(await month(f)).toBeUndefined();
    expect(await counted()).toEqual(before);
  });

  it("does not carry a deleted account's units from an earlier cycle", async () => {
    const d = await signedIn("capacity-d");
    expect((await takeImage(d, 5)).error).toBeNull();
    // The clock moved on: d's units belong to an earlier cycle, which this cycle's count must not take.
    await sql`update private.request_counts set month_start = month_start - 40 where user_id = ${d.id} and kind = 'image'`;
    const before = await counted();
    await deleteAccount(d.id);
    expect(await month(d)).toBeUndefined();
    expect(await counted()).toEqual(before);
  });

  // USE-105's deletions remove the account in SQL, not through the account-administration API the test above uses:
  // its request_counts row must still go through the keep trigger, or a person could lower the estimate by leaving.
  it("keeps the units of an account deleted from Settings or by the owner's SQL Editor step (USE-105)", async () => {
    const own = await signedIn("capacity-own");
    for (let call = 0; call < 2; call++) expect((await routeImage(own, 30)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect((await month(own))?.month_units).toBe("60");
    const served = await egressNow();
    expect(served).toBe(await expectedEgress());
    expect(served).toBeGreaterThan(0);
    const before = await counted();
    // A session an email code just opened, as the Delete account screen calls it.
    expect((await own.client.rpc("delete_own_account")).data).toBe("deleted");
    expect((await sql`select 1 from auth.users where id = ${own.id}`).length).toBe(0);
    expect(await month(own)).toBeUndefined();
    expect((await counted()).bytes).toBe(before.bytes + 60 * UNIT);
    expect(await egressNow()).toBe(served);

    const email = `capacity-owner-${randomUUID()}@example.com`;
    const byOwner = { id: await createAccount(email), client: await signInWithCode(email) };
    made.push(byOwner.id);
    expect((await routeImage(byOwner, 25)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    const servedAgain = await egressNow();
    expect(servedAgain).toBeGreaterThan(served);
    const beforeOwner = await counted();
    expect((await sql`select private.delete_account(${email}) as answer`)[0].answer).toBe("deleted");
    expect(await month(byOwner)).toBeUndefined();
    expect((await counted()).bytes).toBe(beforeOwner.bytes + 25 * UNIT);
    expect(await egressNow()).toBe(servedAgain);
  });

  it("counts a direct caller's units only up to 400 a UTC day, whatever limits they pass", async () => {
    for (let call = 0; call < 30; call++) {
      const { data, error } = await takeImage(a, 40);
      expect(error).toBeNull();
      expect(data).toEqual({ allowed: true, retry_after_seconds: 0 });
    }
    const [row] = await sql`select day_count, month_units::text from private.request_counts where user_id = ${a.id} and kind = 'image'`;
    // 1,200 units asked for and admitted; 400 counted.
    expect({ ...row }).toEqual({ day_count: 1200, month_units: "400" });
  });

  it("counts only an admitted request's units: past the route's day of 10, nothing is added", async () => {
    const asks = [];
    for (let call = 0; call < 4; call++) asks.push((await b.client.rpc("take_image_request", { p_units: 4, p_per_minute: 200, p_per_day: 10 })).data.allowed);
    expect(asks).toEqual([true, true, false, false]);
    expect((await month(b))?.month_units).toBe("8");
  });

  it("counts only the part of a request under the day's 400", async () => {
    for (let call = 0; call < 9; call++) await takeImage(a, 40);
    await takeImage(a, 30);
    expect((await month(a))?.month_units).toBe("390");
    await takeImage(a, 40);
    expect((await month(a))?.month_units).toBe("400");
    await takeImage(a, 1);
    expect((await month(a))?.month_units).toBe("400");
  });

  it("keeps one account's direct calls, uploads, copies and deletes out of another's count", async () => {
    await routeImage(a, 3);
    const aRow = (await requestCounts()).filter((row) => row.user_id === a.id);
    expect(aRow.map((row) => row.month_units)).toEqual(["3"]);
    const before = await counted();

    await takeImage(b, 40);
    await takeImage(b, 40);
    const source = await storeImage(b, 50_000);
    const copy = `${b.id}/${randomUUID()}.png`;
    await copyFile(b, source.path, copy);
    expect((await b.client.storage.from("items").remove([source.path, copy])).data).toHaveLength(2);

    expect((await requestCounts()).filter((row) => row.user_id === a.id)).toEqual(aRow);
    expect((await month(b))?.month_units).toBe("80");
    expect(await counted()).toEqual(before);

    // A worker read for a adds to the cycle's count, and since USE-166 to a's own image row and no other.
    const rows = await requestCounts();
    expect((await countRead(a.id, 70_000)).error).toBeNull();
    expect((await counted()).bytes).toBe(before.bytes + 70_000);
    const after = await requestCounts();
    expect(after.filter((row) => row.user_id !== a.id)).toEqual(rows.filter((row) => row.user_id !== a.id));
    const aImage = after.find((row) => row.user_id === a.id && row.kind === "image");
    expect({ units: aImage?.month_units, read: aImage?.month_read_bytes }).toEqual({ units: "3", read: "70000" });
  });

  it("lets only the service role call count_file_read, for one account and 0 to 16 MiB", async () => {
    const before = await counted();
    for (const client of [anon, a.client]) {
      const { error } = await client.rpc("count_file_read", { p_user_id: a.id, p_bytes: 1000 });
      expect(error?.code).toBe("42501");
    }
    expect(await counted()).toEqual(before);
    expect((await countRead(null, 1000)).error?.code).toBe("42501");
    for (const bytes of [-1, 16_777_217, null]) expect((await countRead(a.id, bytes)).error?.code, String(bytes)).toBe("22023");
    expect((await countRead(a.id, 0)).error).toBeNull();
    expect(await counted()).toEqual(before);
    // The positive side: the most one call takes.
    expect((await countRead(a.id, 16_777_216)).error).toBeNull();
    expect((await counted()).bytes).toBe(before.bytes + 16_777_216);

    const [row] = await sql`
      select pg_get_function_identity_arguments(p.oid) as arguments, pg_get_function_result(p.oid) as result, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'count_file_read'`;
    expect({ ...row }).toEqual({ arguments: "p_user_id uuid, p_bytes integer", result: "void", definer: true, anon: false, authenticated: false, service_role: true });
  });

  it("starts the cycle's count again in a later cycle, and keeps adding when cycle_day moved earlier", async () => {
    const kept = await counted();
    const start = await cycleStart(1);
    try {
      await sql`update private.capacity set counted_cycle_start = ${start}::date - 40, counted_cycle_bytes = 900000000`;
      expect((await countRead(a.id, 1_000)).error).toBeNull();
      expect(await counted()).toEqual({ start, bytes: 1_000 });
      // The stored start is later than the cycle cycle_day now gives: the owner moved it earlier. Nothing is lost.
      await sql`update private.capacity set counted_cycle_start = ${start}::date + 5`;
      expect((await countRead(a.id, 2_000)).error).toBeNull();
      const later = (await sql`select (${start}::date + 5)::text as d`)[0].d as string;
      expect(await counted()).toEqual({ start: later, bytes: 3_000 });
      // And the check counts it, being of this cycle or later.
      expect(await egressNow()).toBe(await expectedEgress());
    } finally {
      await sql`update private.capacity set counted_cycle_start = ${kept.start}::date, counted_cycle_bytes = ${kept.bytes + 3_000}`;
    }
  });

  it("has no trigger on storage's files that counts anything, and one on request_counts that keeps a deleted account's units and small copies' bytes", async () => {
    // Ours, whatever they are named: a function outside storage's own schema that touches the capacity row or its count.
    const ours = await sql`
      select t.tgname as name, p.prosrc ~* 'capacity' as counts from pg_trigger t
        join pg_proc p on p.oid = t.tgfoid join pg_namespace n on n.oid = p.pronamespace
       where t.tgrelid = 'storage.objects'::regclass and not t.tgisinternal and n.nspname <> 'storage'
       order by 1`;
    // The positive side: the file limit's trigger is found, and counts nothing.
    expect(ours.map((row) => ({ ...row }))).toEqual([{ name: "items_file_limit", counts: false }]);
    const [{ stale }] = await sql`select count(*)::int as stale from pg_proc where proname = 'capacity_count_stored'`;
    expect(stale).toBe(0);
    const triggers = await sql`
      select t.tgname as name, pg_get_triggerdef(t.oid) as def from pg_trigger t
       where t.tgrelid = 'private.request_counts'::regclass and not t.tgisinternal order by 1`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      {
        name: "request_counts_capacity_keep",
        // USE-115: a row with only small copies' bytes is kept too.
        def: "CREATE TRIGGER request_counts_capacity_keep AFTER DELETE ON private.request_counts FOR EACH ROW WHEN (((old.kind = 'image'::text) AND ((old.month_units > 0) OR (old.month_sent_bytes > 0)))) EXECUTE FUNCTION private.capacity_keep_departed()",
      },
    ]);
  });

  it("never holds an upload up: the capacity row locked in another session, an upload still finishes, and never waits for it", async () => {
    const stored = await sql.begin(async (tx) => {
      const [{ pid }] = await tx`select pg_backend_pid() as pid from private.capacity for update`;
      return answerWithoutWaitingFor(sql, pid, storeImage(a, 100_000), "the upload");
    });
    expect((await a.client.storage.from("items").remove([stored.path])).error).toBeNull();
  });

  it("holds the image limit's day within the units the estimate counts", async () => {
    const [{ units }] = await sql`select private.capacity_image_units_per_day() as units`;
    expect(DEFAULT_REQUEST_LIMITS.image.perDay).toBeLessThanOrEqual(units);
  });

  it("seeds the cycle's count on upgrade with twice the images stored this cycle, as the migration runs it", async () => {
    const migration = readFileSync(new URL("../../supabase/migrations/20261216170000_capacity.sql", import.meta.url), "utf8");
    const from = migration.indexOf("update private.capacity c set\n  counted_cycle_start");
    const seed = migration.slice(from, migration.indexOf("where c.id;", from) + "where c.id;".length);
    expect(from).toBeGreaterThan(0);
    const ROLLBACK = new Error("roll back");
    const seen = await sql
      .begin(async (tx) => {
        // One image of an earlier cycle, which the seed must leave out.
        const [{ name }] = await tx`select name from storage.objects where bucket_id = 'items' and name like ${a.id + "/%"} order by created_at limit 1`;
        await tx`update storage.objects set created_at = created_at - interval '40 days' where bucket_id = 'items' and name = ${name}`;
        await tx`update private.capacity set counted_cycle_start = null, counted_cycle_bytes = null`;
        await tx.unsafe(seed);
        const [row] = await tx`
          select c.counted_cycle_start::text as start, c.counted_cycle_bytes::text as bytes,
                 (select 2 * coalesce(sum(private.object_bytes(o.metadata)), 0) from storage.objects o
                   where o.bucket_id = 'items' and o.created_at >= (private.capacity_cycle_start((now() at time zone 'utc')::date, 1::smallint)::timestamp at time zone 'utc'))::text as expected,
                 (select private.object_bytes(o.metadata) from storage.objects o where o.bucket_id = 'items' and o.name = ${name})::text as old
            from private.capacity c`;
        throw Object.assign(ROLLBACK, { row: { ...row } });
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
        return (error as Error & { row: Record<string, string> }).row;
      });
    expect(seen.start).toBe(await cycleStart(1));
    expect(Number(seen.expected)).toBeGreaterThan(0);
    expect(Number(seen.old)).toBeGreaterThan(0);
    expect(seen.bytes).toBe(seen.expected);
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
    for (const day of [1, 10, 28, 29, 30, 31]) {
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

  it("finds a cycle's first day across months and years, turning over the day after it", async () => {
    // The cycle day itself still counts in the cycle before: Supabase turns over at some time on that day, never before it.
    expect(await cycleStart(1, "2026-12-16")).toBe("2026-12-01");
    expect(await cycleStart(16, "2026-12-16")).toBe("2026-11-16");
    expect(await cycleStart(16, "2026-12-17")).toBe("2026-12-16");
    expect(await cycleStart(17, "2026-12-16")).toBe("2026-11-17");
    expect(await cycleStart(1, "2026-12-01")).toBe("2026-11-01");
    expect(await cycleStart(1, "2026-12-02")).toBe("2026-12-01");
    expect(await cycleStart(1, "2027-01-01")).toBe("2026-12-01");
    expect(await cycleStart(10, "2026-01-05")).toBe("2025-12-10");
    expect(await cycleStart(28, "2026-03-01")).toBe("2026-02-28");
    expect(await cycleStart(28, "2026-03-31")).toBe("2026-03-28");
  });

  it("starts a cycle of the 29th to 31st on a shorter month's last day, as Supabase does, so it never turns over early", async () => {
    const cases: [number, string, string][] = [
      // A cycle of the 31st: February's starts on its last day, and the count turns over the day after.
      [31, "2026-02-28", "2026-01-31"],
      [31, "2026-03-01", "2026-02-28"],
      [31, "2026-03-31", "2026-02-28"],
      [31, "2026-04-01", "2026-03-31"],
      [31, "2026-04-30", "2026-03-31"],
      [31, "2026-05-01", "2026-04-30"],
      [31, "2026-05-31", "2026-04-30"],
      [31, "2026-06-01", "2026-05-31"],
      [31, "2027-01-01", "2026-12-31"],
      // Leap years: February has the 29th.
      [31, "2028-02-29", "2028-01-31"],
      [31, "2028-03-01", "2028-02-29"],
      [30, "2028-02-29", "2028-01-30"],
      [30, "2028-03-01", "2028-02-29"],
      [30, "2028-03-30", "2028-02-29"],
      [30, "2028-03-31", "2028-03-30"],
      [29, "2028-03-01", "2028-02-29"],
      [29, "2027-02-28", "2027-01-29"],
      [29, "2027-03-01", "2027-02-28"],
      [29, "2027-03-29", "2027-02-28"],
      [29, "2027-03-30", "2027-03-29"],
      [30, "2026-12-31", "2026-12-30"],
      [30, "2027-01-01", "2026-12-30"],
    ];
    for (const [day, today, start] of cases) expect(await cycleStart(day, today), `day ${day} on ${today}`).toBe(start);
    await expect(sql`select private.capacity_cycle_start('2026-12-16', 32::smallint)`).rejects.toThrow();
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

// The migration runs with cycle_day 1, and the owner sets the real day after it (README). QA round 3 on PR
// #141: on 17 December, a day of 10 or 16 set straight after the push put the seed and every count since it
// in a past cycle, and the estimate fell to 0. No count is kept under a cycle earlier than the day before the
// push (counting_from).
describe("the push's cycle", () => {
  const at = async (today: string) => (await sql`select private.capacity_count_start(${today}::date)::text as start`)[0].start as string;

  it("keeps every count under the day before the push, whatever cycle day is set on the push's day, and turns over as before after it", async () => {
    try {
      // Pushed on 17 December 2026.
      await sql`update private.capacity set counting_from = '2026-12-16'`;
      for (let day = 1; day <= 31; day++) {
        await sql`update private.capacity set cycle_day = ${day}`;
        expect(await at("2026-12-17"), `cycle day ${day}`).toBe("2026-12-16");
      }
      // The first turnover after the push is where cycle_day alone puts it: at 00:00 UTC on the day after
      // the cycle's first day, also when the push fell on that first day (the 17th).
      const turnovers: [number, string, string][] = [
        [1, "2027-01-01", "2027-01-02"],
        [10, "2027-01-10", "2027-01-11"],
        [16, "2027-01-16", "2027-01-17"],
        [17, "2026-12-17", "2026-12-18"],
        [18, "2026-12-18", "2026-12-19"],
        [25, "2026-12-25", "2026-12-26"],
        [31, "2026-12-31", "2027-01-01"],
      ];
      for (const [day, last, first] of turnovers) {
        await sql`update private.capacity set cycle_day = ${day}`;
        expect(await at(last), `cycle day ${day}, ${last}`).toBe("2026-12-16");
        expect(await at(first), `cycle day ${day}, ${first}`).toBe(await cycleStart(day, first));
        expect(await at(first) > "2026-12-16", `cycle day ${day}, ${first}`).toBe(true);
      }
      // Long after the push, the day before it changes nothing.
      await sql`update private.capacity set cycle_day = 10`;
      expect(await at("2027-03-05")).toBe("2027-02-10");
    } finally {
      await sql`update private.capacity set counting_from = '2000-01-01', cycle_day = 1`;
    }
  });

  it("keeps the seed and the counts since the push in the estimate when the owner sets any cycle day straight after it", async () => {
    const kept = await counted();
    try {
      // Pushed today: the migration's own counting_from, and its seed under the cycle it gives.
      await sql`update private.capacity set counting_from = (now() at time zone 'utc')::date - 1, cycle_day = 1`;
      await sql`update private.capacity set counted_cycle_start = private.capacity_count_start((now() at time zone 'utc')::date), counted_cycle_bytes = 5000000`;
      expect((await takeImage(a, 3)).error).toBeNull();
      expect((await countRead(a.id, 1_000)).error).toBeNull();
      const pushed = await egressNow();
      expect(pushed).toBeGreaterThanOrEqual(Math.ceil((5_000_000 + 1_000 + 3 * UNIT) * 1.25));
      for (let day = 1; day <= 31; day++) {
        await sql`update private.capacity set cycle_day = ${day}`;
        expect(await egressNow(), `cycle day ${day}`).toBe(pushed);
      }
      // And counting goes on adding to it, under the day set.
      await sql`update private.capacity set cycle_day = 10`;
      expect((await takeImage(a, 2)).error).toBeNull();
      expect((await countRead(a.id, 500)).error).toBeNull();
      expect((await month(a))?.month_units).toBe("5");
      expect((await counted()).bytes).toBe(5_001_500);
      expect(await egressNow()).toBeGreaterThanOrEqual(pushed + Math.floor((2 * UNIT + 500) * 1.25));
    } finally {
      await sql`update private.capacity set counting_from = '2000-01-01', cycle_day = 1`;
      await sql`update private.capacity set counted_cycle_start = ${kept.start}::date, counted_cycle_bytes = ${kept.start === null ? null : kept.bytes}`;
    }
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
      "counted_cycle_start date",
      "counted_cycle_bytes bigint",
      "counting_from date",
      // USE-166: the owner's one number for every account, in MB.
      "account_budget_mb integer",
    ]);
    const [{ references }] = await sql`select count(*)::int as references from pg_constraint where conrelid = 'private.capacity'::regclass and contype = 'f'`;
    expect(references).toBe(0);
    for (const client of [anon, a.client, admin]) {
      const viaApi = await client.schema("private").from("capacity").select("closed_at");
      expect(viaApi.error).not.toBeNull();
      expect(viaApi.data).toBeNull();
    }
  });

  it("lets no API role or the service role reopen sign-ups, read the latch, find a cycle's start, or add to the cycle's count but through count_file_read", async () => {
    const rows = await sql`
      select p.proname as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             p.prosecdef as definer
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private'
         and p.proname in ('reopen_signups', 'signups_closed_by_capacity', 'capacity_cycle_start', 'capacity_count_start', 'capacity_add_counted', 'capacity_keep_departed', 'capacity_image_units_per_day', 'capacity_served')
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "capacity_add_counted", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "capacity_count_start", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "capacity_cycle_start", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "capacity_image_units_per_day", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "capacity_keep_departed", anon: false, authenticated: false, service_role: false, definer: true },
      // USE-115: every account's image bytes in the estimate, read by check_capacity only.
      { name: "capacity_served", anon: false, authenticated: false, service_role: false, definer: false },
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
  const SAME_ORIGIN = new Headers({ origin: "http://app.example.test", host: "app.example.test", "x-forwarded-proto": "http", "sec-fetch-site": "same-origin" });
  const address = (name: string) => `${name}-${randomUUID()}@example.com`;

  function signUp(email: string, calls: string[]) {
    const data = new FormData();
    data.set("email", email);
    data.set("agree", "yes");
    data.set("terms", VERSION);
    return runSignUp(data, {
      headers: async () => SAME_ORIGIN,
      settings: () => OPEN,
      botCheck: offHostBotCheck,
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
