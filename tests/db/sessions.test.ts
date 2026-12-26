import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRedirectUrl } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { cookieHeader, PAGE_HEADERS, signIn, withJar, type Jar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";
import { NO_CORRECTION } from "./queue-helpers";
import { SEALED_LABEL } from "./sealed-files";

/** Bytes of a sealed file's shape, which no key opens: what the bucket takes since USE-143, for probes that never read a file. */
const SEALED_BYTES = Buffer.concat([Buffer.from([1]), Buffer.alloc(28)]);

// Sign out everywhere (USE-48): the real server function, the real proxy and
// the real database rule, with real code sign-ins and no minted tokens.
//
// Account A has several sessions (A1 presses the button, A2 is the lost
// phone); account B has its own. After A signs out everywhere, every copy of
// A's access token is refused by the Data API, storage and the app, while
// B's keeps working, and the other way round.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
// The session route waits for a real request before it answers; here every call is one.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { signOutEverywhere } = await import("@/lib/auth/actions");
const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { GET: sessionRoute } = await import("@/app/api/session/route");
const { createToken, listTokens } = await import("@/lib/tokens/manage");
const { generateToken, hashToken } = await import("@/lib/tokens/format");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { setSkipAiByDefault } = await import("@/lib/settings/manage");
const { sessionState } = await import("@/lib/auth/session-ended");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const SITE = "https://tuckaway.example";
const ENDED_COOKIE = "tuckaway-session-ended";
const options = { auth: { persistSession: false, autoRefreshToken: false } };

type StoredSession = { access_token: string; refresh_token: string; expires_at: number };

/** The session the jar's cookies hold. */
function sessionOf(jar: Jar): StoredSession {
  const names = [...jar.keys()].filter((name) => /-auth-token(\.\d+)?$/.test(name)).sort();
  if (names.length === 0) throw new Error("no session cookie");
  const encoded = names.map((name) => jar.get(name)).join("");
  return JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString("utf8")) as StoredSession;
}

/** A client that sends exactly this access token and never renews it: a copy taken from a lost phone. */
function withToken(accessToken: string): SupabaseClient {
  return createClient(local.url, local.anonKey, { ...options, global: { headers: { Authorization: `Bearer ${accessToken}` } } });
}

async function counts(userId: string): Promise<{ sessions: number; refreshTokens: number }> {
  const [row] = await sql`
    select (select count(*)::int from auth.sessions where user_id = ${userId}) as sessions,
           (select count(*)::int from auth.refresh_tokens where user_id = ${userId}::text and not revoked) as "refreshTokens"`;
  return { sessions: row.sessions, refreshTokens: row.refreshTokens };
}

/** Everything a stolen token would be used for, in one go. Each entry is what that call met. */
async function reach(client: SupabaseClient, user: TestUser) {
  const fresh = randomUUID();
  const items = await client.from("items").select("id").eq("user_id", user.id);
  const none = { p_title: [], p_about: [], p_text: [], p_note: [], p_link: [] };
  const sealedSearch = await client.rpc("search_sealed_items", { ...none, p_embedding: null, p_embedding_model: null, p_min_similarity: 0, p_strong_similarity: null, p_limit: 5 });
  const retry = await client.rpc("retry_item", { p_item_id: fresh });
  const analyze = await client.rpc("analyze_item", { p_item_id: fresh });
  const correct = await client.rpc("correct_item", { ...NO_CORRECTION, p_item_id: fresh });
  const remove = await client.rpc("delete_item", { p_item_id: fresh });
  const check = await client.rpc("check_import", { p_import_id: fresh });
  const bucket = client.storage.from("items");
  const list = await bucket.list(user.id);
  // Refused for every session since USE-133 (threat 239): kept so a stolen
  // token is seen to get no file either, while `info` tells the two apart.
  const download = await bucket.download(user.filePath);
  // A read of the file's details. Signing a download link is refused for
  // every session since USE-130, so it says nothing about the session.
  const info = await bucket.info(user.filePath);
  // An upload straight to storage with the session. Upload links are refused
  // for every caller since USE-101, so signing one says nothing about the session.
  // Of a sealed file's shape and label: the only one the bucket takes (USE-143).
  const upload = await bucket.upload(`${user.id}/${fresh}.png`, SEALED_BYTES, { contentType: SEALED_LABEL });
  if (!upload.error) await admin.storage.from("items").remove([`${user.id}/${fresh}.png`]);
  return {
    items: items.error?.code ?? `rows ${items.data?.length}`,
    sealedSearch: sealedSearch.error?.code ?? "ok",
    retry: retry.error?.code ?? "ok",
    analyze: analyze.error?.code ?? "ok",
    correct: correct.error?.code ?? "ok",
    remove: remove.error?.code ?? "ok",
    check: check.error?.code ?? "ok",
    list: list.error ? "error" : `files ${list.data?.length}`,
    download: download.error ? "error" : "ok",
    info: info.error ? "error" : "ok",
    upload: upload.error ? "error" : "ok",
  };
}

const REFUSED = { items: "session_ended", sealedSearch: "session_ended", retry: "session_ended", analyze: "session_ended", correct: "session_ended", remove: "session_ended", check: "session_ended", list: "files 0", download: "error", info: "error", upload: "error" };
const SERVED = { items: "rows 2", sealedSearch: "ok", retry: "ok", analyze: "ok", correct: "ok", remove: "ok", check: "ok", list: "files 1", download: "error", info: "ok", upload: "ok" };
/** As REFUSED, with a stopped account's own answer from the Data API (USE-265). */
const REFUSED_STOPPED = { ...REFUSED, items: "account_stopped", sealedSearch: "account_stopped", retry: "account_stopped", analyze: "account_stopped", correct: "account_stopped", remove: "account_stopped", check: "account_stopped" };

