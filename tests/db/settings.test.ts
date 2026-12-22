import { createHash, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { microsOf, rankOf } from "@/lib/settings/version";

import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { SEALED_SHAPE, tokenSaveArgs } from "./queue-helpers";

// "Don't analyze new items" (USE-25): the owner's setting, the server
// functions that change it, and the rule the database applies to every save.
// The real route handlers and server functions, with real sessions and real
// capture tokens, against the local database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { createToken } = await import("@/lib/tokens/manage");
const { getSkipAiByDefault, setSkipAiByDefault } = await import("@/lib/settings/manage");
const { loadSettings } = await import("@/lib/tokens/settings");
const { loadFirstPage } = await import("@/lib/items/deps");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;

// User A is the attacker in the cross-account tests. User B is the victim.
let a: SessionUser;
let b: SessionUser;
let tokenA: string;
let tokenB: string;

async function issue(user: SessionUser): Promise<string> {
  const result = await withJar(user.jar, () => createToken(user.id, "settings test phone"));
  if (!result.ok) throw new Error(`issue: ${result.error}`);
  return result.token;
}

/** Change the setting the way the settings page does: the server function, as the signed-in owner. */
async function setting(user: SessionUser, value: boolean) {
  const result = await withJar(user.jar, () => setSkipAiByDefault(user.id, value));
  if (!result.ok || result.value !== value) throw new Error(`setting: ${JSON.stringify(result)}`);
}

/** What the database holds, read past row-level security. */
async function stored(user: TestUser): Promise<{ user_id: string; skip_ai_by_default: boolean }[]> {
  return [...(await sql`select user_id, skip_ai_by_default from public.user_settings where user_id = ${user.id}`)] as never;
}

/** One save through the proxy and the capture route: with a session (cookie and the app's Origin) or a token. */
async function capture(body: Record<string, unknown>, as: { session: SessionUser } | { token: string }): Promise<Response> {
  const headers = new Headers({ host: HOST, "content-type": "application/json" });
  if ("session" in as) {
    headers.set("cookie", cookieHeader(as.session.jar));
    headers.set("origin", SITE);
  } else {
    headers.set("authorization", `Bearer ${as.token}`);
  }
  const request = new NextRequest(`${SITE}/api/capture`, { method: "POST", headers, body: JSON.stringify(body) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const response = await withJar("session" in as ? as.session.jar : undefined, () => captureRoute(request));
  // A capture that is analyzed queues a job. Nothing here runs a worker.
  await parkQueuedJobs(a, b);
  return response;
}

type Saved = { status: string; skip_ai: boolean; user_id: string; jobs: number };

async function item(id: string): Promise<Saved> {
  const [row] = await sql`
    select i.status, i.skip_ai, i.user_id::text, (select count(*)::int from public.jobs j where j.item_id = i.id) as jobs
      from public.items i where i.id = ${id}`;
  if (!row) throw new Error("no such item");
  return { status: row.status, skip_ai: row.skip_ai, user_id: row.user_id, jobs: row.jobs };
}

/** Save a note and return how it was stored, and the reply. */
async function save(as: { session: SessionUser } | { token: string }, skipAi?: boolean): Promise<{ saved: Saved; reply: string }> {
  const id = randomUUID();
  const body: Record<string, unknown> = { kind: "note", note: "settings test note", id };
  if (skipAi !== undefined) body.skipAi = skipAi;
  const response = await capture(body, as);
  return { saved: await item(id), reply: `${response.status} ${await response.text()}`.replace(id, "<id>") };
}

const QUIET = { status: "ready", skip_ai: true, jobs: 0 };
const ANALYZED = { status: "pending", skip_ai: false, jobs: 1 };

async function cleanUp(user: SessionUser | undefined) {
  if (!user) return;
  // Deleting an item removes its job with it, so no queued work is left behind.
  await sql`delete from public.items where user_id = ${user.id} and id not in (${user.itemId}, ${user.imageItemId})`;
  await sql`delete from public.user_settings where user_id = ${user.id}`;
}

beforeAll(async () => {
  const [alice, bob] = await Promise.all([createUserWithData("settings-alice"), createUserWithData("settings-bob")]);
  await parkQueuedJobs(alice, bob);
  [a, b] = await Promise.all([signIn(alice), signIn(bob)]);
  [tokenA, tokenB] = await Promise.all([issue(a), issue(b)]);
});

afterEach(async () => {
  await Promise.all([cleanUp(a), cleanUp(b)]);
});

afterAll(async () => {
  await Promise.all([cleanUp(a), cleanUp(b)]);
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("the setting itself", () => {
  it("is off with no row, and the server function turns it on and off for the caller", async () => {
    expect(await withJar(a.jar, () => getSkipAiByDefault(a.id))).toEqual({ ok: true, value: false, updatedAt: null });
    await setting(a, true);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: true }]);
    expect(await withJar(a.jar, () => getSkipAiByDefault(a.id))).toMatchObject({ ok: true, value: true });
    await setting(a, false);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false }]);
  });

  it("dates every value, later for each change, so a page can tell an older value from a newer one", async () => {
    const times: number[] = [];
    for (const value of [true, false, true]) {
      const result = await withJar(a.jar, () => setSkipAiByDefault(a.id, value));
      if (!result.ok || result.updatedAt === null) throw new Error("no time");
      const micros = microsOf(result.updatedAt);
      expect(micros).not.toBeNull();
      times.push(micros!);
      // The read and the home page carry the same time as the change.
      expect(await withJar(a.jar, () => getSkipAiByDefault(a.id))).toEqual(result);
      expect((await withJar(a.jar, () => loadFirstPage())).skipAi).toEqual({ skipAiByDefault: value, updatedAt: result.updatedAt });
    }
    expect([...times].sort((x, y) => x - y)).toEqual(times);
    expect(new Set(times).size).toBe(3);
    // A time the server wrote is newer than "no row", which is what a page drawn before the first change carries.
    expect(rankOf(true, null)).toBeLessThan(times[0]);
  });

  it("reaches the settings page and home with the page, for the signed-in owner only", async () => {
    await setting(b, true);
    expect((await withJar(b.jar, () => loadSettings())).skipAiByDefault).toBe(true);
    expect((await withJar(b.jar, () => loadFirstPage())).skipAi).toMatchObject({ skipAiByDefault: true });
    // A has no row of their own and never sees B's.
    expect((await withJar(a.jar, () => loadSettings())).skipAiByDefault).toBe(false);
    expect((await withJar(a.jar, () => loadFirstPage())).skipAi).toEqual({ skipAiByDefault: false, updatedAt: null });
  });

  it("grants signed-in users exactly: read user_id, the two settings and updated_at; write the two settings only", async () => {
    const columns = await sql`
      select privilege_type, column_name from information_schema.role_column_grants
       where table_schema = 'public' and table_name = 'user_settings' and grantee = 'authenticated'
       order by privilege_type, column_name`;
    // play_test_notice_closed: the invitation to the Play test closed (USE-174).
    expect(columns.map((row) => `${row.privilege_type} ${row.column_name}`)).toEqual([
      "INSERT play_test_notice_closed",
      "INSERT skip_ai_by_default",
      "SELECT play_test_notice_closed",
      "SELECT skip_ai_by_default",
      "SELECT updated_at",
      "SELECT user_id",
      "UPDATE play_test_notice_closed",
      "UPDATE skip_ai_by_default",
    ]);
    const tables = await sql`
      select grantee, privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'user_settings' order by grantee, privilege_type`;
    // No table-wide privilege for a signed-in user (so no DELETE), and read
    // only for the service role and for the backup role, which reads every
    // public table one account at a time (USE-47, tests/db/backup.test.ts).
    expect(tables.map((row) => `${row.grantee} ${row.privilege_type}`).filter((line) => !line.startsWith("postgres "))).toEqual(["service_role SELECT", "tuckaway_backup SELECT"]);
  });

  it("keeps capture_with_token for the service role only, and the insert trigger privileged with a pinned search path", async () => {
    const [fn] = await sql`
      select has_function_privilege('authenticated', 'public.capture_with_token(text, uuid, text, bytea, text, bytea, int4[], smallint, boolean, integer)', 'execute') as authenticated,
             has_function_privilege('anon', 'public.capture_with_token(text, uuid, text, bytea, text, bytea, int4[], smallint, boolean, integer)', 'execute') as anon,
             has_function_privilege('service_role', 'public.capture_with_token(text, uuid, text, bytea, text, bytea, int4[], smallint, boolean, integer)', 'execute') as service_role`;
    expect({ ...fn }).toEqual({ authenticated: false, anon: false, service_role: true });
    const [trigger] = await sql`
      select p.prosecdef as definer, p.proconfig::text[] as config,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname = 'items_before_insert'`;
    expect({ ...trigger }).toEqual({ definer: true, config: ['search_path=""'], authenticated: false });
  });
});

