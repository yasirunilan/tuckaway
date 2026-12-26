import { createHash, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs } from "./helpers";

// Each account's requests a minute and a day (USE-116, threats 94 and 207):
// the count in the database, its function for signed-in requests and its
// place inside the token lookup, the real endpoints with the deployment's
// settings, and the owner's stop of an account. Every test signs in as two
// accounts: A is pushed to its limits, and B must not notice.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
// The read routes wait for a request scope with `connection()`; a handler called from a test has none.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// For the capture token's lookup, which is one of the two places outside the worker that use it.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { POST: searchRoute } = await import("@/app/api/search/route");
const { GET: itemsRoute } = await import("@/app/api/items/route");
const { GET: exportRoute } = await import("@/app/api/export/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { createToken } = await import("@/lib/tokens/manage");
const { generateToken } = await import("@/lib/tokens/format");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const SLOW_DOWN = { error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After." };

let a: SessionUser;
let b: SessionUser;
let tokenA: string;
let tokenB: string;

async function issue(user: SessionUser): Promise<string> {
  const result = await withJar(user.jar, () => createToken(user.id, "phone"));
  if (!result.ok) throw new Error(`issue: ${result.error}`);
  return result.token;
}

beforeAll(async () => {
  a = await signIn(await createUserWithData("limits-a"));
  b = await signIn(await createUserWithData("limits-b"));
  // Their waiting items stay waiting: nothing here runs the worker.
  await parkQueuedJobs(a, b);
  tokenA = await issue(a);
  tokenB = await issue(b);
});

afterAll(async () => {
  await deleteUser(a);
  await deleteUser(b);
  await sql.end();
});

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type Row = { kind: string; minute_count: number; day_count: number };

async function counts(user: { id: string }): Promise<Row[]> {
  return (await sql<Row[]>`select kind, minute_count, day_count from private.request_counts where user_id = ${user.id} order by kind`).map((row) => ({ ...row }));
}

const take = (user: { client: SessionUser["client"] }, kind: string, perMinute: number, perDay: number) =>
  user.client.rpc("take_request", { p_kind: kind, p_per_minute: perMinute, p_per_day: perDay });

/** The seconds from now to the next UTC midnight, give or take the request's own time. */
function untilUtcMidnight(): number {
  const now = new Date();
  return Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);
}

describe("take_request: one signed-in account's count", () => {
  it("lets in up to the minute's limit, then says how long to wait, and counts the refusals too", async () => {
    const answers = [];
    for (let n = 0; n < 5; n++) answers.push((await take(a, "search", 3, 100)).data);
    expect(answers.slice(0, 3)).toEqual([
      { allowed: true, retry_after_seconds: 0 },
      { allowed: true, retry_after_seconds: 0 },
      { allowed: true, retry_after_seconds: 0 },
    ]);
    for (const refused of answers.slice(3)) {
      expect(refused.allowed).toBe(false);
      expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(1);
      expect(refused.retry_after_seconds).toBeLessThanOrEqual(60);
    }
    // A script that keeps sending stays counted, and stays refused.
    expect(await counts(a)).toEqual([{ kind: "search", minute_count: 5, day_count: 5 }]);
  });

  it("refuses for the rest of the UTC day past the day's limit", async () => {
    expect((await take(a, "item", 100, 2)).data.allowed).toBe(true);
    expect((await take(a, "item", 100, 2)).data.allowed).toBe(true);
    const refused = (await take(a, "item", 100, 2)).data;
    expect(refused.allowed).toBe(false);
    const expected = untilUtcMidnight();
    expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(expected - 5);
    expect(refused.retry_after_seconds).toBeLessThanOrEqual(expected + 1);
  });

  it("lets exactly the limit through when 20 requests are sent at the same moment with a limit of 10", async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => take(a, "export", 10, 1000)));
    expect(answers.map((answer) => answer.error)).toEqual(Array(20).fill(null));
    expect(answers.filter((answer) => answer.data.allowed)).toHaveLength(10);
    expect(await counts(a)).toEqual([{ kind: "export", minute_count: 20, day_count: 20 }]);
  });

  it("counts each kind on its own", async () => {
    for (let n = 0; n < 2; n++) await take(a, "search", 1, 100);
    expect((await take(a, "search", 1, 100)).data.allowed).toBe(false);
    expect((await take(a, "capture", 1, 100)).data.allowed).toBe(true);
    expect((await take(a, "item", 1, 100)).data.allowed).toBe(true);
    expect((await take(a, "export", 1, 100)).data.allowed).toBe(true);
  });

  it("starts a new minute a minute after the first request of the last one, and a new day on the next UTC date", async () => {
    await take(a, "search", 1, 2);
    expect((await take(a, "search", 1, 2)).data.allowed).toBe(false);
    // The window moved back by more than a minute, as if the minute had passed.
    await sql`update private.request_counts set minute_start = now() - interval '61 seconds' where user_id = ${a.id} and kind = 'search'`;
    // The day's limit (2) is still reached: the refusal counted.
    expect((await take(a, "search", 1, 2)).data.allowed).toBe(false);
    await sql`update private.request_counts set minute_start = now() - interval '61 seconds', day = (now() at time zone 'utc')::date - 1 where user_id = ${a.id} and kind = 'search'`;
    expect((await take(a, "search", 1, 2)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect(await counts(a)).toEqual([{ kind: "search", minute_count: 1, day_count: 1 }]);
  });

  // One zone far east of UTC and one far west: at every hour of the UTC day,
  // at least one of them is on another date, so a count that followed the
  // session's zone is caught whenever the test runs.
  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("is not moved to another day by the session's time zone (%s)", async (zone) => {
    // The count's day is the UTC date of the clock, whatever the caller sets.
    const row = await sql.begin(async (tx) => {
      await tx`select set_config('timezone', ${zone}, true)`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: a.id, role: "authenticated" })}, true)`;
      await tx`set local role authenticated`;
      await tx`select public.take_request('search', 5, 5)`;
      await tx`reset role`;
      const [found] = await tx`select day::text as day, (now() at time zone 'utc')::date::text as utc from private.request_counts where user_id = ${a.id} and kind = 'search'`;
      return found as { day: string; utc: string };
    });
    expect(row.day).toBe(row.utc);
  });

  it("has one of those zones on another date than UTC at any hour, so the test above can fail", async () => {
    const dates = await sql.begin(async (tx) => {
      const out: string[] = [];
      for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        await tx`select set_config('timezone', ${zone}, true)`;
        const [found] = await tx`select current_date::text as local, (now() at time zone 'utc')::date::text as utc`;
        out.push(found.local === found.utc ? "same" : "other");
      }
      return out;
    });
    expect(dates).toContain("other");
  });

  it("counts one account's requests against that account only, and another account at its limit changes nothing", async () => {
    for (let n = 0; n < 3; n++) await take(a, "search", 2, 100);
    expect((await take(a, "search", 2, 100)).data.allowed).toBe(false);
    expect((await take(b, "search", 2, 100)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect(await counts(a)).toEqual([{ kind: "search", minute_count: 4, day_count: 4 }]);
    expect(await counts(b)).toEqual([{ kind: "search", minute_count: 1, day_count: 1 }]);
  });

  it("does not hold one account up while another account's count is busy", async () => {
    await take(a, "search", 1000, 1000);
    await take(b, "search", 1000, 1000);
    let aDone = false;
    let aCall: PromiseLike<unknown> = Promise.resolve();
    const timed = await sql.begin(async (tx) => {
      // A's row is locked, as by a request of A's that has not finished.
      await tx`select 1 from private.request_counts where user_id = ${a.id} and kind = 'search' for update`;
      aCall = take(a, "search", 1000, 1000).then(() => (aDone = true));
      const started = performance.now();
      const answer = await take(b, "search", 1000, 1000);
      const ms = performance.now() - started;
      // Give A's request time to finish if it could: it cannot while the row is held.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { answer: answer.data, ms, aDoneWhileHeld: aDone };
    });
    await aCall;
    expect(timed.answer).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect(timed.ms).toBeLessThan(1000);
    // Without this the test would pass if the lock held nothing up.
    expect(timed.aDoneWhileHeld).toBe(false);
    expect(aDone).toBe(true);
  });

  it("refuses a kind it does not know and limits outside 1 to 9,999,999, counting nothing", async () => {
    for (const [kind, perMinute, perDay] of [
      ["other", 5, 5],
      ["search", 0, 5],
      ["search", 5, 0],
      ["search", 10_000_000, 5],
      ["search", 5, -1],
    ] as const) {
      const { data, error } = await take(a, kind, perMinute, perDay);
      expect(error?.code, `${kind} ${perMinute}/${perDay}`).toBe("22023");
      expect(data).toBeNull();
    }
    expect(await counts(a)).toEqual([]);
  });

  it("cannot be called signed out or with the service key", async () => {
    const args = { p_kind: "search", p_per_minute: 5, p_per_day: 5 };
    expect((await anon.rpc("take_request", args)).error?.code).toBe("42501");
    expect((await admin.rpc("take_request", args)).error?.code).toBe("42501");
    expect(await counts(a)).toEqual([]);
  });
});

// Home's asks about its waiting rows (USE-336): their own kind, at the
// deployment's default of 6 a minute and 600 a day.
describe("take_request: the status kind (USE-336)", () => {
  it("counts the signed-in account's asks only: A's asks never change B's row", async () => {
    for (let n = 0; n < 3; n++) expect((await take(a, "status", 6, 600)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect((await take(b, "status", 6, 600)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect(await counts(a)).toEqual([{ kind: "status", minute_count: 3, day_count: 3 }]);
    expect(await counts(b)).toEqual([{ kind: "status", minute_count: 1, day_count: 1 }]);
  });

  it("refuses the 7th in a minute with a wait of at most 60 s, and leaves the item kind whole", async () => {
    const answers = [];
    for (let n = 0; n < 7; n++) answers.push((await take(a, "status", 6, 600)).data);
    expect(answers.slice(0, 6).every((answer) => answer.allowed)).toBe(true);
    expect(answers[6].allowed).toBe(false);
    expect(answers[6].retry_after_seconds).toBeGreaterThanOrEqual(1);
    expect(answers[6].retry_after_seconds).toBeLessThanOrEqual(60);
    expect((await take(a, "item", 120, 1000)).data.allowed).toBe(true);
    expect(await counts(a)).toEqual([
      { kind: "item", minute_count: 1, day_count: 1 },
      { kind: "status", minute_count: 7, day_count: 7 },
    ]);
  });

  it("refuses the day's 601st until the next UTC midnight", async () => {
    // The day's 600 already taken, in earlier minutes.
    await sql`insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
      values (${a.id}, 'status', now() - interval '5 minutes', 6, (now() at time zone 'utc')::date, 600)`;
    const refused = (await take(a, "status", 6, 600)).data;
    expect(refused.allowed).toBe(false);
    const expected = untilUtcMidnight();
    expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(expected - 5);
    expect(refused.retry_after_seconds).toBeLessThanOrEqual(expected + 1);
    // The 600th itself was let in: one fewer taken, and it goes through.
    await sql`update private.request_counts set day_count = 599, minute_count = 0 where user_id = ${a.id} and kind = 'status'`;
    expect((await take(a, "status", 6, 600)).data.allowed).toBe(true);
  });

  it("still refuses an unknown kind with 22023, and still refuses review through take_request", async () => {
    for (const kind of ["statuses", "Status", "review"]) {
      const { data, error } = await take(a, kind, 6, 600);
      expect(error?.code, kind).toBe("22023");
      expect(data).toBeNull();
    }
    expect(await counts(a)).toEqual([]);
  });
});

describe("the count's table and functions", () => {
  it("gives no API role and not the service role any privilege on request_counts, which has row-level security on", async () => {
    const [row] = await sql`
      select c.relrowsecurity as rls,
             has_table_privilege('anon', c.oid, 'select, insert, update, delete') as anon,
             has_table_privilege('authenticated', c.oid, 'select, insert, update, delete') as authenticated,
             has_table_privilege('service_role', c.oid, 'select, insert, update, delete') as service_role
        from pg_class c where c.oid = 'private.request_counts'::regclass`;
    expect({ ...row }).toEqual({ rls: true, anon: false, authenticated: false, service_role: false });
    // Not even reachable: the private schema is not served.
    const viaApi = await a.client.schema("private").from("request_counts").select("user_id");
    expect(viaApi.error).not.toBeNull();
    expect(viaApi.data).toBeNull();
  });

  it("holds a non-null user_id that goes with the account", async () => {
    const [row] = await sql`
      select a.attnotnull as not_null, (select confdeltype from pg_constraint where conrelid = 'private.request_counts'::regclass and contype = 'f') as on_delete
        from pg_attribute a where a.attrelid = 'private.request_counts'::regclass and a.attname = 'user_id'`;
    expect({ ...row }).toEqual({ not_null: true, on_delete: "c" });
  });

  it("lets only the service role count for a named account, and nobody but the database owner stop or restart one", async () => {
    const rows = await sql`
      select p.proname as name,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             p.prosecdef as definer
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('count_request', 'stop_account', 'restart_account')
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { name: "count_request", anon: false, authenticated: false, service_role: true, definer: true },
      { name: "restart_account", anon: false, authenticated: false, service_role: false, definer: false },
      { name: "stop_account", anon: false, authenticated: false, service_role: false, definer: false },
    ]);
    for (const client of [a.client, admin, anon]) {
      expect((await client.rpc("stop_account", { p_email: "anyone@example.test" })).error).not.toBeNull();
      expect((await client.schema("private").rpc("stop_account", { p_email: "anyone@example.test" })).error).not.toBeNull();
    }
  });
});

