import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, type ClaimedJob } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { admin, anon, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { openedContent } from "./opened";
import { completeArgs, NOTES_ONLY } from "./queue-helpers";

// Retrying a failed item (USE-33): the database function `retry_item`, called
// the way the app calls it (the owner's own session through the database
// API), and the route in front of it, with real session cookies.
//
// The local stack is shared with other test runs, whose workers claim any due
// job. A retry queues a job that is due at once, so every test that can queue
// one holds the lock that `claim_jobs` takes (`heldQueue`) until the job has
// been checked and parked or deleted: no other worker can claim it, and no
// worker of ours claims anyone else's. The lock is held for milliseconds at a
// time, so another run's claim waits instead of failing.

type Jar = Map<string, string>;
const jars = vi.hoisted(() => ({ current: undefined as unknown as AsyncLocalStorage<Map<string, string>> }));
jars.current = new AsyncLocalStorage<Jar>();

vi.mock("next/headers", () => ({
  cookies: async () => {
    const jar = jars.current.getStore() ?? new Map<string, string>();
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
    };
  },
}));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Retry must work with no service key in reach.
delete process.env.SUPABASE_SECRET_KEY;

const { proxy } = await import("@/proxy");
const { POST: retryRoute } = await import("@/app/api/items/[id]/retry/route");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ACCOUNT = "x-tuckaway-account";
const RACES = 50;
// Why a failed item couldn't be read (USE-207). Since then the item's own
// value decides, not the job queue's codes: these five can't change on
// another try, and the other value and none can.
const FINAL = ["refused", "gone", "unsupported", "not_allowed", "missing"] as const;
const PASSING = ["unreachable", null] as const;

type User = TestUser & { jar: Jar; name: string };
// A is the owner and, in the cross-account tests, the attacker. B is the victim. C is another account waiting in the queue.
let a: User;
let b: User;
let c: User;
let logged: string[];

// ---------------------------------------------------------------------------
// The queue lock and the shared stack
// ---------------------------------------------------------------------------

/**
 * Run with `claim_jobs` held off for every other session, then park whatever
 * the run left queued for these tests' users. The lock is the one
 * `claim_jobs` takes. It is held on `sql`'s one connection, so `claim_jobs`
 * called on that same connection still runs.
 */
async function heldQueue<T>(run: () => Promise<T>): Promise<T> {
  await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
  try {
    return await run();
  } finally {
    const users = [a, b, c].filter((user): user is User => user !== undefined).map((user) => user.id);
    if (users.length > 0) await sql`update public.jobs set run_after = now() + interval '1 year' where user_id in ${sql(users)} and status = 'queued'`;
    await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
  }
}

function clientWithJar(jar: Jar) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

async function signIn(user: TestUser): Promise<Jar> {
  const account = await admin.auth.admin.getUserById(user.id);
  const email = account.data.user?.email;
  if (!email) throw new Error("sign in: the test user has no email");
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const { error } = await clientWithJar(jar).auth.verifyOtp({ email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return jar;
}

/** A user whose seeded items are ready and who has no job at all. */
async function seed(name: string): Promise<User> {
  const user = await heldQueue(async () => {
    const created = await createUserWithData(name);
    const jobs = await admin.from("jobs").delete().eq("user_id", created.id);
    if (jobs.error) throw new Error(`seed: ${jobs.error.message}`);
    return created;
  });
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (ready.error) throw new Error(`seed: ${ready.error.message}`);
  return { ...user, jar: await signIn(user), name };
}

// ---------------------------------------------------------------------------
// Items in the states a retry meets
// ---------------------------------------------------------------------------

type Kind = "note" | "link" | "image";
type FailedOptions = { kind?: Kind; error?: string | null; readFailure?: string | null; skipAi?: boolean; jobs?: number; jobAgeHours?: number };

/**
 * A failed item and its failed job history, written directly so that no job
 * is ever due. Saved with "don't analyze" first, which queues nothing, then
 * turned into what a worker leaves behind when reading failed: `readFailure`
 * is the value `fail_job` would have kept, none unless given (USE-207).
 */
async function failedItem(user: TestUser, options: FailedOptions = {}): Promise<string> {
  const kind = options.kind ?? "note";
  const id = randomUUID();
  const payload = kind === "note" ? { user_note: "a note to read" } : kind === "link" ? { source_url: "https://example.com/retry" } : { file_path: `${user.id}/${id}.png` };
  // Sealed with the account's own key, as the app saves it (USE-143).
  const inserted = await admin.from("items").insert(await sealedItem({ id, user_id: user.id, kind, skip_ai: true, ...payload }));
  if (inserted.error) throw new Error(`failed item: ${inserted.error.message}`);
  const failed = await admin.from("items").update({ status: "failed", skip_ai: options.skipAi ?? false, read_failure: options.readFailure ?? null }).eq("id", id).eq("user_id", user.id);
  if (failed.error) throw new Error(`failed item: ${failed.error.message}`);
  const count = options.jobs ?? 1;
  for (let index = 0; index < count; index++) {
    // Oldest first, a second apart, so "newest" is never a tie.
    const created = new Date(Date.now() - (options.jobAgeHours ?? 0) * 3_600_000 - (count - index) * 1000).toISOString();
    const job = await admin.from("jobs").insert({
      user_id: user.id,
      item_id: id,
      kind: "enrich",
      status: "failed",
      attempts: 5,
      last_error: options.error === undefined ? "ai_error" : options.error,
      created_at: created,
      claimed_at: created,
    });
    if (job.error) throw new Error(`failed item: ${job.error.message}`);
  }
  return id;
}

/** An item being read right now: pending, with a running job that holds `lockToken`. */
async function runningItem(user: TestUser, options: { maxAttempts?: number; lockedSecondsAgo?: number } = {}): Promise<{ itemId: string; jobId: string; lockToken: string }> {
  const itemId = await failedItem(user, { jobs: 0 });
  const pending = await admin.from("items").update({ status: "pending" }).eq("id", itemId).eq("user_id", user.id);
  if (pending.error) throw new Error(`running item: ${pending.error.message}`);
  const lockToken = randomUUID();
  const lockedAt = new Date(Date.now() - (options.lockedSecondsAgo ?? 0) * 1000).toISOString();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: itemId, kind: "enrich", status: "running", attempts: options.maxAttempts ?? 1, max_attempts: options.maxAttempts ?? 1, locked_at: lockedAt, claimed_at: lockedAt, lock_token: lockToken })
    .select("id")
    .single();
  if (job.error) throw new Error(`running item: ${job.error.message}`);
  return { itemId, jobId: job.data.id, lockToken };
}