function pageRequest(path: string, jar: Jar): NextRequest {
  return new NextRequest(`${SITE}${path}`, { headers: { cookie: cookieHeader(jar) } });
}

/** The cookies a reply sets: name to value, an empty value for a cleared one. */
function setCookies(response: Response): Map<string, string> {
  return new Map(response.headers.getSetCookie().map((line) => {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    return [pair.slice(0, at), pair.slice(at + 1)];
  }));
}

/** The session check the app's tabs make, through the proxy and then the route. */
async function sessionCheck(user: SessionUser, jar: Jar): Promise<number> {
  const request = new NextRequest(`${SITE}/api/session`, { headers: { cookie: cookieHeader(jar), "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id } });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate.status;
  return (await withJar(jar, () => sessionRoute(request))).status;
}

let a: SessionUser;
let b: SessionUser;
let logged: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("alice"), createUserWithData("bob")]);
  await parkQueuedJobs(userA, userB);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
});

beforeEach(() => {
  logged?.mockRestore();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(async () => {
  logged?.mockRestore();
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("sign out everywhere", () => {
  it.each(["A", "B"] as const)("%s presses it: every session of that account ends at once, and the other account's do not", async (presser) => {
    const [me, other] = presser === "A" ? [a, b] : [b, a];
    // This browser (1), the lost phone (2), and the other account's browser.
    const one = await signIn(me);
    const two = await signIn(me);
    const theirs = await signIn(other);
    const phone = sessionOf(two.jar);
    const theirSession = sessionOf(theirs.jar);

    // Positive case first: before, the phone's token reaches everything.
    expect(await reach(withToken(phone.access_token), me)).toEqual(SERVED);
    const before = { mine: await counts(me.id), theirs: await counts(other.id) };
    expect(before.mine.sessions).toBeGreaterThanOrEqual(3);

    expect(await withJar(one.jar, () => signOutEverywhere(me.id))).toEqual({ ok: true });

    // Every session of this account is gone, with its refresh tokens; none of the other's.
    expect(await counts(me.id)).toEqual({ sessions: 0, refreshTokens: 0 });
    expect(await counts(other.id)).toEqual(before.theirs);
    // This browser's cookies are cleared.
    expect([...one.jar.keys()].filter((name) => name.includes("-auth-token"))).toEqual([]);

    // The phone's token, still within its hour, is refused everywhere.
    expect(await reach(withToken(phone.access_token), me)).toEqual(REFUSED);
    expect(await sessionCheck(me, two.jar)).toBe(401);
    const renewed = await createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: phone.refresh_token });
    expect(renewed.error).not.toBeNull();
    // So is the session the account started with.
    expect((await me.client.from("items").select("id")).error?.code).toBe("session_ended");

    // The other account is untouched: its token reaches everything and renews.
    expect(await reach(withToken(theirSession.access_token), other)).toEqual(SERVED);
    expect(await sessionCheck(other, theirs.jar)).toBe(204);
    const theirRenewal = await createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: theirSession.refresh_token });
    expect(theirRenewal.error).toBeNull();

    // Sign the pressing account in again for the next case.
    Object.assign(me, await signIn(me));
    const fresh = await signIn(me);
    me.client = withToken(sessionOf(fresh.jar).access_token);
  });

  it.each([
    ["no Origin", { host: "localhost:3000" }],
    ["another site's Origin", { ...PAGE_HEADERS, origin: "https://evil.example", "sec-fetch-site": "cross-site" }],
    ["the Origin a sandboxed page sends", { host: "localhost:3000", origin: "null" }],
    ["a capture token beside the cookie", { ...PAGE_HEADERS, authorization: `Bearer ${["tka", "x".repeat(43)].join("_")}` }],
  ])("refuses, and ends no session of anyone's, for %s", async (_name, headers) => {
    const mine = await signIn(a);
    const before = { a: await counts(a.id), b: await counts(b.id) };
    expect(await withJar(mine.jar, () => signOutEverywhere(a.id), headers)).toEqual({ ok: false, error: "forbidden" });
    expect({ a: await counts(a.id), b: await counts(b.id) }).toEqual(before);
    expect(await reach(withToken(sessionOf(mine.jar).access_token), a)).toEqual(SERVED);
  });

  it("refuses a page drawn for another account (account_changed), and ends neither account's sessions", async () => {
    const mine = await signIn(a);
    const before = { a: await counts(a.id), b: await counts(b.id) };
    expect(await withJar(mine.jar, () => signOutEverywhere(b.id))).toEqual({ ok: false, error: "account_changed" });
    expect({ a: await counts(a.id), b: await counts(b.id) }).toEqual(before);
  });

  it("refuses a signed-out caller, and a session that has already ended, ending nothing", async () => {
    const before = { a: await counts(a.id), b: await counts(b.id) };
    expect(await withJar(undefined, () => signOutEverywhere(a.id))).toEqual({ ok: false, error: "signed_out" });
    expect({ a: await counts(a.id), b: await counts(b.id) }).toEqual(before);

    // A session ended by a plain sign-out, whose cookies were copied first.
    const ended = await signIn(a);
    const copy = new Map(ended.jar);
    const { error } = await withToken(sessionOf(ended.jar).access_token).auth.admin.signOut(sessionOf(ended.jar).access_token, "local");
    expect(error).toBeNull();
    const after = { a: await counts(a.id), b: await counts(b.id) };
    expect(await withJar(copy, () => signOutEverywhere(a.id))).toEqual({ ok: false, error: "signed_out" });
    expect({ a: await counts(a.id), b: await counts(b.id) }).toEqual(after);
    expect(after.a.sessions).toBeGreaterThan(0);
  });
});