describe("cross-account: a second user cannot read or change the setting", () => {
  it("B reads only B's own row, never A's", async () => {
    await setting(a, true);
    // Positive case: A reads A's row, so the empty answers below are about rights.
    expect((await a.client.from("user_settings").select("user_id, skip_ai_by_default")).data).toEqual([{ user_id: a.id, skip_ai_by_default: true }]);
    expect((await b.client.from("user_settings").select("user_id, skip_ai_by_default")).data).toEqual([]);
    expect((await b.client.from("user_settings").select("skip_ai_by_default").eq("user_id", a.id)).data).toEqual([]);
    await setting(b, false);
    expect((await b.client.from("user_settings").select("user_id, skip_ai_by_default")).data).toEqual([{ user_id: b.id, skip_ai_by_default: false }]);
  });

  it("B's update naming A changes nothing; an update without a filter changes only B's row", async () => {
    await setting(a, true);
    await setting(b, true);
    const aimed = await b.client.from("user_settings").update({ skip_ai_by_default: false }).eq("user_id", a.id).select("user_id");
    expect(aimed.data).toEqual([]);
    const all = await b.client.from("user_settings").update({ skip_ai_by_default: false }).neq("user_id", randomUUID()).select("user_id");
    expect(all.data).toEqual([{ user_id: b.id }]);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: true }]);
    expect(await stored(b)).toEqual([{ user_id: b.id, skip_ai_by_default: false }]);
  });

  it("B cannot name an owner: an insert or upsert with A's id is refused, and B's own upsert writes only B's row", async () => {
    await setting(a, false);
    const named = await b.client.from("user_settings").insert({ user_id: a.id, skip_ai_by_default: true });
    expect(named.error?.code).toBe("42501");
    const upsertNamed = await b.client.from("user_settings").upsert({ user_id: a.id, skip_ai_by_default: true }, { onConflict: "user_id" });
    expect(upsertNamed.error?.code).toBe("42501");
    const own = await b.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" }).select("user_id, skip_ai_by_default");
    expect(own.data).toEqual([{ user_id: b.id, skip_ai_by_default: true }]);
    expect(await stored(a)).toEqual([{ user_id: a.id, skip_ai_by_default: false }]);
  });

  it("B cannot change when the row was made or last changed", async () => {
    await setting(b, true);
    for (const change of [{ created_at: "2000-01-01T00:00:00Z" }, { updated_at: "2000-01-01T00:00:00Z" }, { user_id: a.id }]) {
      const { error } = await b.client.from("user_settings").update(change).eq("user_id", b.id);
      expect(error?.code, JSON.stringify(change)).toBe("42501");
    }
  });

  it("nobody can delete a row, B's own included; the row goes with the account", async () => {
    await setting(a, true);
    await setting(b, true);
    for (const target of [a.id, b.id]) {
      const { error } = await b.client.from("user_settings").delete().eq("user_id", target);
      expect(error?.code).toBe("42501");
    }
    expect(await stored(a)).toHaveLength(1);
    expect(await stored(b)).toHaveLength(1);
  });

  it("the server function, called with B's session for A's page, answers account_changed and writes nothing", async () => {
    expect(await withJar(b.jar, () => setSkipAiByDefault(a.id, true))).toEqual({ ok: false, error: "account_changed" });
    expect(await withJar(b.jar, () => getSkipAiByDefault(a.id))).toEqual({ ok: false, error: "account_changed" });
    expect(await stored(a)).toEqual([]);
    expect(await stored(b)).toEqual([]);
    // Positive case: the same call with B's own page goes through.
    expect(await withJar(b.jar, () => setSkipAiByDefault(b.id, true))).toMatchObject({ ok: true, value: true });
  });

  it("refuses the server function with a capture token or from another site", async () => {
    expect(await withJar(b.jar, () => setSkipAiByDefault(b.id, true), { host: "localhost:3000", origin: "http://localhost:3000", authorization: `Bearer ${tokenB}` })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await withJar(b.jar, () => setSkipAiByDefault(b.id, true), { host: "localhost:3000", origin: "https://evil.example" })).toEqual({ ok: false, error: "forbidden" });
    expect(await stored(b)).toEqual([]);
  });

  it("A's setting changes none of B's saves, by session or by token, and B's changes none of A's", async () => {
    await setting(a, true);
    expect((await save({ session: b })).saved).toMatchObject({ ...ANALYZED, user_id: b.id });
    expect((await save({ token: tokenB })).saved).toMatchObject({ ...ANALYZED, user_id: b.id });
    // Positive case: A's own saves follow A's setting.
    expect((await save({ session: a })).saved).toMatchObject({ ...QUIET, user_id: a.id });
    await setting(a, false);
    await setting(b, true);
    expect((await save({ session: a })).saved).toMatchObject({ ...ANALYZED, user_id: a.id });
    expect((await save({ token: tokenA })).saved).toMatchObject({ ...ANALYZED, user_id: a.id });
  });
});