async function setStatus(user: TestUser, itemId: string, status: "pending" | "ready" | "failed") {
  const { error } = await admin.from("items").update({ status }).eq("id", itemId).eq("user_id", user.id);
  if (error) throw new Error(`set status: ${error.message}`);
}

async function removeItem(user: TestUser, itemId: string) {
  const { error } = await admin.from("items").delete().eq("id", itemId).eq("user_id", user.id);
  if (error) throw new Error(`remove item: ${error.message}`);
}

type JobRow = { id: string; status: string; attempts: number; max_attempts: number; run_after: string; claimed_at: string | null; locked_at: string | null; lock_token: string | null; last_error: string | null; created_at: string; user_id: string };

/**
 * The item's jobs, oldest first, or by status, and by id where those tie. A
 * race's two jobs are both stamped by the database's clock milliseconds apart,
 * which can tie or, when the clock is set back, swap them (USE-121): the race
 * tests order by status, which tells their jobs apart whatever the clock did.
 */
async function jobsOf(itemId: string, order: "created_at" | "status" = "created_at"): Promise<JobRow[]> {
  const { data, error } = await admin.from("jobs").select("*").eq("item_id", itemId).order(order).order("id");
  if (error) throw new Error(`jobs: ${error.message}`);
  return data as JobRow[];
}

async function readFailureOf(itemId: string): Promise<string | null> {
  const { data, error } = await admin.from("items").select("read_failure").eq("id", itemId).single();
  if (error) throw new Error(`read failure: ${error.message}`);
  return data.read_failure;
}

async function statusOf(itemId: string): Promise<string | null> {
  const { data, error } = await admin.from("items").select("status").eq("id", itemId).maybeSingle();
  if (error) throw new Error(`status: ${error.message}`);
  return data?.status ?? null;
}

