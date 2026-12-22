import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";

// take_small_image_file (USE-115 on USE-183, decisions 166 and 173, threats
// 250, 258 and 259): the image route's count of one of the caller's own
// small copies, from storage's own record of it, before storage is asked
// for it. What it answers, what it counts and on whose row, and that it
// answers nothing about another account's copy, whatever the caller names.
// The share of the allowance and the day's ceiling are in
// tests/db/data-budget.test.ts; the route's use of it in
// tests/db/small-images.test.ts and tests/built/small-image.test.ts.
//
// The items and storage's records are planted as the owner: an image item
// that records its small copy, which no API role may write, and the copy's
// record with the size and ETag storage writes. The function reads the
// record and never a file, so no file is behind it. Every case runs as two
// accounts, A and B, and every refusal has a case let in beside it.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

const NO_LIMIT = 9_999_999;
const TAG = '"5d41402abc4b2a76b9719d911017c592"';
const NOTHING = { retry_after_seconds: null, budget_resets_at: null, file_bytes: null, etag: null };
/** An account's ceiling for a UTC day: 400 units of 256 KiB (decision 166's addendum). */
const CEILING = 400 * 262_144;

let a: TestUser;
let b: TestUser;
/** Items and records a test planted, removed after it. */
const planted: { itemId: string; names: string[] }[] = [];

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("small-count-a"), createUserWithData("small-count-b")]);
  await parkQueuedJobs(a, b);
}, 60_000);

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterEach(async () => {
  const done = planted.splice(0);
  if (done.length === 0) return;
  await sql.begin(async (tx) => {
    await tx`select set_config('storage.allow_delete_query', 'true', true)`;
    await tx`delete from storage.objects where bucket_id = 'items' and name = any(${done.flatMap((item) => item.names)})`;
  });
  await sql`delete from public.items where id = any(${done.map((item) => item.itemId)})`;
});

afterAll(async () => {
  try {
    await Promise.all([deleteUser(a), deleteUser(b)]);
  } finally {
    await sql.end();
  }
});

type Plant = {
  /** storage's record of the small copy, as storage writes it; null for no record at all. */
  metadata?: Record<string, unknown> | null;
  extension?: "webp" | "jpg";
  /** Whether the item records its small copy. */
  attached?: boolean;
  /** storage's record of the original too, which the function must never read for a small copy. */
  original?: Record<string, unknown>;
};

/** An image item of `user`'s with a small copy, as the endpoint leaves one, but planted as the owner. */
async function copy(user: TestUser, { metadata = { size: 1000, eTag: TAG }, extension = "webp", attached = true, original }: Plant = {}) {
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.png`;
  const name = `${user.id}/${itemId}.small.${extension}`;
  await sql`insert into public.items (id, user_id, kind, status, file_path, small_file_path, skip_ai) values (${itemId}, ${user.id}, 'image', 'ready', ${path}, ${attached ? name : null}, true)`;
  planted.push({ itemId, names: [name, path] });
  if (metadata) await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${name}, ${sql.json({ mimetype: "application/octet-stream", ...metadata })})`;
  if (original) await sql`insert into storage.objects (bucket_id, name, metadata) values ('items', ${path}, ${sql.json({ mimetype: "application/octet-stream", ...original })})`;
  return { itemId, name };
}

type Answer = { outcome: string; retry_after_seconds: number | null; budget_resets_at: string | null; file_bytes: number | null; etag: string | null };

/** take_small_image_file as `user`, through the Data API with the user's own session, as the route calls it. */
async function take(user: TestUser, itemId: string, ifNoneMatch: string | null = null) {
  const { data, error } = await user.client.rpc("take_small_image_file", { p_item_id: itemId, p_if_none_match: ifNoneMatch });
  return { answer: (Array.isArray(data) ? data[0] : data) as Answer | null, error };
}

