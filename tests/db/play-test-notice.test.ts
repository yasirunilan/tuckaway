import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { clientWithJar, PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";
import { totp } from "./totp";

// The record that the invitation to the Play test is closed (USE-174,
// threats 254 and 255): a column of each account's settings row, written
// only by POST /api/play-test-notice/close with the session's own client,
// and read by home in a query of its own. The real route, home's real
// loader and the real database rules, with real code sign-ins. User A is the
// attacker in the cross-account tests; user B is the victim, or the other
// way round where it says so.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { POST: closeRoute } = await import("@/app/api/play-test-notice/close/route");
const { loadFirstPage } = await import("@/lib/items/deps");
const second = await import("@/lib/auth/second-step");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

// Made up: no real package, test or group.
const PACKAGE = "com.example.tuckaway";
const FINGERPRINT = Array.from({ length: 32 }, (_, n) => (n * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
const LINKS = { optIn: `https://play.google.com/apps/testing/${PACKAGE}`, group: "https://groups.google.com/g/tuckaway-testers" };
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const COMPUTER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function linksOn() {
  vi.stubEnv("ANDROID_APP_PACKAGE", PACKAGE);
  vi.stubEnv("ANDROID_APP_SHA256", FINGERPRINT);
  vi.stubEnv("PLAY_TEST_OPT_IN_URL", LINKS.optIn);
  vi.stubEnv("PLAY_TEST_GROUP_URL", LINKS.group);
}

let a: SessionUser;
let b: SessionUser;

type Stored = { user_id: string; skip_ai_by_default: boolean; play_test_notice_closed: boolean };

/** What the database holds, read past row-level security. */
async function stored(user: TestUser): Promise<Stored[]> {
  return [...(await sql`select user_id, skip_ai_by_default, play_test_notice_closed from public.user_settings where user_id = ${user.id}`)] as never;
}

/** POST /api/play-test-notice/close as one of the app's own pages sends it: the session's cookies, the app's origin, and the page's account. */
async function close(session: SessionUser, page: string = session.id): Promise<{ status: number; body: unknown }> {
  const request = new Request("http://localhost:3000/api/play-test-notice/close", { method: "POST", headers: { ...PAGE_HEADERS, "x-tuckaway-account": page } });
  const response = await withJar(session.jar, () => closeRoute(request));
  return { status: response.status, body: await response.json() };
}

/** Home's first page, as the server draws it for this session and device. */
const home = (session: SessionUser, userAgent = ANDROID) => withJar(session.jar, () => loadFirstPage(), { ...PAGE_HEADERS, "user-agent": userAgent });

async function cleanUp(user: TestUser | undefined) {
  if (!user) return;
  // Deleting an item removes its job with it, so no queued work is left behind.
  await sql`delete from public.items where user_id = ${user.id} and id not in (${user.itemId}, ${user.imageItemId})`;
  await sql`delete from public.user_settings where user_id = ${user.id}`;
}

beforeAll(async () => {
  const [alice, bob] = await Promise.all([createUserWithData("play-test-alice"), createUserWithData("play-test-bob")]);
  await parkQueuedJobs(alice, bob);
  [a, b] = await Promise.all([signIn(alice), signIn(bob)]);
});

beforeEach(() => linksOn());

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all([cleanUp(a), cleanUp(b)]);
});

afterAll(async () => {
  await Promise.all([cleanUp(a), cleanUp(b)]);
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("the record itself", () => {
  it("is not closed with no row; the route closes it for the caller, and home stops drawing the invitation for that account only", async () => {
    // Positive case first: both are invited, so what follows the close is about the record.
    expect((await home(a)).playTest).toEqual(LINKS);
    expect((await home(b)).playTest).toEqual(LINKS);
    expect(await close(a)).toEqual({ status: 200, body: { closed: true } });
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    expect((await home(a)).playTest).toBeNull();
    expect((await home(b)).playTest).toEqual(LINKS);
    expect(await stored(b)).toEqual([]);
    // Closing again changes nothing and is still answered as closed.
    expect(await close(a)).toEqual({ status: 200, body: { closed: true } });
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
  });

  it("is drawn only for Android and while the invitation is on, and the rest of home is the same either way", async () => {
    const android = await home(b);
    expect(android.playTest).toEqual(LINKS);
    const computer = await home(b, COMPUTER);
    expect(computer.playTest).toBeNull();
    expect(computer.page).toEqual(android.page);
    expect(computer.skipAi).toEqual(android.skipAi);
    vi.stubEnv("PLAY_TEST_OPT_IN_URL", "");
    expect((await home(b)).playTest).toBeNull();
  });
});

describe("cross-account: a second user cannot read or change the record", () => {
  it("B reads only B's own row, never A's", async () => {
    await close(a);
    // Positive case: A reads A's record, so the empty answers below are about rights.
    expect((await a.client.from("user_settings").select("user_id, play_test_notice_closed")).data).toEqual([{ user_id: a.id, play_test_notice_closed: true }]);
    expect((await b.client.from("user_settings").select("user_id, play_test_notice_closed")).data).toEqual([]);
    expect((await b.client.from("user_settings").select("play_test_notice_closed").eq("user_id", a.id)).data).toEqual([]);
    await close(b);
    expect((await b.client.from("user_settings").select("user_id, play_test_notice_closed")).data).toEqual([{ user_id: b.id, play_test_notice_closed: true }]);
  });

  it("B's update naming A changes nothing, either way; an update without a filter changes only B's row", async () => {
    // A's "not closed" stays not closed.
    const own = await a.client.from("user_settings").upsert({ play_test_notice_closed: false }, { onConflict: "user_id" }).select("user_id");
    expect(own.data).toEqual([{ user_id: a.id }]);
    const closing = await b.client.from("user_settings").update({ play_test_notice_closed: true }).eq("user_id", a.id).select("user_id");
    expect(closing).toMatchObject({ error: null, data: [] });
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: false }]);
    // A's "closed" stays closed.
    await close(a);
    const opening = await b.client.from("user_settings").update({ play_test_notice_closed: false }).eq("user_id", a.id).select("user_id");
    expect(opening).toMatchObject({ error: null, data: [] });
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    // Every row B may change is B's own.
    await b.client.from("user_settings").upsert({ play_test_notice_closed: true }, { onConflict: "user_id" });
    const all = await b.client.from("user_settings").update({ play_test_notice_closed: false }).neq("user_id", randomUUID()).select("user_id");
    expect(all.data).toEqual([{ user_id: b.id }]);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    expect(await stored(b)).toEqual([{ user_id: b.id, skip_ai_by_default: false, play_test_notice_closed: false }]);
  });

  it("B cannot name an owner: an insert or upsert with A's id is refused, and B's own upsert writes only B's row", async () => {
    const named = await b.client.from("user_settings").insert({ user_id: a.id, play_test_notice_closed: true });
    expect(named.error?.code).toBe("42501");
    const upsertNamed = await b.client.from("user_settings").upsert({ user_id: a.id, play_test_notice_closed: true }, { onConflict: "user_id" });
    expect(upsertNamed.error?.code).toBe("42501");
    expect(await stored(a)).toEqual([]);
    const own = await b.client.from("user_settings").upsert({ play_test_notice_closed: true }, { onConflict: "user_id" }).select("user_id, play_test_notice_closed");
    expect(own.data).toEqual([{ user_id: b.id, play_test_notice_closed: true }]);
    expect(await stored(a)).toEqual([]);
  });

  it("B cannot write who owns the row, or when it was made or last changed, together with the record", async () => {
    await b.client.from("user_settings").upsert({ play_test_notice_closed: false }, { onConflict: "user_id" });
    for (const change of [{ user_id: a.id }, { created_at: "2000-01-01T00:00:00Z" }, { updated_at: "2000-01-01T00:00:00Z" }]) {
      const { error } = await b.client
        .from("user_settings")
        .update({ play_test_notice_closed: true, ...change })
        .eq("user_id", b.id);
      expect(error?.code, JSON.stringify(change)).toBe("42501");
    }
    expect(await stored(b)).toEqual([{ user_id: b.id, skip_ai_by_default: false, play_test_notice_closed: false }]);
    // Positive case: the record alone goes through, and nothing of A's appears.
    expect((await b.client.from("user_settings").update({ play_test_notice_closed: true }).eq("user_id", b.id).select("user_id")).data).toEqual([{ user_id: b.id }]);
    expect(await stored(a)).toEqual([]);
  });

  it("the route, called with B's session for A's page, answers account_changed and writes nothing; for B's own page it closes only B's", async () => {
    expect(await close(b, a.id)).toEqual({ status: 409, body: { error: "account_changed", message: expect.any(String) } });
    expect(await stored(a)).toEqual([]);
    expect(await stored(b)).toEqual([]);
    expect(await close(b)).toEqual({ status: 200, body: { closed: true } });
    expect(await stored(b)).toEqual([{ user_id: b.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    expect(await stored(a)).toEqual([]);
    expect((await home(a)).playTest).toEqual(LINKS);
  });

  it("the route writes nothing while the invitation is off", async () => {
    vi.stubEnv("PLAY_TEST_OPT_IN_URL", "");
    expect(await close(a)).toEqual({ status: 404, body: { error: "not_found", message: expect.any(String) } });
    expect(await stored(a)).toEqual([]);
  });
});

describe('"Don\'t analyze new items" is not changed by a close', () => {
  it("setting off, with an item waiting and its job queued: the setting stays off, the item waits and the job stays queued", async () => {
    await a.client.from("user_settings").upsert({ skip_ai_by_default: false }, { onConflict: "user_id" });
    const waiting = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE }).select("id, status").single();
    expect(waiting.data?.status).toBe("pending");
    await parkQueuedJobs(a);
    const state = async () => {
      const [item] = await sql`select status, skip_ai from public.items where id = ${waiting.data!.id}`;
      const jobs = await sql`select status from public.jobs where item_id = ${waiting.data!.id}`;
      return { item: { ...item }, jobs: jobs.map((job) => job.status) };
    };
    expect(await state()).toEqual({ item: { status: "pending", skip_ai: false }, jobs: ["queued"] });
    expect((await close(a)).status).toBe(200);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    expect(await state()).toEqual({ item: { status: "pending", skip_ai: false }, jobs: ["queued"] });
  });

  it("setting on: it stays on", async () => {
    await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    expect((await close(a)).status).toBe(200);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: true, play_test_notice_closed: true }]);
  });

  it("no row: the close makes the row with the setting off, as no row meant", async () => {
    expect(await stored(a)).toEqual([]);
    expect((await close(a)).status).toBe(200);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
    expect((await home(a)).skipAi).toMatchObject({ skipAiByDefault: false });
  });
});