describe("a plain sign-out", () => {
  it("ends that session's copied token at once, and leaves the account's other sessions working", async () => {
    const leaving = await signIn(a);
    const staying = await signIn(a);
    const copied = sessionOf(leaving.jar).access_token;
    expect(await reach(withToken(copied), a)).toEqual(SERVED);

    const { error } = await withToken(copied).auth.admin.signOut(copied, "local");
    expect(error).toBeNull();

    expect(await reach(withToken(copied), a)).toEqual(REFUSED);
    expect(await reach(withToken(sessionOf(staying.jar).access_token), a)).toEqual(SERVED);
  });
});

describe("capture tokens and the worker", () => {
  it("a capture token made before sign out everywhere still saves after it; the service role is unaffected", async () => {
    const browser = await signIn(a);
    const issued = await withJar(browser.jar, () => createToken(a.id, "shortcut"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    expect(await withJar(browser.jar, () => signOutEverywhere(a.id))).toEqual({ ok: true });

    const id = randomUUID();
    const request = new NextRequest(`${SITE}/api/capture`, {
      method: "POST",
      headers: { host: "tuckaway.example", "content-type": "application/json", authorization: `Bearer ${issued.token}` },
      body: JSON.stringify({ id, kind: "note", note: "saved after sign out everywhere" }),
    });
    const gate = await proxy(request);
    expect(gate.headers.get("x-middleware-next")).toBe("1");
    const saved = await withJar(undefined, () => captureRoute(request));
    expect(saved.status).toBe(201);
    const row = await admin.from("items").select("user_id, capture_token_id").eq("id", id).single();
    expect(row.data).toEqual({ user_id: a.id, capture_token_id: issued.id });

    // The worker's client: the service role reads and calls as before.
    expect((await admin.from("items").select("id").eq("user_id", a.id)).error).toBeNull();
    const verified = await admin.rpc("verify_capture_token", { p_token_hash: hashToken(generateToken()), p_per_minute: 60, p_per_day: 300 });
    expect(verified.error).toBeNull();
    await admin.from("items").delete().eq("id", id);
  });

  it("an ended session cannot make a capture token, and a live one can", async () => {
    const live = await signIn(a);
    const ended = await signIn(a);
    const copy = new Map(ended.jar);
    await withToken(sessionOf(ended.jar).access_token).auth.admin.signOut(sessionOf(ended.jar).access_token, "local");
    const before = await admin.from("capture_tokens").select("id").eq("user_id", a.id);

    expect(await withJar(copy, () => createToken(a.id, "made by a thief"))).toEqual({ ok: false, error: "signed_out" });
    expect(await withJar(copy, () => listTokens(a.id))).toEqual({ ok: false, error: "signed_out" });
    expect((await admin.from("capture_tokens").select("id").eq("user_id", a.id)).data).toEqual(before.data);

    const made = await withJar(live.jar, () => createToken(a.id, "made by the owner"));
    expect(made.ok).toBe(true);
  });
});

describe("the rule itself", () => {
  /** The rule's answer for these claims, asked as the database owner inside a transaction that is rolled back. */
  async function rule(claims: Record<string, unknown>): Promise<boolean> {
    let answer: boolean | undefined;
    await sql
      .begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
        [{ answer }] = await tx`select guard.session_live() as answer`;
        throw new Error("rollback");
      })
      .catch((error: Error) => {
        if (error.message !== "rollback") throw error;
      });
    return answer!;
  }

  it("is true for a live session of the token's own user, and for everyone who is not a signed-in user", async () => {
    const [own] = await sql`select id from auth.sessions where user_id = ${a.id} order by created_at desc limit 1`;
    expect(await rule({ role: "authenticated", sub: a.id, session_id: own.id })).toBe(true);
    expect(await rule({ role: "anon" })).toBe(true);
    expect(await rule({ role: "service_role" })).toBe(true);
    expect(await rule({})).toBe(true);
  });

  it("is false for a signed-in token with no session, a malformed one, another user's, or one past its not_after", async () => {
    const [mine] = await sql`select id from auth.sessions where user_id = ${a.id} order by created_at desc limit 1`;
    const [theirs] = await sql`select id from auth.sessions where user_id = ${b.id} order by created_at desc limit 1`;
    expect(await rule({ role: "authenticated", sub: a.id })).toBe(false);
    expect(await rule({ role: "authenticated", sub: a.id, session_id: "not-a-uuid" })).toBe(false);
    expect(await rule({ role: "authenticated", sub: a.id, session_id: `${mine.id}'; select 1; --` })).toBe(false);
    expect(await rule({ role: "authenticated", sub: a.id, session_id: theirs.id })).toBe(false);
    expect(await rule({ role: "authenticated", sub: a.id, session_id: randomUUID() })).toBe(false);

    const timed = await signIn(a);
    const [row] = await sql`select id from auth.sessions where user_id = ${a.id} order by created_at desc limit 1`;
    await sql`update auth.sessions set not_after = now() - interval '1 minute' where id = ${row.id}`;
    expect(await rule({ role: "authenticated", sub: a.id, session_id: row.id })).toBe(false);
    expect(await reach(withToken(sessionOf(timed.jar).access_token), a)).toEqual(REFUSED);
  });
});