describe("saving with a session", () => {
  it("setting on: a save that does not say is \"don't analyze\", ready, with no job, and the reply says so", async () => {
    await setting(a, true);
    const { saved, reply } = await save({ session: a });
    expect(saved).toMatchObject(QUIET);
    expect(reply).toBe(`201 ${JSON.stringify({ id: "<id>", status: "saved", skipAi: true })}`);
  });

  it("setting on: false analyzes this one item, and true stays true", async () => {
    await setting(a, true);
    const analyzed = await save({ session: a }, false);
    expect(analyzed.saved).toMatchObject(ANALYZED);
    expect(analyzed.reply).toBe(`201 ${JSON.stringify({ id: "<id>", status: "saved", skipAi: false })}`);
    expect((await save({ session: a }, true)).saved).toMatchObject(QUIET);
  });

  it("setting off or never set: a save that does not say is analyzed, with one job", async () => {
    expect((await save({ session: a })).saved).toMatchObject(ANALYZED);
    await setting(a, false);
    expect((await save({ session: a })).saved).toMatchObject(ANALYZED);
    expect((await save({ session: a }, true)).saved).toMatchObject(QUIET);
  });

  it("an explicit null from the database API is filled from the setting, and the client still cannot choose the status", async () => {
    await setting(a, true);
    const inserted = await a.client.from("items").insert({ kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: null }).select("id, skip_ai, status").single();
    expect(inserted.data).toMatchObject({ skip_ai: true, status: "ready" });
    expect((await item(inserted.data!.id)).jobs).toBe(0);
    // A session cannot update the mark at all since USE-85, so an update to
    // null is refused for lack of the column privilege, before any row is read.
    const nulled = await a.client.from("items").update({ skip_ai: null }).eq("id", inserted.data!.id).select("id");
    expect(nulled.error?.code).toBe("42501");
    expect((await item(inserted.data!.id)).skip_ai).toBe(true);
  });
});