describe("verify_capture_token: a token's request is its owner's", () => {
  const verify = (token: string, perMinute = 2, perDay = 100) => admin.rpc("verify_capture_token", { p_token_hash: sha256(token), p_per_minute: perMinute, p_per_day: perDay });

  it("counts a capture of the token's owner, and nobody else's", async () => {
    expect((await verify(tokenA)).data).toEqual({ user_id: a.id, retry_after_seconds: 0 });
    expect(await counts(a)).toEqual([{ kind: "capture", minute_count: 1, day_count: 1 }]);
    expect(await counts(b)).toEqual([]);
  });

  it("shares one count among an account's tokens and its sessions, and says how long to wait past it", async () => {
    const second = await issue(a);
    await verify(tokenA);
    await take(a, "capture", 2, 100);
    const refused = (await verify(second)).data;
    expect(refused.user_id).toBe(a.id);
    expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(1);
    expect(refused.retry_after_seconds).toBeLessThanOrEqual(60);
    // B's token is not held back by A's count.
    expect((await verify(tokenB)).data).toEqual({ user_id: b.id, retry_after_seconds: 0 });
  });

  it("counts nothing for a hash that is no live token", async () => {
    expect((await admin.rpc("verify_capture_token", { p_token_hash: sha256(randomUUID()), p_per_minute: 2, p_per_day: 100 })).data).toEqual({ user_id: null, retry_after_seconds: null });
    expect(await counts(a)).toEqual([]);
  });
});