/** Today's retry count, for the UTC day the function counts in. */
async function retriesToday(user: TestUser): Promise<number> {
  const [row] = await sql`select retries from public.usage where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
  return row ? Number(row.retries) : 0;
}

async function setRetriesToday(user: TestUser, retries: number) {
  await sql`
    insert into public.usage (user_id, day, retries) values (${user.id}, (now() at time zone 'utc')::date, ${retries})
    on conflict (user_id, day) do update set retries = excluded.retries`;
}

const OWNED = [
  ["items", "id"],
  ["item_content", "item_id"],
  ["item_embeddings", "item_id"],
  ["jobs", "id"],
  ["usage", "day"],
  ["capture_tokens", "id"],
] as const;

/** Every row a user owns, as text, to prove that nothing of theirs changed. */
async function snapshot(user: TestUser): Promise<string> {
  const tables: Record<string, unknown> = {};
  for (const [table, order] of OWNED) {
    const { data, error } = await admin.from(table).select("*").eq("user_id", user.id).order(order);
    if (error) throw new Error(`snapshot ${table}: ${error.message}`);
    tables[table] = data;
  }
  return JSON.stringify(tables);
}

/** The owner's call through the database API, as the app makes it. */
async function retry(user: TestUser, itemId: string): Promise<string> {
  const { data, error } = await user.client.rpc("retry_item", { p_item_id: itemId });
  if (error) throw new Error(`retry_item: ${error.code} ${error.message}`);
  return data as string;
}

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

type AskOptions = { headers?: Record<string, string>; query?: string; body?: string };

/** One request the way the app receives it: through the proxy, then the route handler. */
async function ask(user: User | null, id: string, options: AskOptions = {}): Promise<Response> {
  const jar = user?.jar ?? new Map<string, string>();
  const headers = new Headers({ host: HOST, origin: SITE, "sec-fetch-site": "same-origin", "content-type": "application/json", ...(user ? { [ACCOUNT]: user.id } : {}), ...options.headers });
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  const request = new NextRequest(`${SITE}/api/items/${encodeURIComponent(id)}/retry${options.query ?? ""}`, { method: "POST", headers, body: options.body ?? "{}" });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return jars.current.run(jar, () => retryRoute(request, { params: Promise.resolve({ id }) }));
}

/** Status, body and every header but the date: all a caller could tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].filter(([name]) => name !== "date").sort() };
}

function expectNothingOf(victim: User, text: string) {
  expect(text).not.toContain(victim.id);
  expect(text).not.toContain(victim.name);
}

// ---------------------------------------------------------------------------

beforeAll(async () => {
  a = await seed("retry-alice");
  b = await seed("retry-bob");
  c = await seed("retry-carol");
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  // Deleting a user takes their items, jobs and usage with it.
  await Promise.all([deleteUser(a), deleteUser(b), deleteUser(c)]);
  await sql.end();
});

describe("retry_item: what it does with each state", () => {
  it("queues a failed item again: a new job, the item pending, one retry counted", async () => {
    const itemId = await failedItem(a);
    const before = await retriesToday(a);
    const [oldJob] = await jobsOf(itemId);
    await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
      expect(await statusOf(itemId)).toBe("pending");
      const jobs = await jobsOf(itemId);
      expect(jobs).toHaveLength(2);
      // The failed job stays as it was, as history.
      expect(jobs[0]).toEqual(oldJob);
      const fresh = jobs[1];
      expect(fresh).toMatchObject({ user_id: a.id, status: "queued", attempts: 0, max_attempts: 3, claimed_at: null, locked_at: null, lock_token: null, last_error: null });
      // Due now.
      expect(Math.abs(Date.parse(fresh.run_after) - Date.now())).toBeLessThan(60_000);
    });
    expect(await retriesToday(a)).toBe(before + 1);
    await removeItem(a, itemId);
  });

  it("answers already_pending for a pending item, and writes and counts nothing", async () => {
    const itemId = await failedItem(a);
    await setStatus(a, itemId, "pending");
    const before = await snapshot(a);
    expect(await retry(a, itemId)).toBe("already_pending");
    expect(await snapshot(a)).toBe(before);
    await removeItem(a, itemId);
  });

  it("answers ready for a ready item, and writes and counts nothing", async () => {
    const before = await snapshot(a);
    expect(await retry(a, a.itemId)).toBe("ready");
    expect(await snapshot(a)).toBe(before);
  });

  it("answers not_retryable for a failed item marked don't analyze, and writes nothing", async () => {
    const itemId = await failedItem(a, { skipAi: true });
    const before = await snapshot(a);
    expect(await retry(a, itemId)).toBe("not_retryable");
    expect(await snapshot(a)).toBe(before);
    await removeItem(a, itemId);
  });

  // The snapshot holds the item's row, so the value is kept as it was.
  it.each(FINAL)("answers not_retryable for an item whose value is %s, and writes and counts nothing", async (value) => {
    const itemId = await failedItem(a, { readFailure: value, kind: value === "missing" ? "image" : "link" });
    const before = await snapshot(a);
    expect(await retry(a, itemId)).toBe("not_retryable");
    expect(await snapshot(a)).toBe(before);
    expect(await readFailureOf(itemId)).toBe(value);
    await removeItem(a, itemId);
  });

  it.each(PASSING)("queues an item whose value is %s, and the waiting item has none", async (value) => {
    const itemId = await failedItem(a, { readFailure: value, kind: "link" });
    await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
      expect(await jobsOf(itemId)).toHaveLength(2);
      expect(await statusOf(itemId)).toBe("pending");
      expect(await readFailureOf(itemId)).toBeNull();
    });
    await removeItem(a, itemId);
  });

  it("decides by the item's value, never by a job's code (USE-207)", async () => {
    // The newest job's code was final before USE-207, but the item has no value: queued.
    const finalCode = await failedItem(a, { kind: "link", error: "invalid_url" });
    // The newest job's code could pass, but the item's value is final: refused.
    const finalValue = await failedItem(a, { kind: "link", error: "dns_failed", readFailure: "gone" });
    await heldQueue(async () => {
      expect(await retry(a, finalCode)).toBe("queued");
      expect(await retry(a, finalValue)).toBe("not_retryable");
    });
    await removeItem(a, finalCode);
    await removeItem(a, finalValue);
  });

  it("answers not_found for a null id and for an id that never existed", async () => {
    const before = await snapshot(a);
    const { data, error } = await a.client.rpc("retry_item", { p_item_id: null });
    expect(error).toBeNull();
    expect(data).toBe("not_found");
    expect(await retry(a, randomUUID())).toBe("not_found");
    expect(await snapshot(a)).toBe(before);
  });

  it("leaves nothing for a stale worker: the old job's lock token writes nothing after a retry", async () => {
    const itemId = await failedItem(a);
    const [old] = await jobsOf(itemId);
    await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
    });
    const after = await snapshot(a);
    const completed = await admin.rpc("complete_enrich_job", completeArgs({ job_id: old.id, user_id: a.id, lock_token: randomUUID() }));
    expect(completed.data).toBe("stale");
    const failed = await admin.rpc("fail_job", { p_job_id: old.id, p_user_id: a.id, p_lock_token: randomUUID(), p_error_code: "ai_error", p_retryable: false, p_ai_input_tokens: 0, p_ai_output_tokens: 0, p_embedding_tokens: 0 });
    expect(failed.data).toBe("stale");
    expect(await snapshot(a)).toBe(after);
    await removeItem(a, itemId);
  });
});

describe("retry_item: the limits (the owner's decision of 5 December 2026)", () => {
  it("allows the first job and three retries of one item in 24 hours, and refuses the fourth retry without counting it", async () => {
    // Three jobs in the last day: the first and two retries.
    const itemId = await failedItem(a, { jobs: 3 });
    await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
    });
    // The worker fails the third retry too.
    await admin.from("jobs").update({ status: "failed", last_error: "ai_error", attempts: 3 }).eq("item_id", itemId).eq("status", "queued");
    await setStatus(a, itemId, "failed");
    const before = await snapshot(a);
    const counted = await retriesToday(a);
    expect(await retry(a, itemId)).toBe("limit");
    expect(await snapshot(a)).toBe(before);
    expect(await retriesToday(a)).toBe(counted);
    expect(await jobsOf(itemId)).toHaveLength(4);
    await removeItem(a, itemId);
  });

  /** Retry until refused, failing each retried job as a worker would. Returns the answers. */
  async function retryUntilRefused(itemId: string): Promise<string[]> {
    const answers: string[] = [];
    for (let round = 0; round < 6; round++) {
      const answer = await heldQueue(async () => {
        const said = await retry(a, itemId);
        if (said === "queued") {
          await admin.from("jobs").update({ status: "failed", last_error: "ai_error", attempts: 3 }).eq("item_id", itemId).eq("status", "queued");
          await setStatus(a, itemId, "failed");
        }
        return said;
      });
      answers.push(answer);
      if (answer !== "queued") break;
    }
    return answers;
  }

  it("gives an item saved 48 hours ago exactly 3 retries", async () => {
    await setRetriesToday(a, 0);
    const itemId = await failedItem(a, { jobs: 1, jobAgeHours: 48 });
    expect(await retryUntilRefused(itemId)).toEqual(["queued", "queued", "queued", "limit"]);
    expect(await jobsOf(itemId)).toHaveLength(4);
    await removeItem(a, itemId);
  });

  it("gives an item saved a moment ago exactly 3 retries: its first job is not one", async () => {
    await setRetriesToday(a, 0);
    const itemId = await failedItem(a, { jobs: 1 });
    expect(await retryUntilRefused(itemId)).toEqual(["queued", "queued", "queued", "limit"]);
    await removeItem(a, itemId);
  });

  it("stops counting a retry once it is older than 24 hours", async () => {
    await setRetriesToday(a, 0);
    // Saved 3 days ago, retried 30 and 26 hours ago (no longer counted) and 23 hours ago (counted).
    const itemId = await failedItem(a, { jobs: 1, jobAgeHours: 72 });
    for (const hours of [30, 26, 23]) {
      const at = new Date(Date.now() - hours * 3_600_000).toISOString();
      const job = await admin.from("jobs").insert({ user_id: a.id, item_id: itemId, kind: "enrich", status: "failed", attempts: 3, max_attempts: 3, last_error: "ai_error", created_at: at, claimed_at: at });
      expect(job.error).toBeNull();
    }
    expect(await retryUntilRefused(itemId)).toEqual(["queued", "queued", "limit"]);
    await removeItem(a, itemId);
  });

  it("does not take the first job's settings to tell it apart: a first job with 3 attempts is still the first", async () => {
    await setRetriesToday(a, 0);
    const itemId = await failedItem(a, { jobs: 1, jobAgeHours: 48 });
    await admin.from("jobs").update({ max_attempts: 3 }).eq("item_id", itemId);
    expect(await retryUntilRefused(itemId)).toEqual(["queued", "queued", "queued", "limit"]);
    await removeItem(a, itemId);
  });

  it("allows the 50th retry of the day on an account and refuses the 51st without counting it", async () => {
    const first = await failedItem(a);
    const second = await failedItem(a);
    await setRetriesToday(a, 49);
    await heldQueue(async () => {
      expect(await retry(a, first)).toBe("queued");
    });
    expect(await retriesToday(a)).toBe(50);
    const before = await snapshot(a);
    expect(await retry(a, second)).toBe("limit");
    expect(await snapshot(a)).toBe(before);
    expect(await statusOf(second)).toBe("failed");
    await setRetriesToday(a, 0);
    await removeItem(a, first);
    await removeItem(a, second);
  });

  it("counts by the UTC day, whatever time zone the caller asks the database API for", async () => {
    const itemId = await failedItem(a);
    await setRetriesToday(a, 50);
    const before = await snapshot(a);
    for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12"]) {
      const session = (await a.client.auth.getSession()).data.session;
      const response = await fetch(`${local.url}/rest/v1/rpc/retry_item`, {
        method: "POST",
        headers: { apikey: local.anonKey, authorization: `Bearer ${session?.access_token}`, "content-type": "application/json", prefer: `timezone=${zone}` },
        body: JSON.stringify({ p_item_id: itemId }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toBe("limit");
    }
    expect(await snapshot(a)).toBe(before);
    await setRetriesToday(a, 0);
    await removeItem(a, itemId);
  });

  it("keeps the limits inside the function: it takes no parameter but the item", async () => {
    const [row] = await sql`select pg_get_function_identity_arguments('public.retry_item'::regproc) as args, prosecdef, proconfig from pg_proc where oid = 'public.retry_item'::regproc`;
    expect(row.args).toBe("p_item_id uuid");
    expect(row.prosecdef).toBe(true);
    expect(row.proconfig).toEqual(["search_path=\"\""]);
  });
});

describe("a retried item and the queue", () => {
  it("is read by the next worker run: a failed note becomes ready after one run with the fake model", async () => {
    const itemId = await failedItem(a);
    const lines: string[] = [];
    await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
      const [, fresh] = await jobsOf(itemId);
      // The run takes this job and nothing else: the claim is made here,
      // exactly as claim_jobs makes it, because claim_jobs would also hand
      // out other test runs' jobs on the shared stack.
      const queue = createQueue(admin);
      let given = false;
      const ours = {
        ...queue,
        async claimJobs(): Promise<ClaimedJob[]> {
          if (given) return [];
          given = true;
          const [job] = await sql`
            update public.jobs set status = 'running', locked_at = clock_timestamp(), claimed_at = clock_timestamp(), lock_token = gen_random_uuid(), attempts = attempts + 1
             where id = ${fresh.id} and user_id = ${a.id} and status = 'queued'
            returning id, user_id, item_id, kind, attempts, max_attempts, lock_token`;
          return [{ jobId: job.id, userId: job.user_id, itemId: job.item_id, kind: job.kind, attempts: job.attempts, maxAttempts: job.max_attempts, lockToken: job.lock_token, priority: job.priority }];
        },
      };
      const result = await runWorker({ queue: ours, createAi: () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" })), readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers: NOTES_ONLY });
      expect(result).toMatchObject({ status: "ok", claimed: 1, done: 1, failed: 0, errors: 0 });
    });
    expect(await statusOf(itemId)).toBe("ready");
    const jobs = await jobsOf(itemId);
    expect(jobs.map((job) => job.status)).toEqual(["failed", "done"]);
    expect((await openedContent(itemId))?.summary).toBeTruthy();
    await removeItem(a, itemId);
  });

  it("does not move the account ahead of another that waits: the retried job has no claim time", async () => {
    // A was served a minute ago, C an hour ago. Both have one job due.
    const itemId = await failedItem(a);
    const waiting = await failedItem(c);
    // "Last served" is the account's row in queue_served (USE-30), which only claim_jobs writes.
    await sql`
      insert into public.queue_served (user_id, last_served_at)
      values (${a.id}, now() - interval '1 minute'), (${c.id}, now() - interval '1 hour')
      on conflict (user_id) do update set last_served_at = excluded.last_served_at`;
    const order = await heldQueue(async () => {
      expect(await retry(a, itemId)).toBe("queued");
      // C's job is queued after A's retry, so only "last served" can put it first.
      await sql`insert into public.jobs (user_id, item_id, kind, status, run_after) values (${c.id}, ${waiting}, 'enrich', 'queued', now())`;
      await setStatus(c, waiting, "pending");
      // The retry did not touch A's row.
      const [served] = await sql`select last_served_at as at from public.queue_served where user_id = ${a.id}`;
      expect(Date.now() - new Date(served.at).getTime()).toBeGreaterThan(30_000);
      // A claim in a transaction that is rolled back, with every other due
      // job set aside inside it: this run's own jobs decide the order, and
      // nothing is claimed for real.
      const taken: string[] = [];
      await sql
        .begin(async (tx) => {
          await tx`update public.jobs set run_after = now() + interval '1 year' where status = 'queued' and run_after <= now() and user_id not in (${a.id}, ${c.id})`;
          for (let round = 0; round < 2; round++) {
            const claimed = await tx`select * from public.claim_jobs(1, 1000000, 1000, 86400, array['link', 'image', 'note'])`;
            taken.push(...claimed.map((job) => (job.user_id === a.id ? "A" : job.user_id === c.id ? "C" : "?")));
          }
          throw new Error("rollback");
        })
        .catch((error: Error) => {
          if (error.message !== "rollback") throw error;
        });
      return taken;
    });
    expect(order).toEqual(["C", "A"]);
    await removeItem(a, itemId);
    await removeItem(c, waiting);
  });
});

describe("cross-account: A never reaches B's item", () => {
  it("through the database API: A's retry of B's failed item is not_found, and nothing of either changes", async () => {
    const victimItem = await failedItem(b);
    const [victimBefore, ownBefore] = [await snapshot(b), await snapshot(a)];
    expect(await retry(a, victimItem)).toBe("not_found");
    expect(await snapshot(b)).toBe(victimBefore);
    expect(await snapshot(a)).toBe(ownBefore);
    // The same item is retryable by its owner, so the refusal above is not for another reason.
    await heldQueue(async () => {
      expect(await retry(b, victimItem)).toBe("queued");
    });
    await removeItem(b, victimItem);
  });

  it.each([
    ["an extra user_id", (item: string) => ({ p_item_id: item, user_id: b.id })],
    ["an extra p_user_id", (item: string) => ({ p_item_id: item, p_user_id: b.id })],
    ["a user in place of the item", () => ({ p_user_id: b.id })],
  ])("refuses a call with %s, and changes nothing", async (_what, args) => {
    const victimItem = await failedItem(b);
    const [victimBefore, ownBefore] = [await snapshot(b), await snapshot(a)];
    const { data, error } = await a.client.rpc("retry_item", args(victimItem));
    expect(data).toBeNull();
    expect(error).not.toBeNull();
    expect(await snapshot(b)).toBe(victimBefore);
    expect(await snapshot(a)).toBe(ownBefore);
    await removeItem(b, victimItem);
  });

  it("refuses a signed-out caller and the service role, and changes nothing", async () => {
    const victimItem = await failedItem(b);
    const before = await snapshot(b);
    for (const caller of [anon, admin]) {
      const { data, error } = await caller.rpc("retry_item", { p_item_id: victimItem });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
    }
    expect(await snapshot(b)).toBe(before);
    await removeItem(b, victimItem);
  });

  it("checks the owner inside the function itself, as the database runs it for A", async () => {
    // The same call in a transaction with A's identity, rolled back: B's
    // failed item is not found, and A's own failed item is queued.
    const victimItem = await failedItem(b);
    const ownItem = await failedItem(a);
    const answers = await heldQueue(async () => {
      let seen: string[] = [];
      await sql
        .begin(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: a.id, role: "authenticated" })}, true)`;
          const [victim] = await tx`select public.retry_item(${victimItem}) as answer`;
          const [own] = await tx`select public.retry_item(${ownItem}) as answer`;
          seen = [victim.answer, own.answer];
          throw new Error("rollback");
        })
        .catch((error: Error) => {
          if (error.message !== "rollback") throw error;
        });
      return seen;
    });
    expect(answers).toEqual(["not_found", "queued"]);
    expect(await statusOf(ownItem)).toBe("failed");
    await removeItem(b, victimItem);
    await removeItem(a, ownItem);
  });

  it("through the route: B's item, an unknown id and A's deleted item give one reply, and B's rows do not change", async () => {
    const victimItem = await failedItem(b);
    const deleted = await failedItem(a);
    await removeItem(a, deleted);
    const [victimBefore, ownBefore] = [await snapshot(b), await snapshot(a)];
    logged.length = 0;
    const reference = await whole(await ask(a, randomUUID()));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual({ error: "not_found", message: "There is nothing at this address." });
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);
    expect(await whole(await ask(a, victimItem))).toEqual(reference);
    expect(await whole(await ask(a, deleted))).toEqual(reference);
    expect(await snapshot(b)).toBe(victimBefore);
    expect(await snapshot(a)).toBe(ownBefore);
    // B's item's id is not logged: the request's id is logged only when the item is the caller's.
    expect(logged.join("\n")).not.toContain(victimItem);
    expectNothingOf(b, logged.join("\n"));
    await removeItem(b, victimItem);
  });

  it("through the route: a query parameter, a body field or the account header naming B reaches nothing of B's", async () => {
    const victimItem = await failedItem(b);
    const before = await snapshot(b);
    const tries = [
      await ask(a, victimItem, { query: `?user_id=${b.id}` }),
      await ask(a, victimItem, { body: JSON.stringify({ user_id: b.id }) }),
      await ask(a, victimItem, { headers: { [ACCOUNT]: b.id } }),
    ];
    expect(tries.map((response) => response.status)).toEqual([400, 400, 409]);
    for (const response of tries) expectNothingOf(b, await response.text());
    expect(await snapshot(b)).toBe(before);
    await removeItem(b, victimItem);
  });

  it("through the route: the owner's own failed item is queued, and a second press does no harm", async () => {
    const itemId = await failedItem(a);
    const counted = await retriesToday(a);
    await heldQueue(async () => {
      const first = await ask(a, itemId);
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("private, no-store");
      expect(await first.json()).toEqual({ result: "queued", owner: a.id });
      const second = await ask(a, itemId);
      expect(await second.json()).toEqual({ result: "already_pending", owner: a.id });
    });
    expect(await jobsOf(itemId)).toHaveLength(2);
    expect(await retriesToday(a)).toBe(counted + 1);
    await removeItem(a, itemId);
  });

  it("through the route: refusals keep their codes and fixed words", async () => {
    const permanent = await failedItem(a, { kind: "image", error: "not_an_image", readFailure: "unsupported" });
    const limited = await failedItem(a, { jobs: 4 });
    const notRetryable = await ask(a, permanent);
    expect(notRetryable.status).toBe(409);
    expect(await notRetryable.json()).toEqual({ error: "not_retryable", message: "This item cannot be read again." });
    const limit = await ask(a, limited);
    expect(limit.status).toBe(429);
    expect(await limit.json()).toEqual({ error: "retry_limit", message: "This item has been tried as often as allowed for now." });
    const signedOut = await ask(null, permanent);
    expect(signedOut.status).toBe(401);
    await removeItem(a, permanent);
    await removeItem(a, limited);
  });
});