describe("saving with a capture token", () => {
  it.each([true, false, undefined])("setting on: skipAi %s is saved \"don't analyze\", ready, with no job, and the usual reply", async (skipAi) => {
    await setting(a, true);
    const { saved, reply } = await save({ token: tokenA }, skipAi);
    expect(saved).toMatchObject({ ...QUIET, user_id: a.id });
    // Exactly the reply a token has always had: nothing says what was stored (threat 101).
    expect(reply).toBe(`201 ${JSON.stringify({ id: "<id>", status: "saved" })}`);
  });

  it("setting on: the database itself turns a token's false into the setting, whatever the endpoint sends", async () => {
    await setting(a, true);
    const id = randomUUID();
    const { data, error } = await admin.rpc("capture_with_token", tokenSaveArgs(sha256(tokenA), { p_id: id, p_skip_ai: false }));
    expect(error).toBeNull();
    expect(data).toBe("created");
    await parkQueuedJobs(a, b);
    expect(await item(id)).toMatchObject(QUIET);
  });

  it.each([false, undefined])("setting off: skipAi %s is analyzed, with one job", async (skipAi) => {
    await setting(a, false);
    expect((await save({ token: tokenA }, skipAi)).saved).toMatchObject(ANALYZED);
  });

  it("setting off: true is still \"don't analyze\"", async () => {
    expect((await save({ token: tokenA }, true)).saved).toMatchObject(QUIET);
  });

  it("a repeat after the setting changed answers as a repeat and changes nothing", async () => {
    const id = randomUUID();
    await capture({ kind: "note", note: "first", id }, { token: tokenA });
    expect(await item(id)).toMatchObject(ANALYZED);
    // Turning the setting on stopped the waiting item (USE-54); the repeat changes nothing more.
    await setting(a, true);
    const swept = await item(id);
    expect(swept).toMatchObject({ status: "ready", skip_ai: true, jobs: 1 });
    const again = await capture({ kind: "note", note: "first", id }, { token: tokenA });
    expect(`${again.status} ${await again.text()}`).toBe(`200 ${JSON.stringify({ id, status: "saved" })}`);
    expect(await item(id)).toEqual(swept);
  });
});

