import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { imageUnits } from "@/lib/limits/requests";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";

// take_image_file (USE-183, decision 173, threats 258 and 259): the image
// route's count of one of the caller's own pictures, from storage's own
// record of its file, before storage is asked for it. What it answers, what
// it counts and on whose row, and that it answers nothing about another
// account's item, whatever the caller names. The route's use of it is in
// tests/db/image-route.test.ts, and its place in an account's deletion in
// tests/db/delete-account.test.ts.
//
// Storage's record is planted in storage.objects as the owner, with the size
// and ETag storage writes. The function reads the record and never a file,
// so no file is behind it. Every case runs as two accounts, A and B, each
// with pictures of its own, and every refusal has a case let in beside it.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 6, onnotice: () => {} });

const UNIT = 262_144;
const MAX = 10 * 1024 * 1024;
const NO_LIMIT = 9_999_999;
const TAG = '"5d41402abc4b2a76b9719d911017c592"';
const NOTHING = { retry_after_seconds: null, budget_resets_at: null, file_bytes: null, etag: null };

let a: TestUser;
let b: TestUser;
/** Items and records a test planted, removed after it. */
const planted: { itemId: string; path: string }[] = [];

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("file-count-a"), createUserWithData("file-count-b")]);
  await parkQueuedJobs(a, b);
}, 60_000);

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterEach(async () => {
  const done = planted.splice(0);
  if (done.length === 0) return;
  const removed = await admin.from("items").delete().in("id", done.map((item) => item.itemId));
  if (removed.error) throw new Error(`remove items: ${removed.error.message}`);
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${done.map((item) => item.path)})`;
  });
});

afterAll(async () => {
  try {
    await Promise.all([deleteUser(a), deleteUser(b)]);
  } finally {
    await sql.end();
  }
});

/**
 * An image item of `user`'s, and storage's record of its file with
 * `metadata` as storage writes it; with `record: false`, the item alone.
 */
async function picture(user: TestUser, metadata: Record<string, unknown> = { size: 1000, eTag: TAG }, { record = true } = {}) {
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.png`;
  const item = await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "image", status: "ready", file_path: path, skip_ai: true });
  if (item.error) throw new Error(`plant item: ${item.error.message}`);
  planted.push({ itemId, path });
  if (record) await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${path}, ${sql.json({ mimetype: "application/octet-stream", ...metadata })})`;
  return { itemId, path };
}

type Answer = { outcome: string; retry_after_seconds: number | null; budget_resets_at: string | null; file_bytes: number | null; etag: string | null };

/** take_image_file as `user`, through the Data API with the user's own session, as the route calls it. */
async function take(user: TestUser, itemId: string, ifNoneMatch: string | null = null, perMinute = NO_LIMIT, perDay = NO_LIMIT) {
  const { data, error } = await user.client.rpc("take_image_file", { p_item_id: itemId, p_if_none_match: ifNoneMatch, p_per_minute: perMinute, p_per_day: perDay });
  return { answer: (Array.isArray(data) ? data[0] : data) as Answer | null, error };
}

type Counts = { minute_count: number; day_count: number; sent_day_units: number | null; month_units: string; month_read_bytes: string };
async function counts(user: { id: string }): Promise<Counts | null> {
  const [found] = await sql<Counts[]>`
    select minute_count, day_count, sent_day_units, month_units::text, month_read_bytes::text
      from private.request_counts where user_id = ${user.id} and kind = 'image'`;
  return found ? { ...found } : null;
}

/** `user`'s image row, as the route's first count makes it: one rate unit, nothing sent. */
async function firstCount(user: { id: string }) {
  await sql`select private.count_request_units(${user.id}::uuid, 'image', ${NO_LIMIT}, ${NO_LIMIT}, 1)`;
}

const allowance = async () => Number((await sql`select account_budget_mb::bigint * 1000000 as bytes from private.capacity`)[0].bytes);
const turnover = async () => new Date((await sql`select private.capacity_turnover_after((now() at time zone 'utc')::date) as at`)[0].at).toISOString();
const capacityRow = async () => (await sql`select to_jsonb(c) as row from private.capacity c`)[0].row;

/** As `user`, in SQL, without the Data API's pre-request: what the route's session client reaches. */
async function asAccount(tx: postgres.TransactionSql, user: { id: string }) {
  await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, role: "authenticated" })}, true)`;
  await tx`set local role authenticated`;
}