type Counts = { minute_count: number; day_count: number; sent_day_units: number | null; sent_day_small_bytes: number | null; month_units: string; month_sent_bytes: string | null };
async function counts(user: { id: string }): Promise<Counts | null> {
  const [found] = await sql<Counts[]>`
    select minute_count, day_count, sent_day_units, sent_day_small_bytes, month_units::text, month_sent_bytes::text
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

describe("one account and another (CLAUDE.md rule 1, threat 250)", () => {
  it("answers A for B's small copy as for no copy at all, even with B's own ETag, and counts nothing on either row", async () => {
    const theirs = await copy(b, { metadata: { size: 40_000, eTag: TAG } });
    expect((await take(b, theirs.itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: 40_000 });
    const before = await counts(b);
    expect(before).toMatchObject({ month_sent_bytes: "40000" });
    for (const tag of [null, TAG, `W/${TAG}`]) {
      const { answer, error } = await take(a, theirs.itemId, tag);
      expect(error, String(tag)).toBeNull();
      expect(answer, String(tag)).toEqual({ outcome: "missing", ...NOTHING });
    }
    expect(await counts(b)).toEqual(before);
    expect(await counts(a)).toBeNull();

    // A's own copy is counted, on A's row alone.
    const mine = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    expect((await take(a, mine.itemId)).answer).toEqual({ outcome: "allowed", retry_after_seconds: 0, budget_resets_at: null, file_bytes: 1000, etag: TAG });
    expect(await counts(a)).toMatchObject({ sent_day_small_bytes: 1000, month_sent_bytes: "1000", month_units: "0" });
    expect(await counts(b)).toEqual(before);
  });

  it("counts A's own copy by its stored length, on A's row only, never the shared row, and takes no rate unit or 256 KiB unit", async () => {
    const { itemId } = await copy(a, { metadata: { size: 61_469, eTag: TAG }, extension: "jpg" });
    await firstCount(a);
    const shared = await capacityRow();
    const { answer, error } = await take(a, itemId);
    expect(error).toBeNull();
    expect(answer).toEqual({ outcome: "allowed", retry_after_seconds: 0, budget_resets_at: null, file_bytes: 61_469, etag: TAG });
    // The route's first count took the copy's one rate unit; this takes none.
    expect(await counts(a)).toMatchObject({ minute_count: 1, day_count: 1, sent_day_units: 0, sent_day_small_bytes: 61_469, month_units: "0", month_sent_bytes: "61469" });
    expect(await counts(b)).toBeNull();
    expect(await capacityRow()).toEqual(shared);
  });
});

describe("only the one name the item records (threat 250)", () => {
  it("answers missing, counting nothing, for an item that records no copy, a copy storage holds nothing of, a note, and an id that names nothing", async () => {
    // A copy stored at the item's own small name, which the item does not record.
    const unattached = await copy(a, { attached: false, original: { size: 1000, eTag: TAG } });
    const unstored = await copy(a, { metadata: null });
    for (const itemId of [unattached.itemId, unstored.itemId, a.itemId, randomUUID()]) {
      const { answer, error } = await take(a, itemId);
      expect(error, itemId).toBeNull();
      expect(answer, itemId).toEqual({ outcome: "missing", ...NOTHING });
    }
    expect(await counts(a)).toBeNull();
    // The positive case: the same item, once it records its copy.
    await sql`update public.items set small_file_path = ${unattached.name} where id = ${unattached.itemId}`;
    expect((await take(a, unattached.itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: 1000 });
  });

  it("never counts the original for a small copy: an item with an original and no copy answers missing", async () => {
    const { itemId } = await copy(a, { metadata: null, attached: false, original: { size: 2000, eTag: TAG } });
    expect((await take(a, itemId, TAG)).answer).toEqual({ outcome: "missing", ...NOTHING });
    expect(await counts(a)).toBeNull();
  });
});

describe("a revalidation (decision 173)", () => {
  it("answers the stored copy's own ETag not_modified, strong or weak, quoted or not, counting nothing", async () => {
    const { itemId } = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    for (const tag of [TAG, `W/${TAG}`, TAG.slice(1, -1)]) {
      const { answer, error } = await take(a, itemId, tag);
      expect(error, tag).toBeNull();
      expect(answer, tag).toEqual({ outcome: "not_modified", ...NOTHING, etag: TAG });
    }
    expect(await counts(a)).toBeNull();
  });

  it("counts the stored length, and only that, for any other tag, one too long to compare, or a record with no tag", async () => {
    const long = `"${"5".repeat(255)}"`;
    expect(long).toHaveLength(257);
    const { itemId } = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    const longTagged = await copy(a, { metadata: { size: 2000, eTag: long } });
    const untagged = await copy(a, { metadata: { size: 3000 } });
    let sent = 0;
    for (const [id, tag, size] of [
      [itemId, '"0000"', 1000],
      [itemId, "", 1000],
      [itemId, '""', 1000],
      // 257 characters: never compared, even when it is the stored tag.
      [longTagged.itemId, long, 2000],
      [untagged.itemId, TAG, 3000],
    ] as const) {
      const { answer } = await take(a, id, tag);
      expect(answer, `${tag} ${size}`).toMatchObject({ outcome: "allowed", file_bytes: size });
      sent += size;
      expect(await counts(a), `${tag} ${size}`).toMatchObject({ sent_day_small_bytes: sent, month_sent_bytes: String(sent), month_units: "0" });
    }
    // The long tag's inside, short enough to compare, is the same copy.
    expect((await take(a, longTagged.itemId, long.slice(1, -1))).answer).toMatchObject({ outcome: "not_modified", etag: long });
    expect(await counts(a)).toMatchObject({ month_sent_bytes: String(sent) });
  });
});

describe("a copy storage records outside 30 to 61,469 bytes", () => {
  it.each([
    ["29 bytes", { size: 29, eTag: TAG }],
    ["61,470 bytes", { size: 61_470, eTag: TAG }],
    ["no bytes", { size: 0, eTag: TAG }],
    ["no size at all", { eTag: TAG }],
  ])("answers unusable for a record of %s, counting nothing, before any tag is compared", async (_what, metadata) => {
    const { itemId } = await copy(a, { metadata });
    expect((await take(a, itemId)).answer).toEqual({ outcome: "unusable", ...NOTHING });
    expect((await take(a, itemId, TAG)).answer?.outcome).toBe("unusable");
    expect(await counts(a)).toBeNull();
  });

  it.each([30, 61_469])("counts a record of %i bytes", async (size) => {
    const { itemId } = await copy(a, { metadata: { size, eTag: TAG } });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: size });
    expect(await counts(a)).toMatchObject({ month_sent_bytes: String(size) });
  });
});

describe("the allowance and the day's ceiling (decision 166)", () => {
  it("refuses at A's allowance with the turnover, counting nothing, while B is counted", async () => {
    const { itemId } = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    await firstCount(a);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${await allowance()} where user_id = ${a.id} and kind = 'image'`;
    const before = await counts(a);
    const { answer } = await take(a, itemId);
    expect(answer).toMatchObject({ outcome: "data_budget", file_bytes: null, etag: null });
    expect(new Date(answer!.budget_resets_at!).toISOString()).toBe(await turnover());
    expect(Math.abs(answer!.retry_after_seconds! - (Date.parse(answer!.budget_resets_at!) - Date.now()) / 1000)).toBeLessThan(5);
    expect(await counts(a)).toEqual(before);
    // A revalidation is still answered: it sends nothing.
    expect((await take(a, itemId, TAG)).answer?.outcome).toBe("not_modified");

    const theirs = await copy(b, { metadata: { size: 1000, eTag: TAG } });
    expect((await take(b, theirs.itemId)).answer).toMatchObject({ outcome: "allowed" });
    expect(await counts(b)).toMatchObject({ month_sent_bytes: "1000" });
  });

  it("counts only what fits under the day's ceiling, and answers allowed all the same", async () => {
    const { itemId } = await copy(a, { metadata: { size: 61_469, eTag: TAG } });
    await firstCount(a);
    await sql`update private.request_counts set sent_day = (now() at time zone 'utc')::date, sent_day_units = 0, sent_day_small_bytes = ${CEILING - 500} where user_id = ${a.id} and kind = 'image'`;
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: 61_469 });
    expect(await counts(a)).toMatchObject({ sent_day_small_bytes: CEILING, month_sent_bytes: "500" });
    expect((await take(a, itemId)).answer).toMatchObject({ outcome: "allowed", file_bytes: 61_469 });
    expect(await counts(a)).toMatchObject({ sent_day_small_bytes: CEILING, month_sent_bytes: "500" });
  });
});