describe("items already saved", () => {
  // Inverted by USE-54: turning the setting on now stops items still waiting.
  // The full cases are in skip-ai-waiting.test.ts.
  it("turning the setting on stops an earlier pending item: ready, \"don't analyze\", and its queued job closed", async () => {
    const id = randomUUID();
    await capture({ kind: "note", note: "saved before", id }, { session: a });
    const [jobBefore] = await sql`select id, status, attempts from public.jobs where item_id = ${id}`;
    expect(jobBefore.status).toBe("queued");
    await setting(a, true);
    expect([...(await sql`select id, status, attempts, last_error from public.jobs where item_id = ${id}`)]).toEqual([{ ...jobBefore, status: "done", last_error: "not_analyzed" }]);
    expect(await item(id)).toMatchObject({ status: "ready", skip_ai: true, jobs: 1 });
  });

  it("turning the setting off leaves earlier \"don't analyze\" items as they were", async () => {
    await setting(a, true);
    const quiet = await save({ session: a });
    expect(quiet.saved).toMatchObject(QUIET);
    const all = () => sql`select id, status, skip_ai, updated_at, (select count(*)::int from public.jobs j where j.item_id = i.id) as jobs from public.items i where user_id = ${a.id} order by id`;
    const before = [...(await all())];
    // Positive case: there is something to change, and turning the setting off changes none of it.
    expect(before.filter((row) => row.skip_ai).length).toBeGreaterThan(0);
    await setting(a, false);
    expect([...(await all())]).toEqual(before);
  });
});