describe("one account and another (CLAUDE.md rule 1)", () => {
  it("answers B for A's picture as for no picture at all, even with A's own ETag, and counts nothing on either row", async () => {
    const mine = await picture(a, { size: 1_048_576, eTag: TAG });
    // A's own count of it, so A's row is there to stay as it is.
    expect((await take(a, mine.itemId)).answer).toMatchObject({ outcome: "allowed" });
    const before = await counts(a);
    expect(before).not.toBeNull();
    for (const [itemId, tag] of [
      [mine.itemId, null],
      [mine.itemId, TAG],
      [mine.itemId, `W/${TAG}`],
      [a.imageItemId, null],
    ] as const) {
      const { answer, error } = await take(b, itemId, tag);
      expect(error, `${itemId} ${tag}`).toBeNull();
      expect(answer, `${itemId} ${tag}`).toEqual({ outcome: "missing", ...NOTHING });
    }
    expect(await counts(a)).toEqual(before);
    expect(await counts(b)).toBeNull();

    // B's own picture is counted, on B's row alone.
    const own = await picture(b, { size: 1000, eTag: TAG });
    expect((await take(b, own.itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: 1000 });
    expect(await counts(b)).toMatchObject({ month_units: "1" });
    expect(await counts(a)).toEqual(before);
  });

  it("counts A's own picture of 1 MiB as 4 units: the rest of the rate and all of them sent, on A's row only, and never the shared row", async () => {
    const { itemId } = await picture(a, { size: 1_048_576, eTag: TAG });
    const shared = await capacityRow();
    const { answer, error } = await take(a, itemId);
    expect(error).toBeNull();
    expect(answer).toEqual({ outcome: "allowed", retry_after_seconds: 0, budget_resets_at: null, file_bytes: 1_048_576, etag: TAG });
    // The route's first count took one rate unit; this takes the other 3.
    expect(await counts(a)).toMatchObject({ minute_count: 3, day_count: 3, sent_day_units: 4, month_units: "4", month_read_bytes: "0" });
    expect(await counts(b)).toBeNull();
    expect(await capacityRow()).toEqual(shared);
  });

  it.each([
    [1, 1],
    [UNIT, 1],
    [UNIT + 1, 2],
    [1_000_029, 4],
    [MAX, 40],
  ])("counts a file of %i bytes as %i units, as the app's own sum does", async (size, units) => {
    expect(imageUnits(size)).toBe(units);
    const { itemId } = await picture(a, { size, eTag: TAG });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: size });
    expect(await counts(a)).toMatchObject({ day_count: units - 1, sent_day_units: units, month_units: String(units) });
  });

  it("takes the size storage records as contentLength when it records no size, as the file limit does", async () => {
    const { itemId } = await picture(a, { contentLength: UNIT + 1, eTag: TAG });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: UNIT + 1 });
    expect(await counts(a)).toMatchObject({ month_units: "2" });
  });
});

describe("a revalidation (USE-166, the owner's decision 2)", () => {
  it("answers the stored file's own ETag not_modified, strong or weak, quoted or not, counting nothing", async () => {
    const { itemId } = await picture(a, { size: 1_048_576, eTag: TAG });
    for (const tag of [TAG, `W/${TAG}`, TAG.slice(1, -1)]) {
      const { answer, error } = await take(a, itemId, tag);
      expect(error, tag).toBeNull();
      expect(answer, tag).toEqual({ outcome: "not_modified", ...NOTHING, etag: TAG });
    }
    expect(await counts(a)).toBeNull();
    // A stored weak tag is the same file as its strong form.
    const weak = await picture(a, { size: 1000, eTag: `W/${TAG}` });
    expect((await take(a, weak.itemId, TAG)).answer).toMatchObject({ outcome: "not_modified", etag: `W/${TAG}` });
    expect(await counts(a)).toBeNull();
  });

  it("reads the file, counted, for any other tag, an empty one, one too long, or a file whose record has no tag", async () => {
    const { itemId } = await picture(a, { size: 1000, eTag: TAG });
    const untagged = await picture(a, { size: 1000 });
    const asked: [string, string | null][] = [
      [itemId, '"0000"'],
      [itemId, ""],
      [itemId, '""'],
      [itemId, `${TAG}x`],
      [itemId, `"${"5".repeat(300)}"`],
      [untagged.itemId, TAG],
      [untagged.itemId, '""'],
    ];
    for (const [id, tag] of asked) expect((await take(a, id, tag)).answer, String(tag)).toMatchObject({ outcome: "allowed", file_bytes: 1000 });
    expect(await counts(a)).toMatchObject({ month_units: String(asked.length) });
  });
});