describe("who may call it", () => {
  it("is for signed-in accounts only: no grant to anon or the service role, and a role with no account is refused", async () => {
    const { itemId } = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    const args = { p_item_id: itemId, p_if_none_match: null };
    expect((await anon.rpc("take_small_image_file", args)).error?.code).toBe("42501");
    expect((await admin.rpc("take_small_image_file", args)).error?.code).toBe("42501");
    const [grants] = await sql`select
      has_function_privilege('anon', 'public.take_small_image_file(uuid, text)', 'execute') as anon,
      has_function_privilege('authenticated', 'public.take_small_image_file(uuid, text)', 'execute') as authenticated,
      has_function_privilege('service_role', 'public.take_small_image_file(uuid, text)', 'execute') as service_role,
      (select prosecdef from pg_proc where oid = 'public.take_small_image_file(uuid, text)'::regprocedure) as definer,
      (select proconfig::text[] from pg_proc where oid = 'public.take_small_image_file(uuid, text)'::regprocedure) as config`;
    expect({ ...grants }).toEqual({ anon: false, authenticated: true, service_role: false, definer: true, config: ['search_path=""'] });

    const signedOut = await sql
      .begin(async (tx) => {
        await tx`set local role authenticated`;
        await tx`select outcome from public.take_small_image_file(${itemId}::uuid, null)`;
      })
      .catch((error: { code?: string }) => error.code);
    expect(signedOut).toBe("42501");
    expect(await counts(a)).toBeNull();
    // The positive case: A's own session.
    expect((await take(a, itemId)).answer?.outcome).toBe("allowed");
  });

  it("replaces count_small_image_sent, which no longer exists, so no caller can name the bytes counted", async () => {
    const [{ n }] = await sql`select count(*)::int as n from pg_proc where proname = 'count_small_image_sent'`;
    expect(n).toBe(0);
    const [{ found }] = await sql`select count(*)::int as found from pg_proc where oid = 'public.take_small_image_file(uuid, text)'::regprocedure`;
    expect(found).toBe(1);
  });
});

