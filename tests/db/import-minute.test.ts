import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { DEFAULT_REQUEST_LIMITS, importCaptureLimit, type RequestLimit } from "@/lib/limits/requests";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG, signInWithCode } from "./helpers";

// An import leaves room in each minute (USE-194, decision 203, threat 281).
// The app counts a session's capture request marked as the import's with four
// fifths of the minute, and every other capture request with all of it, on
// the account's one `capture` count. So the import is turned away once the
// minute holds 48 capture requests, however they were sent, and other saves
// keep the rest. The day is not shared out. Cases 6 to 9 call `take_request`
// with the numbers the app passes; cases 10 and 11 go through the endpoints.
// Every test runs as two accounts: what A does never counts for B.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// For the capture token's lookup, one of the two places outside the worker that use it.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { POST: createImportRoute } = await import("@/app/api/imports/route");
const { createToken } = await import("@/lib/tokens/manage");

const sql = postgres(local.dbUrl, { max: 4, onnotice: () => {} });

/** The numbers the app passes at the default setting: an import's request, and any other. */
const IMPORT = importCaptureLimit(DEFAULT_REQUEST_LIMITS.capture);
const WHOLE = DEFAULT_REQUEST_LIMITS.capture;
const MARK = { "x-tuckaway-import": "1" };
const SLOW_DOWN = { error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After." };

let a: SessionUser;
let b: SessionUser;
/** A second session of A's, as on another device. */
let aElsewhere: SupabaseClient;
const tokens = new Map<string, string>();

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("minute-a"), createUserWithData("minute-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  await parkQueuedJobs(a, b);
  const email = (await admin.auth.admin.getUserById(a.id)).data.user?.email;
  if (!email) throw new Error("A has no email");
  aElsewhere = await signInWithCode(email);
  for (const user of [a, b]) {
    const issued = await withJar(user.jar, () => createToken(user.id, "minute"));
    if (!issued.ok) throw new Error(`token: ${issued.error}`);
    tokens.set(user.id, issued.token);
  }
});

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id in (${a.id}, ${b.id})`;
  // The day's new items (USE-102) and the import's part of them (USE-189) are other limits: kept out of the way.
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

type Answer = { allowed: boolean; retry_after_seconds: number };

/** One capture count with `client`, a session of the account's own, with the numbers `limit`. */
async function take(client: SupabaseClient, limit: RequestLimit): Promise<Answer> {
  const { data, error } = await client.rpc("take_request", { p_kind: "capture", p_per_minute: limit.perMinute, p_per_day: limit.perDay });
  if (error) throw new Error(`take_request: ${error.message}`);
  return data as Answer;
}

type Row = { minute_start: Date; minute_count: number; day_count: number };

async function row(user: { id: string }): Promise<Row | undefined> {
  const [found] = await sql<Row[]>`select minute_start, minute_count, day_count from private.request_counts where user_id = ${user.id} and kind = 'capture'`;
  return found ? { ...found } : undefined;
}

const minuteCount = async (user: { id: string }) => (await row(user))?.minute_count ?? 0;

/** A lane of an import page: counts one after another until its first refusal. How many were let in. */
async function lane(client: SupabaseClient): Promise<number> {
  for (let allowed = 0; ; allowed++) {
    if (!(await take(client, IMPORT)).allowed) return allowed;
  }
}

/** Sends `n` counts with `limit`, one after another: how many were let in. */
async function counts(client: SupabaseClient, limit: RequestLimit, n: number): Promise<number> {
  let allowed = 0;
  for (let sent = 0; sent < n; sent++) if ((await take(client, limit)).allowed) allowed += 1;
  return allowed;
}

/** The seconds from now to the next UTC midnight, give or take the request's own time: the day's wait. */
function untilUtcMidnight(): number {
  const now = new Date();
  return Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);
}

function expectMinuteWait(answer: Answer) {
  expect(answer.allowed).toBe(false);
  expect(answer.retry_after_seconds).toBeGreaterThanOrEqual(1);
  expect(answer.retry_after_seconds).toBeLessThanOrEqual(60);
}

describe("the numbers", () => {
  it("are 48 a minute and 300 a day for an import's request, and 60 and 300 for any other, at the default setting", () => {
    expect(IMPORT).toEqual({ perMinute: 48, perDay: 300 });
    expect(WHOLE).toEqual({ perMinute: 60, perDay: 300 });
  });
});

describe("take_request with the import's part and the whole minute", () => {
  it("lets 48 import counts in and refuses the 49th, counted; then exactly 11 other counts, and the 12th waits for the same minute", async () => {
    expect(await counts(a.client, IMPORT, 48)).toBe(48);
    const refused = await take(a.client, IMPORT);
    expectMinuteWait(refused);
    const before = await row(a);
    expect(before).toMatchObject({ minute_count: 49, day_count: 49 });

    expect(await counts(a.client, WHOLE, 11)).toBe(11);
    const other = await take(a.client, WHOLE);
    expectMinuteWait(other);
    expect(other.retry_after_seconds).toBeLessThanOrEqual(refused.retry_after_seconds);
    const after = await row(a);
    expect(after).toMatchObject({ minute_count: 61, day_count: 61 });
    expect(after?.minute_start).toEqual(before?.minute_start);
  });

  it("shares the 48 between two import pages on two sessions, two lanes each, started together: exactly 48 in, 52 counted, then 8 places for other saves", async () => {
    const allowed = await Promise.all([lane(a.client), lane(a.client), lane(aElsewhere), lane(aElsewhere)]);
    expect(allowed.reduce((sum, n) => sum + n, 0)).toBe(48);
    expect(await minuteCount(a)).toBe(52);
    expect(await counts(a.client, WHOLE, 10)).toBe(8);
  });

  it("never turns away another save sent at the same moment as an import while the minute has room", async () => {
    const sends = Array.from({ length: 60 }, (_, n) => (n % 2 === 0 ? { import: true, answer: take(a.client, IMPORT) } : { import: false, answer: take(a.client, WHOLE) }));
    const answers = await Promise.all(sends.map(async (send) => ({ import: send.import, answer: await send.answer })));
    const others = answers.filter((sent) => !sent.import);
    const imports = answers.filter((sent) => sent.import);
    expect(others.filter((sent) => sent.answer.allowed)).toHaveLength(30);
    const importsIn = imports.filter((sent) => sent.answer.allowed).length;
    expect(importsIn).toBeGreaterThanOrEqual(18);
    expect(importsIn).toBeLessThanOrEqual(30);
    expect(await minuteCount(a)).toBe(60);
  });

  it("counts B's apart: B's 48 import counts and 12 other counts go in while A is at 52, and A keeps its 8", async () => {
    await Promise.all([lane(a.client), lane(a.client), lane(aElsewhere), lane(aElsewhere)]);
    const before = await row(a);
    expect(before?.minute_count).toBe(52);
    expect(await counts(b.client, IMPORT, 48)).toBe(48);
    expect(await counts(b.client, WHOLE, 12)).toBe(12);
    expect(await minuteCount(b)).toBe(60);
    expect(await row(a)).toEqual(before);
    expect(await counts(a.client, WHOLE, 10)).toBe(8);
  });

  it("does not share out the day, or raise it: at 100/5 an import's counts get 80/5 and stop at the day's 5, as other counts do", async () => {
    const importDay = importCaptureLimit({ perMinute: 100, perDay: 5 });
    expect(importDay).toEqual({ perMinute: 80, perDay: 5 });
    expect(await counts(a.client, importDay, 5)).toBe(5);
    const expected = untilUtcMidnight();
    const refused = await take(a.client, importDay);
    expect(refused.allowed).toBe(false);
    expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(expected - 5);
    expect(refused.retry_after_seconds).toBeLessThanOrEqual(expected);
    const other = await take(a.client, { perMinute: 100, perDay: 5 });
    expect(other.allowed).toBe(false);
    expect(other.retry_after_seconds).toBeGreaterThanOrEqual(expected - 5);
    expect(other.retry_after_seconds).toBeLessThanOrEqual(expected);
  });
});

/** A request from one of the app's pages, signed in as `user`, with `extra` headers. */
function pageRequest(path: string, user: SessionUser, init: { body: BodyInit; type: string }, extra: Record<string, string> = {}): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": init.type, "x-tuckaway-account": user.id, ...extra },
    body: init.body,
  });
}

const json = (body: unknown) => ({ body: JSON.stringify(body), type: "application/json" });

/** An image's bytes to the upload route, as the import and the add sheet send them. */
const upload = (user: SessionUser, id: string, extra: Record<string, string> = {}) =>
  withJar(user.jar, () => uploadRoute(pageRequest(`/api/capture/upload?id=${id}`, user, { body: new Uint8Array(PNG), type: "image/png" }, extra)));

/** The image's save; with `importId`, as the import's. */
const confirm = (user: SessionUser, id: string, importId: string | null, extra: Record<string, string> = {}) =>
  withJar(user.jar, () => captureRoute(pageRequest("/api/capture", user, json({ kind: "image", id, contentType: "image/png", ...(importId ? { importId } : {}) }), extra)));

const note = (user: SessionUser, extra: Record<string, string> = {}) => withJar(user.jar, () => captureRoute(pageRequest("/api/capture", user, json({ kind: "note", note: "minute test", id: randomUUID() }), extra)));

/** A save with the account's capture token, as a Shortcut sends it: no cookie and no Origin. */
function tokenSave(user: SessionUser, body: Record<string, unknown>, extra: Record<string, string> = {}): Promise<Response> {
  return captureRoute(
    new Request("http://localhost:3000/api/capture", {
      method: "POST",
      headers: { host: "localhost:3000", "content-type": "application/json", authorization: `Bearer ${tokens.get(user.id)}`, ...extra },
      body: JSON.stringify({ id: randomUUID(), ...body }),
    }),
  );
}

async function newImport(user: SessionUser): Promise<string> {
  const id = randomUUID();
  const response = await withJar(user.jar, () => createImportRoute(pageRequest("/api/imports", user, json({ id, skipAi: true }))));
  expect(response.status).toBe(201);
  return id;
}

const fileExists = async (user: { id: string }, id: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${`${user.id}/${id}.png`}`).length === 1;
const itemExists = async (id: string) => (await sql`select 1 from public.items where id = ${id}`).length === 1;