describe("refusals: nothing is read, so nothing is counted as sent (threat 259)", () => {
  it("refuses the rest of a file's rate units at the day's limit, counting the refusal in the rate and nothing sent", async () => {
    const { itemId } = await picture(a, { size: 1_048_576, eTag: TAG });
    await firstCount(a);
    // The file's other 3 units take A's day to 101 of 100.
    await sql`update private.request_counts set day_count = 98 where user_id = ${a.id} and kind = 'image'`;
    const { answer } = await take(a, itemId, null, NO_LIMIT, 100);
    expect(answer).toMatchObject({ outcome: "slow_down", budget_resets_at: null, file_bytes: null, etag: null });
    expect(answer!.retry_after_seconds).toBeGreaterThan(0);
    expect(await counts(a)).toMatchObject({ day_count: 101, sent_day_units: null, month_units: "0" });

    // At 97 they take it to 100 exactly, and the file is counted.
    await sql`update private.request_counts set day_count = 97 where user_id = ${a.id} and kind = 'image'`;
    expect((await take(a, itemId, null, NO_LIMIT, 100)).answer).toMatchObject({ outcome: "allowed" });
    expect(await counts(a)).toMatchObject({ day_count: 100, sent_day_units: 4, month_units: "4" });
  });

  it("refuses at A's allowance with the turnover, counting nothing sent, while B is counted", async () => {
    const small = await picture(a, { size: 1000, eTag: TAG });
    const large = await picture(a, { size: 1_048_576, eTag: TAG });
    await firstCount(a);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${await allowance()} where user_id = ${a.id} and kind = 'image'`;
    const before = await counts(a);

    const { answer } = await take(a, small.itemId);
    expect(answer).toMatchObject({ outcome: "data_budget", file_bytes: null, etag: null });
    expect(new Date(answer!.budget_resets_at!).toISOString()).toBe(await turnover());
    expect(Math.abs(answer!.retry_after_seconds! - (Date.parse(answer!.budget_resets_at!) - Date.now()) / 1000)).toBeLessThan(5);
    expect(await counts(a)).toEqual(before);
    // A larger file's rate units are counted first, as every refusal is; nothing is sent.
    expect((await take(a, large.itemId)).answer).toMatchObject({ outcome: "data_budget" });
    expect(await counts(a)).toEqual({ ...before, minute_count: before!.minute_count + 3, day_count: before!.day_count + 3 });

    const own = await picture(b, { size: 1000, eTag: TAG });
    expect((await take(b, own.itemId)).answer).toMatchObject({ outcome: "allowed" });
    expect(await counts(b)).toMatchObject({ month_units: "1" });
  });

  it("lets A in under its allowance by no more than the one file whose count found it under", async () => {
    const { itemId } = await picture(a, { size: MAX, eTag: TAG });
    await firstCount(a);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${(await allowance()) - 1} where user_id = ${a.id} and kind = 'image'`;
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: MAX });
    expect(await counts(a)).toMatchObject({ month_units: "40" });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "data_budget" });
    expect(await counts(a)).toMatchObject({ month_units: "40" });
  });

  it("counts at most 400 sent units in a UTC day, as every image count does", async () => {
    const { itemId } = await picture(a, { size: 1_048_576, eTag: TAG });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed" });
    await sql`update private.request_counts set sent_day_units = 398 where user_id = ${a.id} and kind = 'image'`;
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed" });
    expect(await counts(a)).toMatchObject({ sent_day_units: 400, month_units: "6" });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed" });
    expect(await counts(a)).toMatchObject({ sent_day_units: 400, month_units: "6" });
  });
});