// ---------------------------------------------------------------------------
// Races: real connections, at the same moment, many times over. Each round
// must end in one of the outcomes the lock order allows, and never in a
// deadlock (40P01) or any other error.
// ---------------------------------------------------------------------------

type Outcomes = Record<string, number>;
const tally = (outcomes: Outcomes, key: string) => void (outcomes[key] = (outcomes[key] ?? 0) + 1);

/** Call and keep the error code instead of throwing, so a deadlock is seen. */
async function rpcOutcome(call: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>): Promise<string> {
  const { data, error } = await call;
  if (error) return `error:${error.code}`;
  return String(data);
}

describe("races", () => {
  // In each round the claim lock is held only from the race until whatever it
  // queued is parked; the checks and the clean-up run after it is released.

  it(`two retries of one item, ${RACES} times: one job, one count`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      // Each round starts with the day's retries unused, so the account limit is not what answers.
      await setRetriesToday(a, 0);
      const itemId = await failedItem(a);
      const counted = await retriesToday(a);
      const answers = await heldQueue(() => Promise.all([rpcOutcome(a.client.rpc("retry_item", { p_item_id: itemId })), rpcOutcome(a.client.rpc("retry_item", { p_item_id: itemId }))]));
      tally(outcomes, [...answers].sort().join("+"));
      expect([...answers].sort()).toEqual(["already_pending", "queued"]);
      expect(await jobsOf(itemId)).toHaveLength(2);
      expect(await retriesToday(a)).toBe(counted + 1);
      await removeItem(a, itemId);
    }
    console.info(`[race] two retries: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`two retries of different items at the account's 50th, ${RACES} times: one gets it`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      const [first, second] = [await failedItem(a), await failedItem(a)];
      await setRetriesToday(a, 49);
      const answers = await heldQueue(() => Promise.all([rpcOutcome(a.client.rpc("retry_item", { p_item_id: first })), rpcOutcome(a.client.rpc("retry_item", { p_item_id: second }))]));
      tally(outcomes, [...answers].sort().join("+"));
      expect([...answers].sort()).toEqual(["limit", "queued"]);
      expect(await retriesToday(a)).toBe(50);
      await removeItem(a, first);
      await removeItem(a, second);
    }
    await setRetriesToday(a, 0);
    console.info(`[race] the 50th retry: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`retry against complete_enrich_job, ${RACES} times`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      await setRetriesToday(a, 0);
      const running = await runningItem(a);
      const counted = await retriesToday(a);
      const [retried, completed] = await heldQueue(() =>
        Promise.all([
          rpcOutcome(a.client.rpc("retry_item", { p_item_id: running.itemId })),
          rpcOutcome(
            admin.rpc("complete_enrich_job", completeArgs({ job_id: running.jobId, user_id: a.id, lock_token: running.lockToken })),
          ),
        ]),
      );
      tally(outcomes, `${retried}/${completed}`);
      expect(completed).toBe("done");
      // Before the worker finished it was pending; after, ready. Never queued.
      expect(["already_pending", "ready"]).toContain(retried);
      expect(await statusOf(running.itemId)).toBe("ready");
      expect((await jobsOf(running.itemId)).map((job) => job.status)).toEqual(["done"]);
      expect(await retriesToday(a)).toBe(counted);
      await removeItem(a, running.itemId);
    }
    console.info(`[race] retry vs complete_enrich_job: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`retry against a final fail_job, ${RACES} times`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      await setRetriesToday(a, 0);
      const running = await runningItem(a);
      const counted = await retriesToday(a);
      const [retried, failed] = await heldQueue(() =>
        Promise.all([
          rpcOutcome(a.client.rpc("retry_item", { p_item_id: running.itemId })),
          rpcOutcome(admin.rpc("fail_job", { p_job_id: running.jobId, p_user_id: a.id, p_lock_token: running.lockToken, p_error_code: "ai_error", p_retryable: false, p_ai_input_tokens: 0, p_ai_output_tokens: 0, p_embedding_tokens: 0 })),
        ]),
      );
      tally(outcomes, `${retried}/${failed}`);
      expect(failed).toBe("failed");
      const jobs = await jobsOf(running.itemId, "status");
      if (retried === "queued") {
        // The failure came first and the retry queued after it.
        expect(await statusOf(running.itemId)).toBe("pending");
        expect(jobs.map((job) => [job.status, job.max_attempts])).toEqual([["failed", 1], ["queued", 3]]);
        expect(await retriesToday(a)).toBe(counted + 1);
      } else {
        expect(retried).toBe("already_pending");
        expect(await statusOf(running.itemId)).toBe("failed");
        expect(jobs.map((job) => job.status)).toEqual(["failed"]);
        expect(await retriesToday(a)).toBe(counted);
      }
      await removeItem(a, running.itemId);
    }
    console.info(`[race] retry vs fail_job: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`retry against the owner's delete, ${RACES} times`, async () => {
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      await setRetriesToday(a, 0);
      const itemId = await failedItem(a);
      const [retried, deleted] = await heldQueue(() =>
        Promise.all([
          rpcOutcome(a.client.rpc("retry_item", { p_item_id: itemId })),
          // The owner's delete, as the app makes it since USE-45.
          a.client.rpc("delete_item", { p_item_id: itemId }).then(({ data, error }) => (error ? `error:${error.code}` : data === "deleted" ? "deleted:1" : `answer:${String(data)}`)),
        ]),
      );
      tally(outcomes, `${retried}/${deleted}`);
      expect(deleted).toBe("deleted:1");
      expect(["queued", "not_found"]).toContain(retried);
      // Either way the item and every job of it are gone.
      expect(await statusOf(itemId)).toBeNull();
      expect(await jobsOf(itemId)).toEqual([]);
    }
    console.info(`[race] retry vs delete: ${JSON.stringify(outcomes)}`);
  }, 300_000);

  it(`retry against claim_jobs failing an expired lock on the same item, ${RACES} times`, async () => {
    // claim_jobs fails every running job whose lock is older than the timeout
    // it is given. Our jobs are locked at the start of 2000 and the timeout
    // reaches back only to the start of 2001, which no job of a real run or of
    // a stack started since can match: this race fails only our own jobs.
    const LOCKED_AT = Date.UTC(2000, 0, 1);
    const visibility = () => Math.floor((Date.now() - Date.UTC(2001, 0, 1)) / 1000);
    const outcomes: Outcomes = {};
    for (let round = 0; round < RACES; round++) {
      await setRetriesToday(a, 0);
      const [retried, claimed, itemId] = await heldQueue(async () => {
        // Made while the claim lock is held, or another run's worker would fail it first.
        const running = await runningItem(a, { maxAttempts: 1, lockedSecondsAgo: (Date.now() - LOCKED_AT) / 1000 });
        // On the connection that holds the claim lock, so it runs, with room for no claim at all.
        const answers = await Promise.all([
          rpcOutcome(a.client.rpc("retry_item", { p_item_id: running.itemId })),
          sql`select count(*)::int as n from public.claim_jobs(0, 0, 0, ${visibility()}, array['link', 'image', 'note'])`.then(
            ([row]) => `claimed:${row.n}`,
            (error: { code?: string }) => `error:${error.code}`,
          ),
        ]);
        return [...answers, running.itemId] as const;
      });
      const jobs = await jobsOf(itemId, "status");
      tally(outcomes, `${retried}/${claimed}/${jobs[0].status}`);
      expect(claimed).toBe("claimed:0");
      if (jobs[0].status === "running") {
        // The retry held the item when the claim came. A claim waits for no
        // row lock (USE-30), so it left the job to the next claim.
        expect(retried).toBe("already_pending");
        expect(await statusOf(itemId)).toBe("pending");
        expect(jobs).toHaveLength(1);
        expect(jobs[0].lock_token).not.toBeNull();
        await removeItem(a, itemId);
        continue;
      }
      expect(jobs[0]).toMatchObject({ status: "failed", last_error: "timed_out" });
      if (retried === "queued") {
        expect(await statusOf(itemId)).toBe("pending");
        expect(jobs.map((job) => job.status)).toEqual(["failed", "queued"]);
      } else {
        expect(retried).toBe("already_pending");
        expect(await statusOf(itemId)).toBe("failed");
        expect(jobs).toHaveLength(1);
      }
      await removeItem(a, itemId);
    }
    console.info(`[race] retry vs claim_jobs reclaim: ${JSON.stringify(outcomes)}`);
  }, 300_000);
});
