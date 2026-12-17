import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRedirectUrl } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { cookieHeader, PAGE_HEADERS, signIn, withJar, type Jar, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG, type TestUser } from "./helpers";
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