describe("what is not a picture that can be read", () => {
  it("answers missing for a picture storage holds no file for, an item that is not a picture, and an id that names nothing, counting nothing", async () => {
    const bare = await picture(a, {}, { record: false });
    for (const itemId of [bare.itemId, a.itemId, randomUUID()]) {
      const { answer, error } = await take(a, itemId);
      expect(error, itemId).toBeNull();
      expect(answer, itemId).toEqual({ outcome: "missing", ...NOTHING });
    }
    expect(await counts(a)).toBeNull();
  });

  it.each([
    ["no bytes", { size: 0, eTag: TAG }],
    ["no size at all", { eTag: TAG }],
    ["one byte more than the bucket's largest file", { size: MAX + 1, eTag: TAG }],
  ])("answers unusable for a record of %s, counting nothing", async (_what, metadata) => {
    const { itemId } = await picture(a, metadata);
    expect((await take(a, itemId)).answer).toEqual({ outcome: "unusable", ...NOTHING });
    expect((await take(a, itemId, TAG)).answer?.outcome).toBe("unusable");
    expect(await counts(a)).toBeNull();
  });
});

describe("who may call it", () => {
  it("is for signed-in accounts only: no grant to anon or the service role, and a role with no account is refused", async () => {
    const { itemId } = await picture(a, { size: 1000, eTag: TAG });
    const args = { p_item_id: itemId, p_if_none_match: null, p_per_minute: NO_LIMIT, p_per_day: NO_LIMIT };
    expect((await anon.rpc("take_image_file", args)).error?.code).toBe("42501");
    expect((await admin.rpc("take_image_file", args)).error?.code).toBe("42501");
    const [grants] = await sql`select
      has_function_privilege('anon', 'public.take_image_file(uuid, text, integer, integer)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.take_image_file(uuid, text, integer, integer)', 'execute') as authenticated,
      has_function_privilege('service_role', 'public.take_image_file(uuid, text, integer, integer)', 'execute') as service_role`;
    expect(grants).toEqual({ anon: false, authenticated: true, service_role: false });

    const signedOut = await sql
      .begin(async (tx) => {
        await tx`set local role authenticated`;
        await tx`select outcome from public.take_image_file(${itemId}::uuid, null, ${NO_LIMIT}, ${NO_LIMIT})`;
      })
      .catch((error: { code?: string }) => error.code);
    expect(signedOut).toBe("42501");
    expect(await counts(a)).toBeNull();
  });

  it.each([
    [0, 1],
    [1, 0],
    [-1, 1],
    [10_000_000, 1],
    [1, 10_000_000],
  ])("refuses the limits %i a minute and %i a day, counting nothing", async (perMinute, perDay) => {
    const { itemId } = await picture(a, { size: 1_048_576, eTag: TAG });
    expect((await take(a, itemId, null, perMinute, perDay)).error?.code).toBe("22023");
    expect(await counts(a)).toBeNull();
  });
});

describe("two counts at once (decision 171)", () => {
  /** Wait until a session waits on a lock in take_image_file, for at most 5 seconds. */
  async function waitingOnLock() {
    for (let tries = 0; tries < 100; tries++) {
      const [{ n }] = await sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%take_image_file%' and pid <> pg_backend_pid()`;
      if (n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("no count waited on a lock");
  }

  it("counts two of A's files sent at once one after the other: one unit under the allowance, one is let in and the other refused", async () => {
    const one = await picture(a, { size: 1000, eTag: TAG });
    const two = await picture(a, { size: 1000, eTag: TAG });
    await firstCount(a);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${(await allowance()) - UNIT} where user_id = ${a.id} and kind = 'image'`;

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let counted!: (outcome: string) => void;
    const firstCounted = new Promise<string>((resolve) => (counted = resolve));
    const first = sql.begin(async (tx) => {
      await asAccount(tx, a);
      const [row] = await tx`select outcome from public.take_image_file(${one.itemId}::uuid, null, ${NO_LIMIT}, ${NO_LIMIT})`;
      counted(row.outcome);
      // Held open, its count not yet committed.
      await gate;
      return row.outcome as string;
    });
    let second: Promise<string> | undefined;
    try {
      expect(await firstCounted).toBe("allowed");
      second = sql.begin(async (tx) => {
        await asAccount(tx, a);
        const [row] = await tx`select outcome from public.take_image_file(${two.itemId}::uuid, null, ${NO_LIMIT}, ${NO_LIMIT})`;
        return row.outcome as string;
      });
      await waitingOnLock();
    } finally {
      release();
    }
    expect(await first).toBe("allowed");
    expect(await second).toBe("data_budget");
    expect(await counts(a)).toMatchObject({ month_units: "1" });
  });
});