describe("locks (decision 171)", () => {
  it("answers, and counts, while another transaction holds the shared capacity row", async () => {
    const { itemId } = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const holder = sql.begin(async (tx) => {
      await tx`select 1 from private.capacity c where c.id for update`;
      locked();
      await gate;
    });
    try {
      await holding;
      const answer = await sql.begin(async (tx) => {
        await tx`set local lock_timeout = '3s'`;
        await asAccount(tx, a);
        const [row] = await tx`select outcome, file_bytes from public.take_small_image_file(${itemId}::uuid, null)`;
        return { ...row };
      });
      expect(answer).toEqual({ outcome: "allowed", file_bytes: 1000 });
    } finally {
      release();
      await holder;
    }
    expect(await counts(a)).toMatchObject({ month_sent_bytes: "1000" });
  });

  it("counts two of A's copies sent at once one after the other: one byte under the allowance, one is let in and the other refused", async () => {
    const one = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    const two = await copy(a, { metadata: { size: 1000, eTag: TAG } });
    await firstCount(a);
    await sql`update private.request_counts set month_units = 0, month_read_bytes = ${(await allowance()) - 1} where user_id = ${a.id} and kind = 'image'`;

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let counted!: (outcome: string) => void;
    const firstCounted = new Promise<string>((resolve) => (counted = resolve));
    const first = sql.begin(async (tx) => {
      await asAccount(tx, a);
      const [row] = await tx`select outcome from public.take_small_image_file(${one.itemId}::uuid, null)`;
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
        const [row] = await tx`select outcome from public.take_small_image_file(${two.itemId}::uuid, null)`;
        return row.outcome as string;
      });
      for (let tries = 0; ; tries++) {
        const [{ n }] = await sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like '%take_small_image_file%' and pid <> pg_backend_pid()`;
        if (n > 0) break;
        if (tries > 100) throw new Error("no count waited on a lock");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      release();
    }
    expect(await first).toBe("allowed");
    expect(await second).toBe("data_budget");
    expect(await counts(a)).toMatchObject({ month_sent_bytes: "1000" });
  });
});
