import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import type { FetchFailureReason } from "@/lib/fetcher/types";
import { offersTryAgain, READ_FAILURES, type ReadFailure } from "@/lib/items/read-failure";
import type { WorkerErrorCode } from "@/lib/worker/errors";

import { admin, anon, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { ageLock, failArgs } from "./queue-helpers";

// Why an item couldn't be read (USE-207, decisions 184 to 186, threats 267 to
// 269): the one sorting of a stored code, fail_job keeping the value,
// retry_item deciding by it, the checks that hold it, the migration's
// backfill, a race, and every way another account could reach it.
//
// The local stack may be shared with other test runs, whose workers claim any
// due job. So jobs here are written already running under a lock token of
// their own, or failed, and the jobs retry_item queues are queued only while
// the claim lock is held, and parked before it is let go, as in
// tests/db/retry.test.ts.

const local = inject("supabase");
// The claim lock is held on this one connection, so it is always let go by the session that took it.
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
// For watching other sessions while `sql` is inside a transaction.
const watch = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const MIGRATION = readFileSync(fileURLToPath(new URL("../../supabase/migrations/20261220130000_read_failure.sql", import.meta.url)), "utf8");
const RACES = 20;

const FINAL = ["refused", "gone", "unsupported", "not_allowed", "missing"] as const satisfies readonly ReadFailure[];

// Every code the fetcher and the worker can store, and the value it sorts to.
// A code added to either type without a line here fails the type check, so
// nobody adds one without deciding whether Try again can help it.
const SORTED: Record<FetchFailureReason | WorkerErrorCode, ReadFailure | null> = {
  // The site said no, answered with a status the fetcher neither reads nor
  // follows, sent it round in redirects, or has a broken secure connection.
  http_refused: "refused",
  http_other: "refused",
  too_many_redirects: "refused",
  bad_redirect: "refused",
  tls_failed: "refused",
  // The site said nothing is there.
  http_not_found: "gone",
  // Something Tuckaway doesn't read.
  unsupported_content_type: "unsupported",
  unsupported_encoding: "unsupported",
  not_an_image: "unsupported",
  too_many_pixels: "unsupported",
  file_too_large: "unsupported",
  // An address Tuckaway never opens.
  invalid_url: "not_allowed",
  scheme_not_allowed: "not_allowed",
  credentials_not_allowed: "not_allowed",
  port_not_allowed: "not_allowed",
  blocked_address: "not_allowed",
  // Nothing to read: a link with no address, an empty note, an image whose file is gone or won't open.
  missing_url: "missing",
  empty_note: "missing",
  missing_file: "missing",
  file_outside_folder: "missing",
  file_missing: "missing",
  unreadable: "missing",
  // Another try could work.
  http_unavailable: "unreachable",
  page_timeout: "unreachable",
  dns_failed: "unreachable",
  connection_failed: "unreachable",
  // Tuckaway's own side: none, so the item keeps Try again.
  aborted: null,
  timeout: null,
  ai_error: null,
  ai_config: null,
  ai_busy: null,
  ai_refused: null,
  ai_ceiling_user: null,
  ai_ceiling_import: null,
  ai_ceiling_unknown: null,
  account_key: null,
  internal: null,
  item_missing: null,
  file_unreadable: null,
  unsupported_kind: null,
  database_error: null,
  data_budget: null,
};

// Codes the queue itself stores and codes nobody stores: all none, whatever
// the attempt. The older `http_status` is sorted by attempt, below.
const OTHER_CODES: Record<string, null> = {
  timed_out: null,
  ai_config_repeated: null,
  not_analyzed: null,
  lock_lost: null,
  made_up_code: null,
  HTTP_REFUSED: null,
  "": null,
};

type Kind = "note" | "link" | "image";
type Running = { itemId: string; jobId: string; userId: string; lockToken: string };

// A and B are two accounts; in the cross-account tests A is the attacker and B the victim.
let a: TestUser;
let b: TestUser;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Run with `claim_jobs` held off for every other session, then park whatever
 * the run left queued for these tests' users.
 */
async function heldQueue<T>(run: () => Promise<T>): Promise<T> {
  await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
  try {
    return await run();
  } finally {
    const users = [a, b].filter((user): user is TestUser => user !== undefined).map((user) => user.id);
    if (users.length > 0) await sql`update public.jobs set run_after = now() + interval '1 year' where user_id in ${sql(users)} and status = 'queued'`;
    await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
  }
}

/** A user whose seeded items are ready and who has no job at all. */
async function seed(name: string): Promise<TestUser> {
  const user = await heldQueue(async () => {
    const created = await createUserWithData(name);
    const jobs = await admin.from("jobs").delete().eq("user_id", created.id);
    if (jobs.error) throw new Error(`seed: ${jobs.error.message}`);
    return created;
  });
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (ready.error) throw new Error(`seed: ${ready.error.message}`);
  return user;
}

/** An item saved with "don't analyze", which queues nothing. */
async function savedItem(user: TestUser, kind: Kind): Promise<string> {
  const id = randomUUID();
  const payload = kind === "note" ? { user_note: "a note to read" } : kind === "link" ? { source_url: "https://example.com/read-failure" } : { file_path: `${user.id}/${id}.png` };
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind, skip_ai: true, ...payload }));
  if (inserted.error) throw new Error(`saved item: ${inserted.error.message}`);
  return id;
}