/** A request the way the app receives it: through the proxy, then the route handler. */
async function send(route: (request: NextRequest) => Promise<Response>, path: string, init: { method: string; user?: SessionUser; token?: string; body?: unknown }): Promise<Response> {
  const headers = new Headers({ host: HOST });
  if (init.body !== undefined) headers.set("content-type", "application/json");
  if (init.user) {
    headers.set("cookie", cookieHeader(init.user.jar));
    headers.set("origin", SITE);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("x-tuckaway-account", init.user.id);
  }
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  const request = new NextRequest(`${SITE}${path}`, { method: init.method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar(init.user?.jar, () => route(request), Object.fromEntries(headers));
}

const search = (user: SessionUser) => send(searchRoute, "/api/search", { method: "POST", user, body: { q: "anything" } });
const listItems = (user: SessionUser) => send(itemsRoute, "/api/items", { method: "GET", user });
const plan = (user: SessionUser) => send(exportRoute, "/api/export", { method: "GET", user });
const saveWithToken = (token: string) => send(captureRoute, "/api/capture", { method: "POST", token, body: { kind: "note", note: "limits test", id: randomUUID() } });
const saveWithSession = (user: SessionUser) => send(captureRoute, "/api/capture", { method: "POST", user, body: { kind: "note", note: "limits test", id: randomUUID() } });

async function expectSlowDown(response: Response, most: number) {
  expect(response.status).toBe(429);
  const wait = Number(response.headers.get("retry-after"));
  expect(wait).toBeGreaterThanOrEqual(1);
  expect(wait).toBeLessThanOrEqual(most);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual({ ...SLOW_DOWN, retryAfter: wait });
}

describe("the endpoints, with the deployment's settings", () => {
  it("answer search, the item list and the export plan past their limits with 429, and serve another account meanwhile", async () => {
    vi.stubEnv("REQUEST_LIMIT_SEARCH", "2/100");
    vi.stubEnv("REQUEST_LIMIT_ITEM", "1/100");
    vi.stubEnv("REQUEST_LIMIT_EXPORT", "1/100");
    expect((await search(a)).status).toBe(200);
    expect((await search(a)).status).toBe(200);
    await expectSlowDown(await search(a), 60);
    expect((await search(b)).status).toBe(200);

    expect((await listItems(a)).status).toBe(200);
    await expectSlowDown(await listItems(a), 60);
    expect((await listItems(b)).status).toBe(200);

    expect((await plan(a)).status).toBe(200);
    await expectSlowDown(await plan(a), 60);
    expect((await plan(b)).status).toBe(200);
  });

  it("say when it works again past the day's limit", async () => {
    vi.stubEnv("REQUEST_LIMIT_SEARCH", "100/1");
    expect((await search(a)).status).toBe(200);
    const refused = await search(a);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(60);
    await expectSlowDown(refused, 86_400);
  });

  it("save nothing for a capture past the limit, by token or by session, which share the account's count", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "2/100");
    const before = (await admin.from("items").select("id", { count: "exact", head: true }).eq("user_id", a.id)).count;
    expect((await saveWithToken(tokenA)).status).toBe(201);
    expect((await saveWithSession(a)).status).toBe(201);
    await expectSlowDown(await saveWithToken(tokenA), 60);
    await expectSlowDown(await saveWithSession(a), 60);
    expect((await admin.from("items").select("id", { count: "exact", head: true }).eq("user_id", a.id)).count).toBe((before ?? 0) + 2);
    // B's token saves while A waits.
    expect((await saveWithToken(tokenB)).status).toBe(201);
  });

  it("fail, counting nothing, when a setting is in the wrong form", async () => {
    vi.stubEnv("REQUEST_LIMIT_SEARCH", "twenty");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await search(a)).status).toBe(500);
    } finally {
      quiet.mockRestore();
    }
    expect(await counts(a)).toEqual([]);
  });
});