describe("a deleted account", () => {
  it("has its token refused at once", async () => {
    const doomed = await createUserWithData("carol");
    const signedIn = await signIn(doomed);
    const token = sessionOf(signedIn.jar).access_token;
    expect((await withToken(token).from("items").select("id")).data?.length).toBe(2);
    await deleteUser(doomed);
    expect((await withToken(token).from("items").select("id")).error?.code).toBe("session_ended");
    expect((await withToken(token).storage.from("items").list(doomed.id)).data).toEqual([]);
  });
});

describe("the proxy", () => {
  it("sends an ended session's page request to sign-in, clears its cookies and leaves the marker; an endpoint gets 401", async () => {
    const pressing = await signIn(a);
    const phone = await signIn(a);
    const mine = await signIn(b);
    expect((await proxy(pageRequest("/", phone.jar))).headers.get("x-middleware-next")).toBe("1");

    expect(await withJar(pressing.jar, () => signOutEverywhere(a.id))).toEqual({ ok: true });

    const page = await proxy(pageRequest("/settings", phone.jar));
    expect(new URL(getRedirectUrl(page)!).pathname).toBe("/sign-in");
    const set = setCookies(page);
    const authCookies = [...phone.jar.keys()].filter((name) => name.includes("-auth-token"));
    expect(authCookies.length).toBeGreaterThan(0);
    for (const name of authCookies) expect(set.get(name), name).toBe("");
    expect(set.get(ENDED_COOKIE)).toBe("1");
    expect(page.headers.getSetCookie().find((line) => line.startsWith(`${ENDED_COOKIE}=`))).toMatch(/Max-Age=600/i);

    const endpoint = await proxy(new NextRequest(`${SITE}/api/items`, { headers: { cookie: cookieHeader(phone.jar) } }));
    expect(endpoint.status).toBe(401);
    expect(await endpoint.json()).toEqual({ error: "unauthorized", message: "Sign in first." });

    // The sign-in page itself is let through, signed out.
    expect((await proxy(pageRequest("/sign-in", phone.jar))).headers.get("x-middleware-next")).toBe("1");

    // The other account's browser passes, with no marker.
    const theirs = await proxy(pageRequest("/", mine.jar));
    expect(theirs.headers.get("x-middleware-next")).toBe("1");
    expect(setCookies(theirs).has(ENDED_COOKIE)).toBe(false);
  });

  it("a capture with an ended session's cookie is answered signed out, and saves nothing", async () => {
    const pressing = await signIn(a);
    const phone = await signIn(a);
    expect(await withJar(pressing.jar, () => signOutEverywhere(a.id))).toEqual({ ok: true });
    const id = randomUUID();
    // The upload carries the image itself (USE-101).
    for (const [path, type, body, route] of [
      ["/api/capture", "application/json", JSON.stringify({ id, kind: "note", note: "from the lost phone" }), captureRoute],
      [`/api/capture/upload?id=${id}`, "image/png", new Uint8Array(PNG) as BodyInit, uploadRoute],
    ] as const) {
      const request = () => new NextRequest(`${SITE}${path}`, { method: "POST", headers: { host: "tuckaway.example", origin: SITE, "content-type": type, cookie: cookieHeader(phone.jar) }, body });
      // Through the proxy: it takes the ended session's cookies off the request.
      const gate = await proxy(request());
      expect(gate.headers.get("x-middleware-next")).toBe("1");
      expect((await withJar(new Map(), () => route(request()))).status).toBe(401);
      // Past the proxy, with the cookies still on: the handler's own backstop.
      expect((await withJar(phone.jar, () => route(request()))).status).toBe(401);
    }
    expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);
  });

  it("leaves the marker when the refresh token is gone, and none for a live session or no session", async () => {
    const pressing = await signIn(a);
    const phone = await signIn(a);
    expect(await withJar(pressing.jar, () => signOutEverywhere(a.id))).toEqual({ ok: true });
    // The phone comes back after its hour: its access token has run out, so the proxy tries to renew it.
    const stored = sessionOf(phone.jar);
    const name = [...phone.jar.keys()].find((key) => key.includes("-auth-token"))!.replace(/\.\d+$/, "");
    const expired = new Map([[name, `base64-${Buffer.from(JSON.stringify({ ...stored, expires_at: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}`]]);
    const page = await proxy(pageRequest("/", expired));
    expect(new URL(getRedirectUrl(page)!).pathname).toBe("/sign-in");
    expect(setCookies(page).get(ENDED_COOKIE)).toBe("1");

    const live = await signIn(b);
    expect(setCookies(await proxy(pageRequest("/", live.jar))).has(ENDED_COOKIE)).toBe(false);
    expect(setCookies(await proxy(pageRequest("/sign-in", new Map()))).has(ENDED_COOKIE)).toBe(false);
  });
});