async function expectSlowDown(response: Response) {
  expect(response.status).toBe(429);
  const wait = Number(response.headers.get("retry-after"));
  expect(wait).toBeGreaterThanOrEqual(1);
  expect(wait).toBeLessThanOrEqual(60);
  expect(await response.json()).toEqual({ ...SLOW_DOWN, retryAfter: wait });
}

describe("the capture endpoints, with REQUEST_LIMIT_CAPTURE=30/300 (the import's part is 24)", () => {
  it("turn an import away at its 25th request, while the same account's note, token saves and an image from the add sheet go in that minute, and B's saves meanwhile", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "30/300");
    const importA = await newImport(a);
    const importB = await newImport(b);
    expect(await minuteCount(a)).toBe(0);

    // The import's images, one at a time: 12 go in, 24 requests.
    for (let image = 0; image < 12; image++) {
      const id = randomUUID();
      expect((await upload(a, id, MARK)).status).toBe(201);
      expect((await confirm(a, id, importA, MARK)).status).toBe(201);
    }
    const turnedAway = randomUUID();
    await expectSlowDown(await upload(a, turnedAway, MARK));
    expect(await fileExists(a, turnedAway)).toBe(false);
    expect(await itemExists(turnedAway)).toBe(false);
    expect(await minuteCount(a)).toBe(25);

    // The rest of the minute is open to everything else.
    expect((await note(a)).status).toBe(201);
    // A token's request is counted at its lookup with the whole minute, marked or not.
    expect((await tokenSave(a, { kind: "link", url: "https://example.com/minute" }, MARK)).status).toBe(201);
    expect((await tokenSave(a, { kind: "note", note: "from a shortcut" })).status).toBe(201);
    const shared = randomUUID();
    expect((await upload(a, shared)).status).toBe(201);
    expect((await confirm(a, shared, null)).status).toBe(201);
    expect(await minuteCount(a)).toBe(30);
    await expectSlowDown(await note(a));

    // B counts on its own.
    const imageB = randomUUID();
    expect((await upload(b, imageB, MARK)).status).toBe(201);
    expect((await confirm(b, imageB, importB, MARK)).status).toBe(201);
    expect((await note(b)).status).toBe(201);
    expect(await minuteCount(b)).toBe(3);
  });

  it("count an import from a page loaded before the change, with no mark, with the whole minute: all 30 requests of 15 images go in, and the 31st is turned away", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "30/300");
    const importA = await newImport(a);
    for (let image = 0; image < 15; image++) {
      const id = randomUUID();
      expect((await upload(a, id)).status).toBe(201);
      expect((await confirm(a, id, importA)).status).toBe(201);
    }
    expect(await minuteCount(a)).toBe(30);
    await expectSlowDown(await upload(a, randomUUID()));
  });
});