describe("a session that has given only the email code, on an account with an authenticator app", () => {
  let c: SessionUser | undefined;

  afterAll(async () => {
    await cleanUp(c);
    await deleteUser(c);
  });

  it("can neither read nor write the record, through the route or the Data API, while the complete session can", async () => {
    const user = await createUserWithData("play-test-carol");
    await parkQueuedJobs(user);
    c = await signIn(user);
    const started = await withJar(c.jar, () => second.startSecondStep(user.id));
    if (!started.ok) throw new Error(`start: ${started.error}`);
    const confirmed = await withJar(c.jar, () => second.confirmSecondStep(user.id, started.factorId, totp(started.key)));
    if (!confirmed.ok) throw new Error(`confirm: ${confirmed.error}`);

    // Positive case: the complete session closes it and reads it.
    expect(await close(c)).toEqual({ status: 200, body: { closed: true } });
    expect((await clientWithJar(c.jar).from("user_settings").select("play_test_notice_closed")).data).toEqual([{ play_test_notice_closed: true }]);

    const half = await signIn(user);
    const client = clientWithJar(half.jar);
    const read = await client.from("user_settings").select("play_test_notice_closed");
    expect({ code: read.error?.code, data: read.data }).toEqual({ code: "second_factor_required", data: null });
    const update = await client.from("user_settings").update({ play_test_notice_closed: false }).eq("user_id", user.id);
    expect(update.error?.code).toBe("second_factor_required");
    const upsert = await client.from("user_settings").upsert({ play_test_notice_closed: false }, { onConflict: "user_id" });
    expect(upsert.error?.code).toBe("second_factor_required");
    expect((await close(half)).status).toBe(401);
    expect(await stored(user)).toEqual([{ user_id: user.id, skip_ai_by_default: false, play_test_notice_closed: true }]);
  });
});