// USE-265, decision 226: a stopped account reaches nothing, whatever session
// or capture token it comes with, and its browser is signed out with the
// stopped line. Each test makes accounts of its own and stops one of them
// directly, without ending its sessions or revoking its tokens, so each check
// is seen to refuse them; the stop is lifted again after. The other account
// stands beside it in every test, and is untouched.
describe("a stopped account", () => {
  const made: TestUser[] = [];
  const LIVE = { status: "live", live: true, state: "live" };
  const STOPPED = { status: "stopped", live: false, state: "stopped" };

  /** A new account with the seeded data, and no job of it due. */
  async function account(name: string): Promise<TestUser> {
    const user = await createUserWithData(name);
    made.push(user);
    await parkQueuedJobs(user);
    return user;
  }

  /** Stops the account with the mark the owner's stop sets, and nothing else. */
  const stop = (id: string) => sql`update auth.users set banned_until = now() + interval '100 years' where id = ${id}`;
  const lift = (id: string) => sql`update auth.users set banned_until = null where id = ${id}`;

  afterAll(async () => {
    for (const user of made) await lift(user.id);
    for (const user of made) await deleteUser(user);
  });

  /** The session id in the jar's access token. */
  function sessionIdOf(jar: Jar): string {
    const token = sessionOf(jar).access_token;
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).session_id as string;
  }

  const claimsFor = (userId: string, sessionId?: string) => ({ role: "authenticated", sub: userId, aal: "aal1", ...(sessionId === undefined ? {} : { session_id: sessionId }) });

  /**
   * Runs `run` with these claims set as the Data API sets them, as the
   * database's owner or as a signed-in user, in a transaction that is always
   * rolled back. No pre-request runs: this is what the rules alone give.
   */
  async function withClaims<T>(claims: Record<string, unknown>, role: "owner" | "authenticated", run: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    const ROLLBACK = new Error("rollback");
    let result: T | undefined;
    await sql
      .begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
        if (role === "authenticated") await tx`set local role authenticated`;
        result = await run(tx);
        throw ROLLBACK;
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
      });
    return result as T;
  }

  /** The rule's three answers for these claims: the session's state, whether it is live, and the probe's answer. */
  function statusOf(claims: Record<string, unknown>) {
    return withClaims(claims, "owner", async (tx) => {
      const [row] = await tx`select guard.session_status() as status, guard.session_live() as live, public.session_state() as state`;
      return { status: row.status as string, live: row.live as boolean, state: row.state as string };
    });
  }

  /** The tables a signed-in user can read, each with its guard policy. */
  async function guardedTables(): Promise<string[]> {
    const rows = await sql`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p') and has_any_column_privilege('authenticated', c.oid, 'SELECT')
         and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = c.relname || '_guard')
       order by 1`;
    return rows.map((row) => row.name as string);
  }

  /** The setting's own change, as the settings page makes it, with no pre-request: whether it was refused, and its code. */
  const upsertSetting = (tx: postgres.TransactionSql, value: boolean) =>
    tx
      .savepoint((point) => point`insert into public.user_settings (skip_ai_by_default) values (${value}) on conflict (user_id) do update set skip_ai_by_default = excluded.skip_ai_by_default`)
      .then(
        () => "ok",
        (error: { code?: string }) => error.code ?? "error",
      );

  /** What a token with these claims reads and changes with no pre-request: rows of each table, the setting, and the account's files. */
  function rulesAlone(user: TestUser, sessionId: string, tables: string[]) {
    return withClaims(claimsFor(user.id, sessionId), "authenticated", async (tx) => {
      const rows: Record<string, number> = {};
      for (const table of tables) {
        if (!/^[a-z_]+$/.test(table)) throw new Error(`unexpected table name ${table}`);
        const [row] = await tx.unsafe(`select count(*)::int as n from public.${table}`);
        rows[table] = row.n as number;
      }
      const updated = (await tx`update public.user_settings set skip_ai_by_default = false where user_id = ${user.id} returning user_id`).length;
      const inserted = await upsertSetting(tx, false);
      await tx`select set_config('storage.operation', 'object.get_authenticated_info', true)`;
      const [file] = await tx`select count(*)::int as n from storage.objects where bucket_id = 'items' and name like ${`${user.id}/%`}`;
      return { rows, updated, inserted, files: file.n as number };
    });
  }

  /** A capture with this token, through the proxy and the route, as a shortcut sends it. */
  async function captureWith(token: string, note: string): Promise<{ status: number; id: string }> {
    const id = randomUUID();
    const request = new NextRequest(`${SITE}/api/capture`, {
      method: "POST",
      headers: { host: "tuckaway.example", "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ id, kind: "note", note }),
    });
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return { status: gate.status, id };
    return { status: (await withJar(undefined, () => captureRoute(request))).status, id };
  }

  /** One picture as the browser's <img> asks for it: through the proxy and then the route, or past the proxy with the cookies on. */
  async function picture(jar: Jar, id: string, { pastProxy = false }: { pastProxy?: boolean } = {}): Promise<Response> {
    const headers = { host: "tuckaway.example", "sec-fetch-site": "same-origin", "sec-fetch-dest": "image", cookie: cookieHeader(jar) };
    const request = new NextRequest(`${SITE}/api/items/${id}/image`, { headers });
    if (!pastProxy) {
      const gate = await proxy(request);
      if (gate.headers.get("x-middleware-next") !== "1") return gate;
    }
    return withJar(new Map(jar), () => imageRoute(request, { params: Promise.resolve({ id }) }), headers);
  }

  const liveTokens = async (userId: string) => (await sql`select id from public.capture_tokens where user_id = ${userId} and revoked_at is null order by id`).map((row) => row.id as string);
  const requestCounts = async (userId: string) => (await sql`select kind, minute_count, day_count from private.request_counts where user_id = ${userId} order by kind`).map((row) => ({ ...row }));
  const skipAiOf = async (userId: string) => (await sql`select skip_ai_by_default from public.user_settings where user_id = ${userId}`)[0]?.skip_ai_by_default as boolean | undefined;
  const verify = async (token: string) => (await admin.rpc("verify_capture_token", { p_token_hash: hashToken(token), p_per_minute: 60, p_per_day: 1000 })).data;

  it("its session reaches nothing, and its browser is signed out with the stopped line", async () => {
    const [user, other] = await Promise.all([account("stopped"), account("beside")]);
    // Sessions made before the stop. The checks past the proxy come first,
    // with the desk's; each check through the proxy, which signs that
    // browser out, has a session of its own; the tablet's is also sent as if
    // its access token had run out.
    const browser = await signIn(user);
    const laptop = await signIn(user);
    const phone = await signIn(user);
    const tablet = await signIn(user);
    const desk = await signIn(user);
    const pocket = await signIn(user);
    const theirs = await signIn(other);
    const phoneToken = sessionOf(phone.jar).access_token;
    const theirToken = sessionOf(theirs.jar).access_token;

    // Positive case first: before the stop, the phone's token reaches everything, and the picture is served.
    expect(await reach(withToken(phoneToken), user)).toEqual(SERVED);
    const served = await picture(desk.jar, user.imageItemId);
    expect(served.status).toBe(200);
    expect((await served.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const before = { mine: await counts(user.id), theirs: await counts(other.id), tokens: await liveTokens(user.id) };
    expect(before.mine.sessions).toBeGreaterThanOrEqual(7);
    expect(before.tokens.length).toBeGreaterThan(0);

    await stop(user.id);
    try {
      // The stop ended nothing: every session and token is still there.
      expect(await counts(user.id)).toEqual(before.mine);
      expect(await liveTokens(user.id)).toEqual(before.tokens);

      // The Data API and storage.
      expect(await reach(withToken(phoneToken), user)).toEqual(REFUSED_STOPPED);
      // The probe, and the app's reading of it.
      expect((await withToken(phoneToken).rpc("session_state")).error?.code).toBe("account_stopped");
      expect(await sessionState(withToken(phoneToken))).toBe("stopped");

      // Past the proxy, with the session's cookies on: capture, upload and
      // the picture are answered signed out by their own handlers.
      const id = randomUUID();
      const captures = [
        ["/api/capture", "application/json", JSON.stringify({ id, kind: "note", note: "from a stopped account" }), captureRoute],
        [`/api/capture/upload?id=${id}`, "image/png", new Uint8Array(PNG) as BodyInit, uploadRoute],
      ] as const;
      const captureRequest = (path: string, type: string, body: BodyInit, jar: Jar) =>
        new NextRequest(`${SITE}${path}`, { method: "POST", headers: { host: "tuckaway.example", origin: SITE, "content-type": type, cookie: cookieHeader(jar) }, body });
      for (const [path, type, body, route] of captures) {
        expect((await withJar(new Map(desk.jar), () => route(captureRequest(path, type, body, desk.jar)))).status, path).toBe(401);
      }
      const past = await picture(desk.jar, user.imageItemId, { pastProxy: true });
      expect(past.status).toBe(401);
      expect(await past.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
      // The server functions answer signed out.
      expect(await withJar(new Map(desk.jar), () => createToken(user.id, "made while stopped"))).toEqual({ ok: false, error: "signed_out" });
      expect(await withJar(new Map(desk.jar), () => listTokens(user.id))).toEqual({ ok: false, error: "signed_out" });
      expect(await withJar(new Map(desk.jar), () => setSkipAiByDefault(user.id, false))).toEqual({ ok: false, error: "signed_out" });
      expect(await withJar(new Map(desk.jar), () => signOutEverywhere(user.id))).toEqual({ ok: false, error: "signed_out" });
      // None of that ended a session or changed a token.
      expect(await counts(user.id)).toEqual(before.mine);
      expect(await liveTokens(user.id)).toEqual(before.tokens);

      // Through the proxy, which signs each browser out with the marker's stopped value.
      // A page: sign-in, and the session's cookies cleared.
      const page = await proxy(pageRequest("/settings", browser.jar));
      expect(new URL(getRedirectUrl(page)!).pathname).toBe("/sign-in");
      const set = setCookies(page);
      const authCookies = [...browser.jar.keys()].filter((name) => name.includes("-auth-token"));
      expect(authCookies.length).toBeGreaterThan(0);
      for (const name of authCookies) expect(set.get(name), name).toBe("");
      expect(set.get(ENDED_COOKIE)).toBe("stopped");
      expect(page.headers.getSetCookie().find((line) => line.startsWith(`${ENDED_COOKIE}=`))).toMatch(/Max-Age=600/i);
      // An endpoint: 401 with the signed-out body.
      const endpoint = await proxy(new NextRequest(`${SITE}/api/items`, { headers: { cookie: cookieHeader(laptop.jar), "sec-fetch-site": "same-origin" } }));
      expect(endpoint.status).toBe(401);
      expect(await endpoint.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
      expect(setCookies(endpoint).get(ENDED_COOKIE)).toBe("stopped");
      // The tabs' session check, and the picture.
      expect(await sessionCheck(phone, new Map(phone.jar))).toBe(401);
      const shown = await picture(desk.jar, user.imageItemId);
      expect(shown.status).toBe(401);
      expect(setCookies(shown).get(ENDED_COOKIE)).toBe("stopped");
      // Capture and upload are passed on, with the cookies taken off, and
      // then have neither a session nor a token.
      for (const [path, type, body, route] of captures) {
        const gate = await proxy(captureRequest(path, type, body, pocket.jar));
        expect(gate.headers.get("x-middleware-next"), path).toBe("1");
        expect(setCookies(gate).get(ENDED_COOKIE), path).toBe("stopped");
        expect((await withJar(new Map(), () => route(captureRequest(path, type, body, new Map())))).status, path).toBe(401);
      }
      expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);

      // A device whose access token has run out: its renewal is refused, and the reply says why.
      const stored = sessionOf(tablet.jar);
      const name = [...tablet.jar.keys()].find((key) => key.includes("-auth-token"))!.replace(/\.\d+$/, "");
      const expired = new Map([[name, `base64-${Buffer.from(JSON.stringify({ ...stored, expires_at: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}`]]);
      const renewal = await proxy(pageRequest("/", expired));
      expect(new URL(getRedirectUrl(renewal)!).pathname).toBe("/sign-in");
      expect(setCookies(renewal).get(name)).toBe("");
      expect(setCookies(renewal).get(ENDED_COOKIE)).toBe("stopped");
      // The sign-in page is let through, with the same marker.
      const signInPage = await proxy(pageRequest("/sign-in", tablet.jar));
      expect(signInPage.headers.get("x-middleware-next")).toBe("1");
      expect(setCookies(signInPage).get(ENDED_COOKIE)).toBe("stopped");

      // The other account, throughout: everything served, and no marker.
      expect(await reach(withToken(theirToken), other)).toEqual(SERVED);
      expect(await sessionCheck(theirs, new Map(theirs.jar))).toBe(204);
      const theirPage = await proxy(pageRequest("/", theirs.jar));
      expect(theirPage.headers.get("x-middleware-next")).toBe("1");
      expect(setCookies(theirPage).has(ENDED_COOKIE)).toBe(false);
      const theirPicture = await picture(theirs.jar, other.imageItemId);
      expect(theirPicture.status).toBe(200);
      expect((await theirPicture.arrayBuffer()).byteLength).toBeGreaterThan(0);
      const issued = await withJar(new Map(theirs.jar), () => createToken(other.id, "their phone"));
      if (!issued.ok) throw new Error(`create: ${issued.error}`);
      expect((await captureWith(issued.token, "saved beside the stop")).status).toBe(201);
      expect(await counts(other.id)).toEqual(before.theirs);
    } finally {
      await lift(user.id);
    }
  });

  it("the rule itself: stopped first, for any signed-in token of the account, and every other answer as before", async () => {
    const [user, other] = await Promise.all([account("rule"), account("rule-beside")]);
    const mine = await signIn(user);
    const theirs = await signIn(other);
    const own = sessionIdOf(mine.jar);
    const theirSession = sessionIdOf(theirs.jar);
    // Positive case first: before the stop, the account's live session is live.
    expect(await statusOf(claimsFor(user.id, own))).toEqual(LIVE);

    await stop(user.id);
    try {
      // Its live session, none, a malformed one, an unknown one and another account's: stopped, before anything else.
      for (const session of [own, undefined, "not-a-uuid", randomUUID(), theirSession]) {
        expect(await statusOf(claimsFor(user.id, session)), String(session)).toEqual(STOPPED);
      }
      // The other account's answers are as before.
      expect(await statusOf(claimsFor(other.id, theirSession))).toEqual(LIVE);
      expect(await statusOf(claimsFor(other.id))).toEqual({ status: "ended", live: false, state: "ended" });
      // Everyone who is not a signed-in user is live, as before.
      for (const claims of [{ role: "anon" }, { role: "service_role" }, {}]) {
        const { status, live } = await statusOf(claims);
        expect({ status, live }, JSON.stringify(claims)).toEqual({ status: "live", live: true });
      }
      // A stop that has run out is no stop.
      await sql`update auth.users set banned_until = now() - interval '1 minute' where id = ${user.id}`;
      expect(await statusOf(claimsFor(user.id, own))).toEqual(LIVE);
    } finally {
      await lift(user.id);
    }
  });

  it("without the pre-request, the rules alone give its token no row of any table, no change, no new row and no file", async () => {
    const [user, other] = await Promise.all([account("rules"), account("rules-beside")]);
    const mine = await signIn(user);
    const theirs = await signIn(other);
    for (const id of [user.id, other.id]) await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
    const tables = await guardedTables();
    expect(tables).toEqual(expect.arrayContaining(["account_keys", "capture_tokens", "item_content", "item_embeddings", "items", "user_settings"]));
    const own = sessionIdOf(mine.jar);
    // Positive case first: before the stop, the account's own rows, change and file.
    const reached = await rulesAlone(user, own, tables);
    for (const table of ["account_keys", "capture_tokens", "item_content", "item_embeddings", "items", "user_settings"]) expect(reached.rows[table], table).toBeGreaterThan(0);
    expect({ updated: reached.updated, inserted: reached.inserted, files: reached.files }).toEqual({ updated: 1, inserted: "ok", files: 1 });

    await stop(user.id);
    try {
      expect(await rulesAlone(user, own, tables)).toEqual({ rows: Object.fromEntries(tables.map((table) => [table, 0])), updated: 0, inserted: "42501", files: 0 });
      // The other account's own, as before.
      const beside = await rulesAlone(other, sessionIdOf(theirs.jar), tables);
      expect(beside.rows.items).toBe(2);
      expect({ updated: beside.updated, inserted: beside.inserted, files: beside.files }).toEqual({ updated: 1, inserted: "ok", files: 1 });
      // Nothing changed: each transaction was rolled back, and the setting is still on.
      expect(await skipAiOf(user.id)).toBe(true);
    } finally {
      await lift(user.id);
    }
  });

  it("its capture tokens find no owner and count nothing, and it gets no new one", async () => {
    const [user, other] = await Promise.all([account("tokens"), account("tokens-beside")]);
    const browser = await signIn(user);
    const theirs = await signIn(other);
    // Positive case first: a token made the app's way before the stop saves.
    const early = await withJar(new Map(browser.jar), () => createToken(user.id, "phone"));
    if (!early.ok) throw new Error(`create: ${early.error}`);
    const saved = await captureWith(early.token, "saved before the stop");
    expect(saved.status).toBe(201);
    const their = await withJar(new Map(theirs.jar), () => createToken(other.id, "their phone"));
    if (!their.ok) throw new Error(`create: ${their.error}`);

    await stop(user.id);
    try {
      // A token added straight to the table after the stop, as the database's owner.
      const late = generateToken();
      await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hashToken(late)}, 'tablet')`;
      const countsBefore = await requestCounts(user.id);
      for (const token of [early.token, late]) {
        expect(await verify(token)).toEqual({ user_id: null, retry_after_seconds: null });
        const refused = await captureWith(token, "saved after the stop");
        expect(refused.status).toBe(401);
        expect((await admin.from("items").select("id").eq("id", refused.id)).data).toEqual([]);
      }
      expect(await requestCounts(user.id)).toEqual(countsBefore);

      // No new token: from the database itself, and through the app.
      const tokensBefore = await liveTokens(user.id);
      const created = await admin.rpc("create_capture_token", { p_user_id: user.id, p_token_hash: hashToken(generateToken()), p_label: "made while stopped" });
      expect(created.error?.code).toBe("TA003");
      expect(created.data).toBeNull();
      expect(await withJar(new Map(browser.jar), () => createToken(user.id, "made while stopped"))).toEqual({ ok: false, error: "signed_out" });
      expect(await liveTokens(user.id)).toEqual(tokensBefore);

      // The other account's token finds its owner and saves, and it can make another.
      expect(await verify(their.token)).toEqual({ user_id: other.id, retry_after_seconds: 0 });
      const kept = await captureWith(their.token, "saved beside the stop");
      expect(kept.status).toBe(201);
      const another = await admin.rpc("create_capture_token", { p_user_id: other.id, p_token_hash: hashToken(generateToken()), p_label: "another" });
      expect(another.error).toBeNull();
      expect(typeof another.data).toBe("string");
    } finally {
      await lift(user.id);
    }
  });

  it("nothing can turn \"Don't analyze new items\" off while it is stopped, and the other account still can", async () => {
    const [user, other] = await Promise.all([account("setting"), account("setting-beside")]);
    const browser = await signIn(user);
    const theirs = await signIn(other);
    const browserToken = sessionOf(browser.jar).access_token;
    const own = sessionIdOf(browser.jar);
    // Positive case first: the account turns it on itself, before the stop.
    expect(await withJar(new Map(browser.jar), () => setSkipAiByDefault(user.id, true))).toMatchObject({ ok: true, value: true });

    await stop(user.id);
    try {
      // The settings page's server function.
      expect(await withJar(new Map(browser.jar), () => setSkipAiByDefault(user.id, false))).toEqual({ ok: false, error: "signed_out" });
      // The Data API, with the session's own token.
      const upsert = await withToken(browserToken).from("user_settings").upsert({ skip_ai_by_default: false }, { onConflict: "user_id" }).select("skip_ai_by_default");
      expect(upsert.error?.code).toBe("account_stopped");
      // SQL as the session, without the pre-request.
      const direct = await withClaims(claimsFor(user.id, own), "authenticated", async (tx) => ({
        updated: (await tx`update public.user_settings set skip_ai_by_default = false returning user_id`).length,
        upserted: await upsertSetting(tx, false),
      }));
      expect(direct).toEqual({ updated: 0, upserted: "42501" });
      expect(await skipAiOf(user.id)).toBe(true);

      // The other account turns its own off and on again.
      expect(await withJar(new Map(theirs.jar), () => setSkipAiByDefault(other.id, false))).toMatchObject({ ok: true, value: false });
      expect(await withJar(new Map(theirs.jar), () => setSkipAiByDefault(other.id, true))).toMatchObject({ ok: true, value: true });
    } finally {
      await lift(user.id);
    }
    expect(await skipAiOf(user.id)).toBe(true);
  });

  it("lets no caller reach the stop's two functions through the Data API", async () => {
    const someone = await signIn(a);
    const session = withToken(sessionOf(someone.jar).access_token);
    // Positive case: the probe, which asks the session's state, answers a live session.
    expect((await session.rpc("session_state")).data).toBe("live");
    for (const client of [anon, session, admin]) {
      for (const [schema, name, args] of [
        ["private", "account_stopped", { p_user_id: a.id }],
        ["guard", "session_status", {}],
      ] as const) {
        expect((await client.rpc(name, args)).error, name).not.toBeNull();
        expect((await client.schema(schema).rpc(name, args)).error, `${schema}.${name}`).not.toBeNull();
      }
    }
  });
});