describe("stopping an account", () => {
  async function emailOf(user: { id: string }): Promise<string> {
    const found = await admin.auth.admin.getUserById(user.id);
    return found.data.user!.email!;
  }

  const sessionCount = async (user: { id: string }) => (await sql`select count(*)::int as n from auth.sessions where user_id = ${user.id}`)[0].n as number;
  const liveTokens = async (user: { id: string }) => (await sql`select id from public.capture_tokens where user_id = ${user.id} and revoked_at is null order by id`).map((row) => row.id as string);
  /** The owner verify_capture_token finds for a token, as the capture endpoint asks. */
  const ownerOf = async (token: string) => (await admin.rpc("verify_capture_token", { p_token_hash: sha256(token), p_per_minute: 100, p_per_day: 1000 })).data;

  async function signInCode(email: string) {
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const code = link.data.properties?.email_otp;
    const { createClient } = await import("@supabase/supabase-js");
    const client = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    return client.auth.verifyOtp({ email, token: code ?? "0000000000", type: "email" });
  }

  it("refuses the account's next request at once, its tokens and its sign-in, stops its waiting items, and leaves another account as it was", async () => {
    const stopped = await signIn(a);
    const other = await signIn(b);
    const pendingA = await admin.from("items").select("id").eq("user_id", a.id).eq("status", "pending");
    const pendingB = await admin.from("items").select("id").eq("user_id", b.id).eq("status", "pending");
    // Without these, the checks below would pass on accounts with nothing waiting.
    expect(pendingA.data?.length).toBeGreaterThan(0);
    expect(pendingB.data?.length).toBeGreaterThan(0);

    const live = await admin.from("capture_tokens").select("id").eq("user_id", a.id).is("revoked_at", null);
    expect(live.data?.length).toBeGreaterThan(0);
    const email = await emailOf(a);
    // As the owner runs it in the SQL Editor, written as the owner might type it.
    const [result] = await sql`select * from private.stop_account(${`  ${email.toUpperCase()} `})`;
    expect(result.sessions_ended).toBeGreaterThanOrEqual(2);
    expect(result.tokens_revoked).toBe(live.data!.length);
    expect((await admin.from("capture_tokens").select("id").eq("user_id", a.id).is("revoked_at", null)).data).toEqual([]);
    expect((await admin.from("capture_tokens").select("id").eq("user_id", b.id).is("revoked_at", null)).data?.length).toBeGreaterThan(0);

    // The next request is refused by the session check, before anything is
    // counted, as a stopped account's: its own answer first (USE-265), so the
    // app can show why.
    const asked = await take(stopped, "search", 100, 100);
    expect(asked.error?.code).toBe("account_stopped");
    expect((await search(stopped)).status).toBe(401);
    expect((await saveWithToken(tokenA)).status).toBe(401);
    expect(await counts(a)).toEqual([]);
    // Signing in again is refused by the sign-in service.
    const again = await signInCode(email);
    expect(again.error?.code).toBe("user_banned");
    // Its waiting items stop, and its "Don't analyze new items" is on.
    const items = await admin.from("items").select("status, skip_ai").in("id", pendingA.data!.map((row) => row.id));
    expect(items.data?.every((row) => row.status === "ready" && row.skip_ai === true)).toBe(true);
    expect((await admin.from("user_settings").select("skip_ai_by_default").eq("user_id", a.id).single()).data).toEqual({ skip_ai_by_default: true });

    // B: signed in, saving with its token, and its items still waiting.
    expect((await take(other, "search", 100, 100)).data).toEqual({ allowed: true, retry_after_seconds: 0 });
    expect((await search(other)).status).toBe(200);
    expect((await saveWithToken(tokenB)).status).toBe(201);
    const stillB = await admin.from("items").select("status").in("id", pendingB.data!.map((row) => row.id));
    expect(stillB.data?.every((row) => row.status === "pending")).toBe(true);

    // Restarting lets it sign in again with a new code. Its tokens stay
    // revoked, and the setting stays on until its owner turns it off. What a
    // restart ends is the next test's (USE-265).
    await sql`select private.restart_account(${email})`;
    expect((await signInCode(email)).error).toBeNull();
    expect((await saveWithToken(tokenA)).status).toBe(401);
    expect((await admin.from("user_settings").select("skip_ai_by_default").eq("user_id", a.id).single()).data).toEqual({ skip_ai_by_default: true });
    // A can be signed in again for the tests after this one.
    a = await signIn(a);
  });

  // USE-265, decision 226: a restart starts a stopped account afresh. The
  // stop is set directly here, without ending the account's sessions or
  // revoking its tokens, so the restart is seen to end and revoke them, as in
  // tests/db/sessions.test.ts, "a stopped account".
  it("a restart ends every session and revokes every capture token the account has, and it signs in again with a new code and makes new tokens", async () => {
    const user = await createUserWithData("restart");
    try {
      await parkQueuedJobs(user);
      const kept = await signIn(user);
      const early = await issue(kept);
      // Positive case first: before the stop, the session reaches its data and the token saves.
      expect((await search(kept)).status).toBe(200);
      expect((await saveWithToken(early)).status).toBe(201);
      const theirs = { sessions: await sessionCount(b), tokens: await liveTokens(b) };

      await sql`update auth.users set banned_until = now() + interval '100 years' where id = ${user.id}`;
      // A token added straight to the table while it is stopped, as the database's owner can.
      const late = generateToken();
      await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${sha256(late)}, 'tablet')`;
      expect(await sessionCount(user)).toBeGreaterThan(0);
      // The seeded token, the early one and the late one.
      expect((await liveTokens(user)).length).toBeGreaterThanOrEqual(3);

      await sql`select private.restart_account(${await emailOf(user)})`;

      // Nothing it had before the restart works again.
      expect(await sessionCount(user)).toBe(0);
      expect(await liveTokens(user)).toEqual([]);
      expect((await sql`select banned_until from auth.users where id = ${user.id}`)[0].banned_until).toBeNull();
      expect((await take(kept, "search", 100, 100)).error?.code).toBe("session_ended");
      expect((await search(kept)).status).toBe(401);
      for (const token of [early, late]) {
        expect(await ownerOf(token)).toEqual({ user_id: null, retry_after_seconds: null });
        expect((await saveWithToken(token)).status).toBe(401);
      }
      // It starts again: a new code, its data, and a new token that saves.
      const again = await signIn(user);
      expect((await search(again)).status).toBe(200);
      const fresh = await issue(again);
      expect((await saveWithToken(fresh)).status).toBe(201);
      // The other account is untouched.
      expect({ sessions: await sessionCount(b), tokens: await liveTokens(b) }).toEqual(theirs);
      expect((await saveWithToken(tokenB)).status).toBe(201);
    } finally {
      await sql`update auth.users set banned_until = null where id = ${user.id}`;
      await deleteUser(user);
    }
  });

  it("a restart of an account that isn't stopped changes nothing: its sessions and tokens stay", async () => {
    const running = await signIn(b);
    const email = await emailOf(b);
    const before = { sessions: await sessionCount(b), tokens: await liveTokens(b) };
    expect(before.sessions).toBeGreaterThan(0);
    expect(before.tokens.length).toBeGreaterThan(0);

    await sql`select private.restart_account(${email})`;
    expect({ sessions: await sessionCount(b), tokens: await liveTokens(b) }).toEqual(before);
    expect((await search(running)).status).toBe(200);
    expect((await saveWithToken(tokenB)).status).toBe(201);

    // A ban that has run out is no stop: it is cleared, as before, and nothing else changes.
    await sql`update auth.users set banned_until = now() - interval '1 minute' where id = ${b.id}`;
    await sql`select private.restart_account(${email})`;
    expect((await sql`select banned_until from auth.users where id = ${b.id}`)[0].banned_until).toBeNull();
    expect({ sessions: await sessionCount(b), tokens: await liveTokens(b) }).toEqual(before);
    expect((await search(running)).status).toBe(200);
  });

  it("names no account for an address that has none", async () => {
    await expect(sql`select * from private.stop_account(${`nobody-${randomUUID()}@example.test`})`).rejects.toMatchObject({ code: "P0002" });
    await expect(sql`select private.restart_account(${`nobody-${randomUUID()}@example.test`})`).rejects.toMatchObject({ code: "P0002" });
  });
});