type FailedOptions = { kind?: Kind; value?: ReadFailure | null; skipAi?: boolean; codes?: string[]; attempts?: number; maxAttempts?: number };

/**
 * A failed item as fail_job leaves one, written directly: its value (none
 * unless given) and its failed jobs, oldest first and a second apart, none of
 * them ever due. Each job failed on its last attempt unless told otherwise.
 */
async function failedItem(user: TestUser, options: FailedOptions = {}): Promise<string> {
  const id = await savedItem(user, options.kind ?? "link");
  const failed = await admin.from("items").update({ status: "failed", skip_ai: options.skipAi ?? false, read_failure: options.value ?? null }).eq("id", id).eq("user_id", user.id);
  if (failed.error) throw new Error(`failed item: ${failed.error.message}`);
  const codes = options.codes ?? ["ai_error"];
  const maxAttempts = options.maxAttempts ?? 5;
  const attempts = options.attempts ?? maxAttempts;
  for (const [index, code] of codes.entries()) {
    const created = new Date(Date.now() - (codes.length - index) * 1000).toISOString();
    const job = await admin
      .from("jobs")
      .insert({ user_id: user.id, item_id: id, kind: "enrich", status: "failed", attempts, max_attempts: maxAttempts, last_error: code, created_at: created, claimed_at: created });
    if (job.error) throw new Error(`failed item: ${job.error.message}`);
  }
  return id;
}

/** An item being read: pending, with a running job that holds a lock token of its own. Nothing else claims it. */
async function runningItem(user: TestUser, options: { kind?: Kind; attempts?: number; maxAttempts?: number; configAnswers?: number } = {}): Promise<Running> {
  const itemId = await savedItem(user, options.kind ?? "link");
  const pending = await admin.from("items").update({ status: "pending", skip_ai: false }).eq("id", itemId).eq("user_id", user.id);
  if (pending.error) throw new Error(`running item: ${pending.error.message}`);
  const lockToken = randomUUID();
  const now = new Date().toISOString();
  const job = await admin
    .from("jobs")
    .insert({
      user_id: user.id,
      item_id: itemId,
      kind: "enrich",
      status: "running",
      attempts: options.attempts ?? 1,
      max_attempts: options.maxAttempts ?? 5,
      config_answers: options.configAnswers ?? 0,
      locked_at: now,
      claimed_at: now,
      lock_token: lockToken,
    })
    .select("id")
    .single();
  if (job.error) throw new Error(`running item: ${job.error.message}`);
  return { itemId, jobId: job.data.id, userId: user.id, lockToken };
}

/** fail_job as the worker calls it, with the service role and the job's lock token. */
async function fail(job: Running, code: string, retryable: boolean, lockToken = job.lockToken): Promise<string> {
  const { data, error } = await admin.rpc("fail_job", failArgs({ job_id: job.jobId, user_id: job.userId, lock_token: lockToken }, { p_error_code: code, p_retryable: retryable }));
  if (error) throw new Error(`fail_job: ${error.code} ${error.message}`);
  return data as string;
}

async function itemRow(itemId: string): Promise<{ status: string; read_failure: string | null; skip_ai: boolean }> {
  const { data, error } = await admin.from("items").select("status, read_failure, skip_ai").eq("id", itemId).single();
  if (error) throw new Error(`item: ${error.message}`);
  return data;
}

async function jobRows(itemId: string): Promise<{ status: string; last_error: string | null; max_attempts: number }[]> {
  const { data, error } = await admin.from("jobs").select("status, last_error, max_attempts").eq("item_id", itemId).order("created_at").order("id");
  if (error) throw new Error(`jobs: ${error.message}`);
  return data;
}

async function removeItem(user: TestUser, itemId: string) {
  const { error } = await admin.from("items").delete().eq("id", itemId).eq("user_id", user.id);
  if (error) throw new Error(`remove item: ${error.message}`);
}

/** Today's retry count, for the UTC day retry_item counts in. */
async function retriesToday(user: TestUser): Promise<number> {
  const [row] = await sql`select retries from public.usage where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
  return row ? Number(row.retries) : 0;
}

/** The owner's call through the database API, as the app makes it. */
async function retry(user: TestUser, itemId: string): Promise<string> {
  const { data, error } = await user.client.rpc("retry_item", { p_item_id: itemId });
  if (error) throw new Error(`retry_item: ${error.code} ${error.message}`);
  return data as string;
}

/** "Don't analyze new items", set by the owner's own session. */
async function setSetting(user: TestUser, value: boolean) {
  const { error } = await user.client.from("user_settings").upsert({ skip_ai_by_default: value }, { onConflict: "user_id" });
  if (error) throw new Error(`setting: ${error.code} ${error.message}`);
}

/** Wait until another session is blocked by the transaction of backend `pid`. */
async function blockedBy(pid: number) {
  for (let tries = 0; tries < 200; tries++) {
    const [row] = await watch`select count(*)::int as blocked from pg_stat_activity where ${pid}::int = any (pg_catalog.pg_blocking_pids(pid))`;
    if (row.blocked > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("no session waited on the transaction");
}

/** The migration's own backfill statement, from between its markers. */
function backfillStatement(): string {
  const begin = "-- read_failure backfill: begin\n";
  const end = "-- read_failure backfill: end";
  const from = MIGRATION.indexOf(begin);
  const to = MIGRATION.indexOf(end);
  if (from < 0 || to < from || MIGRATION.indexOf(begin, from + 1) >= 0) throw new Error("the migration's backfill markers are not there exactly once");
  return MIGRATION.slice(from + begin.length, to).trim();
}

class RolledBack extends Error {}

// ---------------------------------------------------------------------------

beforeAll(async () => {
  a = await seed("read-failure-alice");
  b = await seed("read-failure-bob");
}, 120_000);

afterAll(async () => {
  await setSetting(a, false).catch(() => {});
  // Deleting a user takes their items, jobs and usage with it.
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await Promise.all([sql.end(), watch.end()]);
});

describe("private.read_failure: the one sorting", () => {
  it("sorts every code the fetcher and the worker can store into its value, and any other code into none, at any attempt", async () => {
    const wanted: Record<string, ReadFailure | null> = { ...SORTED, ...OTHER_CODES };
    for (const [attempts, maxAttempts] of [[1, 5], [4, 5], [5, 5], [1, 3], [3, 3]]) {
      const rows = await sql`select c as code, private.read_failure(c, ${attempts}::int, ${maxAttempts}::int) as value from unnest(${Object.keys(wanted)}::text[]) as c`;
      expect(Object.fromEntries(rows.map((row) => [row.code, row.value])), `attempt ${attempts} of ${maxAttempts}`).toEqual(wanted);
    }
    const [none] = await sql`select private.read_failure(null, 1, 5) as value`;
    expect(none.value).toBeNull();
  });

  // Decision 186: one that failed before its job's last attempt wasn't put
  // back in the queue, so it wasn't busy; one that failed on the last can't be told.
  it.each([
    [1, 5, "refused"],
    [4, 5, "refused"],
    [1, 3, "refused"],
    [2, 3, "refused"],
    [5, 5, "unreachable"],
    [3, 3, "unreachable"],
  ] as const)("sorts an older http_status that failed at attempt %i of %i as %s", async (attempts, maxAttempts, value) => {
    const [row] = await sql`select private.read_failure('http_status', ${attempts}::int, ${maxAttempts}::int) as value`;
    expect(row.value).toBe(value);
  });

  it("gives each value the page knows, and no other", () => {
    const given = new Set(Object.values(SORTED).filter((value) => value !== null));
    expect([...given].sort()).toEqual([...READ_FAILURES].sort());
    // The five retry_item refuses are the five the page offers no Try again for.
    expect(READ_FAILURES.filter((value) => !offersTryAgain(value))).toEqual(FINAL);
  });

  it("runs for the service role, which fail_job runs as, and for no signed-in or signed-out caller", async () => {
    // Unprepared, and different text for each role: a prepared statement's
    // plan keeps the answer folded for the role it was first planned for, and
    // would never ask again whether this role may run it.
    const as = (role: string) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`set local role ${role}`);
        const [row] = await tx.unsafe(`select private.read_failure('http_refused', 1, 5) as value -- as ${role}`);
        return row.value as string;
      });
    expect(await as("service_role")).toBe("refused");
    await expect(as("authenticated")).rejects.toMatchObject({ code: "42501" });
    await expect(as("anon")).rejects.toMatchObject({ code: "42501" });
  });
});

describe("fail_job keeps why the item couldn't be read", () => {
  it.each([
    ["http_refused", "refused"],
    ["http_other", "refused"],
    ["tls_failed", "refused"],
    ["http_not_found", "gone"],
    ["unsupported_content_type", "unsupported"],
    ["blocked_address", "not_allowed"],
    ["port_not_allowed", "not_allowed"],
    ["missing_url", "missing"],
    ["page_timeout", "unreachable"],
    ["ai_error", null],
    ["timeout", null],
  ] as const)("a final %s: the item fails with %s, and the job keeps the code", async (code, value) => {
    const running = await runningItem(a);
    expect(await fail(running, code, false)).toBe("failed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: value });
    expect(await jobRows(running.itemId)).toEqual([{ status: "failed", last_error: code, max_attempts: 5 }]);
    await removeItem(a, running.itemId);
  });

  it.each([
    ["an image Tuckaway doesn't read", "image", "not_an_image", "unsupported"],
    ["an image too large", "image", "file_too_large", "unsupported"],
    ["an image whose file is gone", "image", "file_missing", "missing"],
    ["an image whose file won't open", "image", "unreadable", "missing"],
    ["an empty note", "note", "empty_note", "missing"],
  ] as const)("a final failure of %s: %s", async (_what, kind, code, value) => {
    const running = await runningItem(a, { kind });
    expect(await fail(running, code, false)).toBe("failed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: value });
    await removeItem(a, running.itemId);
  });

  // The app before USE-207 still stores the older code, which fail_job sorts by the attempt it failed on.
  it.each([
    [1, 5, "refused"],
    [5, 5, "unreachable"],
    [1, 3, "refused"],
    [3, 3, "unreachable"],
  ] as const)("an http_status from the app before USE-207, at attempt %i of %i: %s", async (attempts, maxAttempts, value) => {
    const running = await runningItem(a, { attempts, maxAttempts });
    expect(await fail(running, "http_status", false)).toBe("failed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: value });
    expect(await jobRows(running.itemId)).toEqual([{ status: "failed", last_error: "http_status", max_attempts: maxAttempts }]);
    await removeItem(a, running.itemId);
  });

  it("a busy site before the last attempt: the item waits, with none", async () => {
    const running = await runningItem(a, { attempts: 1, maxAttempts: 5 });
    await heldQueue(async () => {
      expect(await fail(running, "http_unavailable", true)).toBe("retry");
      expect(await itemRow(running.itemId)).toMatchObject({ status: "pending", read_failure: null });
      expect(await jobRows(running.itemId)).toEqual([{ status: "queued", last_error: "http_unavailable", max_attempts: 5 }]);
    });
    await removeItem(a, running.itemId);
  });

  it("a busy site at the last attempt: unreachable, so Try again is offered", async () => {
    const running = await runningItem(a, { attempts: 5, maxAttempts: 5 });
    expect(await fail(running, "http_unavailable", true)).toBe("failed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: "unreachable" });
    await removeItem(a, running.itemId);
  });

  it("an item marked don't analyze meanwhile ends ready, with none", async () => {
    const running = await runningItem(a);
    const marked = await admin.from("items").update({ skip_ai: true }).eq("id", running.itemId).eq("user_id", a.id);
    expect(marked.error).toBeNull();
    expect(await fail(running, "http_refused", false)).toBe("not_analyzed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "ready", read_failure: null });
    await removeItem(a, running.itemId);
  });

  it("a wrong lock token, or the job named with another account, writes nothing", async () => {
    const running = await runningItem(b);
    expect(await fail(running, "http_refused", false, randomUUID())).toBe("stale");
    // B's job, named with A's account.
    const { data, error } = await admin.rpc("fail_job", failArgs({ job_id: running.jobId, user_id: a.id, lock_token: running.lockToken }, { p_error_code: "http_refused", p_retryable: false }));
    expect(error).toBeNull();
    expect(data).toBe("stale");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "pending", read_failure: null });
    expect(await jobRows(running.itemId)).toEqual([{ status: "running", last_error: null, max_attempts: 5 }]);
    // The positive case: the right token and account write it.
    expect(await fail(running, "http_refused", false)).toBe("failed");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: "refused" });
    await removeItem(b, running.itemId);
  });
});

describe("the queue's own failures leave none", () => {
  it("claim_jobs failing a job whose lock expired with no attempts left", async () => {
    const running = await runningItem(a, { kind: "note", attempts: 5, maxAttempts: 5 });
    await ageLock(running.jobId, 3600);
    // Claims nothing, and closes locks that expired.
    const { error } = await admin.rpc("claim_jobs", { p_limit: 0, p_global_max: 0, p_per_user_max: 0, p_visibility_seconds: 300, p_item_kinds: ["note"] });
    expect(error).toBeNull();
    expect(await jobRows(running.itemId)).toEqual([{ status: "failed", last_error: "timed_out", max_attempts: 5 }]);
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: null });
    await removeItem(a, running.itemId);
  });

  it.each([
    ["out of attempts, keeping the attempt", { attempts: 5 }, { p_error_code: "ai_busy", p_give_back_attempt: false }, "ai_busy"],
    ["at the fifth wrong-setting answer", { configAnswers: 4 }, { p_error_code: "ai_config", p_count_config_answer: true }, "ai_config_repeated"],
  ] as const)("release_job failing a job %s", async (_name, job, args, code) => {
    const running = await runningItem(a, { maxAttempts: 5, ...job });
    const { data, error } = await admin.rpc("release_job", {
      p_job_id: running.jobId,
      p_user_id: running.userId,
      p_lock_token: running.lockToken,
      p_give_back_attempt: true,
      p_not_before_seconds: 0,
      p_ai_input_tokens: 0,
      p_ai_output_tokens: 0,
      p_embedding_tokens: 0,
      p_next_utc_day: false,
      p_count_config_answer: false,
      ...args,
    });
    expect(error).toBeNull();
    expect(data).toBe("failed");
    expect(await jobRows(running.itemId)).toEqual([{ status: "failed", last_error: code, max_attempts: 5 }]);
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: null });
    await removeItem(a, running.itemId);
  });
});

describe("retry_item decides by the item's value", () => {
  it.each([...READ_FAILURES, null])("%s: answers as the page's offersTryAgain says", async (value) => {
    const itemId = await failedItem(a, { value });
    const counted = await retriesToday(a);
    const before = await itemRow(itemId);
    await heldQueue(async () => {
      const answer = await retry(a, itemId);
      expect(answer).toBe(offersTryAgain(value) ? "queued" : "not_retryable");
      if (answer === "queued") {
        // Waiting again, so no longer failed for any reason.
        expect(await itemRow(itemId)).toMatchObject({ status: "pending", read_failure: null });
        expect((await jobRows(itemId)).map((job) => [job.status, job.max_attempts])).toEqual([["failed", 5], ["queued", 3]]);
      } else {
        expect(await itemRow(itemId)).toEqual(before);
        expect(await jobRows(itemId)).toHaveLength(1);
      }
    });
    expect(await retriesToday(a)).toBe(counted + (offersTryAgain(value) ? 1 : 0));
    await removeItem(a, itemId);
  });

  it("decides by the value, not by the newest job's code", async () => {
    // Before USE-207 the code decided: invalid_url was refused, and dns_failed queued.
    const noValue = await failedItem(a, { codes: ["invalid_url"] });
    const finalValue = await failedItem(a, { codes: ["dns_failed"], value: "gone" });
    await heldQueue(async () => {
      expect(await retry(a, noValue)).toBe("queued");
      expect(await retry(a, finalValue)).toBe("not_retryable");
    });
    await removeItem(a, noValue);
    await removeItem(a, finalValue);
  });

  it.each([...READ_FAILURES, null])("%s, marked don't analyze: not_retryable, and nothing is written", async (value) => {
    const itemId = await failedItem(a, { value, skipAi: true });
    const counted = await retriesToday(a);
    expect(await retry(a, itemId)).toBe("not_retryable");
    expect(await itemRow(itemId)).toEqual({ status: "failed", read_failure: value, skip_ai: true });
    expect(await jobRows(itemId)).toHaveLength(1);
    expect(await retriesToday(a)).toBe(counted);
    await removeItem(a, itemId);
  });

  describe("while Don't analyze new items is on", () => {
    // The answer never suggests that turning the setting off would help an
    // item that cannot be read.
    it.each([...READ_FAILURES, null])("%s: not_retryable for a final value, setting_on otherwise, and nothing is written", async (value) => {
      const itemId = await failedItem(a, { value });
      const counted = await retriesToday(a);
      await setSetting(a, true);
      try {
        expect(await retry(a, itemId)).toBe(offersTryAgain(value) ? "setting_on" : "not_retryable");
        expect(await itemRow(itemId)).toEqual({ status: "failed", read_failure: value, skip_ai: false });
        expect(await jobRows(itemId)).toHaveLength(1);
        expect(await retriesToday(a)).toBe(counted);
      } finally {
        await setSetting(a, false);
      }
      await removeItem(a, itemId);
    });
  });
});

describe("the two checks", () => {
  it("refuse a value on a waiting or ready item, and a value they don't know, even from the service role", async () => {
    const itemId = await failedItem(a);
    for (const [change, what] of [
      [{ status: "pending", read_failure: "unreachable" }, "a waiting item"],
      [{ status: "ready", read_failure: "gone" }, "a ready item"],
      [{ read_failure: "made_up_value" }, "an unknown value"],
      [{ read_failure: "Refused" }, "a value in another case"],
      [{ read_failure: "" }, "an empty value"],
    ] as const) {
      const { error } = await admin.from("items").update(change).eq("id", itemId).eq("user_id", a.id);
      expect(error?.code, what).toBe("23514");
    }
    expect(await itemRow(itemId)).toMatchObject({ status: "failed", read_failure: null });
    // The positive case: each value on a failed item.
    for (const value of READ_FAILURES) {
      const { error } = await admin.from("items").update({ read_failure: value }).eq("id", itemId).eq("user_id", a.id);
      expect(error, value).toBeNull();
      expect((await itemRow(itemId)).read_failure).toBe(value);
    }
    await removeItem(a, itemId);
  });

  it("refuse waiting again with the value kept, which is why retry_item clears it", async () => {
    const itemId = await failedItem(a, { value: "unreachable" });
    const kept = await admin.from("items").update({ status: "pending" }).eq("id", itemId).eq("user_id", a.id);
    expect(kept.error?.code).toBe("23514");
    const cleared = await admin.from("items").update({ status: "pending", read_failure: null }).eq("id", itemId).eq("user_id", a.id);
    expect(cleared.error).toBeNull();
    await removeItem(a, itemId);
  });
});

describe("the backfill in the migration (decision 186)", () => {
  it("gives each failed item the value of its newest reading's code, leaves the rest, and changes nothing run again", async () => {
    const statement = backfillStatement();
    expect(statement).toMatch(/^update public\.items i\s+set read_failure = private\.read_failure\(n\.last_error, n\.attempts, n\.max_attempts\)/);

    const cases = {
      refused: await failedItem(a, { codes: ["http_refused"] }),
      unsupported: await failedItem(a, { codes: ["unsupported_content_type"] }),
      blocked: await failedItem(a, { codes: ["port_not_allowed"] }),
      // One of the eleven codes Try again refused before USE-207: still refused.
      gone: await failedItem(a, { kind: "image", codes: ["file_missing"] }),
      // The newest reading decides.
      newestBusy: await failedItem(a, { codes: ["http_not_found", "dns_failed"] }),
      newestFinal: await failedItem(a, { codes: ["dns_failed", "invalid_url"] }),
      // The older code for every status, sorted by the attempt it failed on:
      // before the last, a save's or a retry's, it wasn't busy.
      oldStatusEarly: await failedItem(a, { codes: ["http_status"], attempts: 1, maxAttempts: 5 }),
      oldStatusRetryEarly: await failedItem(a, { codes: ["http_status"], attempts: 2, maxAttempts: 3 }),
      oldStatusLast: await failedItem(a, { codes: ["http_status"], attempts: 5, maxAttempts: 5 }),
      oldStatusRetryLast: await failedItem(a, { codes: ["http_status"], attempts: 3, maxAttempts: 3 }),
      // Codes that say nothing about the page: none, and Try again stays.
      oldTimeout: await failedItem(a, { codes: ["timeout"], attempts: 1 }),
      ownSide: await failedItem(a, { codes: ["ai_error"] }),
      noJob: await failedItem(a, { codes: [] }),
      // A value already there is kept.
      valued: await failedItem(a, { codes: ["http_refused"], value: "gone" }),
      // Each account's item gets its own reading's value.
      theirs: await failedItem(b, { codes: ["http_not_found"] }),
    };
    // Waiting again after a busy answer, and ready although a reading once failed.
    const waiting = await savedItem(a, "link");
    expect((await admin.from("items").update({ status: "pending", skip_ai: false }).eq("id", waiting).eq("user_id", a.id)).error).toBeNull();
    const later = new Date(Date.now() + 365 * 86_400_000).toISOString();
    expect((await admin.from("jobs").insert({ user_id: a.id, item_id: waiting, kind: "enrich", status: "queued", attempts: 1, last_error: "http_unavailable", run_after: later })).error).toBeNull();
    const ready = await savedItem(a, "link");
    expect((await admin.from("jobs").insert({ user_id: a.id, item_id: ready, kind: "enrich", status: "failed", attempts: 5, last_error: "http_refused" })).error).toBeNull();
    const ids = [...Object.values(cases), waiting, ready];

    // In a transaction that is rolled back: the statement runs over every
    // account, and this test must leave the others as they were.
    const after = await sql
      .begin(async (tx) => {
        const first = await tx.unsafe(statement);
        const rows = await tx`select id, status, read_failure from public.items where id in ${tx(ids)}`;
        const again = await tx.unsafe(statement);
        throw new RolledBack(JSON.stringify({ first: first.count, again: again.count, rows }));
      })
      .catch((error: unknown) => {
        if (!(error instanceof RolledBack)) throw error;
        return JSON.parse(error.message) as { first: number; again: number; rows: { id: string; status: string; read_failure: string | null }[] };
      });
    const valueOf = (id: string) => after.rows.find((row) => row.id === id)?.read_failure;
    expect(Object.fromEntries(Object.entries(cases).map(([name, id]) => [name, valueOf(id)]))).toEqual({
      refused: "refused",
      unsupported: "unsupported",
      blocked: "not_allowed",
      gone: "missing",
      newestBusy: "unreachable",
      newestFinal: "not_allowed",
      oldStatusEarly: "refused",
      oldStatusRetryEarly: "refused",
      oldStatusLast: "unreachable",
      oldStatusRetryLast: "unreachable",
      oldTimeout: null,
      ownSide: null,
      noJob: null,
      valued: "gone",
      theirs: "gone",
    });
    expect(after.rows.find((row) => row.id === waiting)).toMatchObject({ status: "pending", read_failure: null });
    expect(after.rows.find((row) => row.id === ready)).toMatchObject({ status: "ready", read_failure: null });
    // Eleven of these, and perhaps rows other test runs left.
    expect(after.first).toBeGreaterThanOrEqual(11);
    expect(after.again).toBe(0);
    // Rolled back: nothing of it stayed.
    expect(await itemRow(cases.refused)).toMatchObject({ status: "failed", read_failure: null });

    await removeItem(b, cases.theirs);
    for (const id of ids.filter((id) => id !== cases.theirs)) await removeItem(a, id);
  });
});

describe("another account", () => {
  it("can't read B's value through the Data API, and B can", async () => {
    const theirs = await failedItem(b, { value: "gone" });
    const asked = await a.client.from("items").select("id, read_failure").eq("id", theirs);
    expect(asked.error).toBeNull();
    expect(asked.data).toEqual([]);
    const signedOut = await anon.from("items").select("id, read_failure").eq("id", theirs);
    expect(signedOut.data ?? []).toEqual([]);
    const own = await b.client.from("items").select("id, read_failure").eq("id", theirs);
    expect(own.data).toEqual([{ id: theirs, read_failure: "gone" }]);
    await removeItem(b, theirs);
  });

  it("can't write a value, on its own items or B's, by insert or update, nor clear one", async () => {
    const mine = await failedItem(a, { value: "refused" });
    const theirs = await failedItem(b, { value: "refused" });
    for (const [id, change] of [
      [mine, { read_failure: null }],
      [mine, { read_failure: "unreachable" }],
      [theirs, { read_failure: null }],
      [theirs, { status: "ready", read_failure: null }],
    ] as const) {
      const { error } = await a.client.from("items").update(change).eq("id", id);
      expect(error?.code).toBe("42501");
    }
    expect((await itemRow(mine)).read_failure).toBe("refused");
    expect((await itemRow(theirs)).read_failure).toBe("refused");

    // Saved as the app saves, by the owner's own session, which names no user.
    const row = async () => {
      const sealed: Record<string, unknown> = await sealedItem({ user_id: a.id, kind: "note", user_note: "saved by the owner", skip_ai: true });
      delete sealed.user_id;
      return sealed;
    };
    const named: Record<string, unknown> = { ...(await row()), read_failure: "unreachable" };
    const refused = await a.client.from("items").insert(named);
    expect(refused.error?.code).toBe("42501");
    expect((await admin.from("items").select("id").eq("id", named.id as string)).data).toEqual([]);
    // The positive case: the same save without the column. The saves the
    // tests above wrote for A count towards today's limit (USE-100), which
    // this check is not about.
    await sql`update public.usage set captures = 0, imported = 0 where user_id = ${a.id} and day = (now() at time zone 'utc')::date`;
    const plain = await row();
    expect((await a.client.from("items").insert(plain)).error).toBeNull();
    expect(await itemRow(plain.id as string)).toMatchObject({ status: "ready", read_failure: null });

    await removeItem(a, plain.id as string);
    await removeItem(a, mine);
    await removeItem(b, theirs);
  });

  it.each([...READ_FAILURES, null])("A's retry_item on B's item failed with %s answers not_found, and counts and writes nothing for either", async (value) => {
    const theirs = await failedItem(b, { value });
    const before = { item: await itemRow(theirs), jobs: await jobRows(theirs), a: await retriesToday(a), b: await retriesToday(b) };
    await heldQueue(async () => {
      expect(await retry(a, theirs)).toBe("not_found");
    });
    expect({ item: await itemRow(theirs), jobs: await jobRows(theirs), a: await retriesToday(a), b: await retriesToday(b) }).toEqual(before);
    await removeItem(b, theirs);
  });

  it("can't run fail_job, signed in or signed out, even with B's real job and lock token", async () => {
    const running = await runningItem(b);
    for (const client of [a.client, b.client, anon]) {
      const { data, error } = await client.rpc("fail_job", failArgs({ job_id: running.jobId, user_id: b.id, lock_token: running.lockToken }, { p_error_code: "http_refused", p_retryable: false }));
      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    }
    expect(await itemRow(running.itemId)).toMatchObject({ status: "pending", read_failure: null });
    await removeItem(b, running.itemId);
  });
});

describe("a final failure and Try again at the same moment", () => {
  it("Try again waiting on the item while fail_job writes a final value answers not_retryable", async () => {
    const running = await runningItem(a);
    const counted = await retriesToday(a);
    let retrying: Promise<string> | undefined;
    const failed = await sql.begin(async (tx) => {
      await tx`set local role service_role`;
      const [row] = await tx`
        select public.fail_job(p_job_id => ${running.jobId}::uuid, p_user_id => ${a.id}::uuid, p_lock_token => ${running.lockToken}::uuid,
               p_error_code => 'http_refused', p_retryable => false, p_ai_input_tokens => 0, p_ai_output_tokens => 0, p_embedding_tokens => 0) as answer`;
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      // The item is still waiting to every other session, and locked by this one.
      retrying = retry(a, running.itemId);
      await blockedBy(pid);
      return row.answer as string;
    });
    expect(failed).toBe("failed");
    expect(await retrying).toBe("not_retryable");
    expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: "refused" });
    expect(await jobRows(running.itemId)).toEqual([{ status: "failed", last_error: "http_refused", max_attempts: 5 }]);
    expect(await retriesToday(a)).toBe(counted);
    await removeItem(a, running.itemId);
  });

  it(`never queues the item, ${RACES} times over, whichever comes first`, async () => {
    const outcomes: Record<string, number> = {};
    for (let round = 0; round < RACES; round++) {
      const running = await runningItem(a);
      const counted = await retriesToday(a);
      const [retried, failed] = await heldQueue(() => Promise.all([retry(a, running.itemId), fail(running, "http_refused", false)]));
      outcomes[`${retried}/${failed}`] = (outcomes[`${retried}/${failed}`] ?? 0) + 1;
      expect(failed).toBe("failed");
      // Before the failure it was waiting; after, failed for good.
      expect(["already_pending", "not_retryable"]).toContain(retried);
      expect(await itemRow(running.itemId)).toMatchObject({ status: "failed", read_failure: "refused" });
      expect((await jobRows(running.itemId)).map((job) => job.status)).toEqual(["failed"]);
      expect(await retriesToday(a)).toBe(counted);
      await removeItem(a, running.itemId);
    }
    console.info(`[race] retry vs a final fail_job: ${JSON.stringify(outcomes)}`);
  }, 120_000);
});
