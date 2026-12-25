import { randomUUID } from "node:crypto";

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRedirectUrl } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { z } from "zod";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { cookieOptions } from "@/lib/supabase/cookie-options";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { cookieHeader, PAGE_HEADERS, signIn, withJar, type Jar, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { mailAfter } from "./mail";
import { getJobForItem, makeDue, NO_CORRECTION, NOTES_ONLY } from "./queue-helpers";
import { SEALED_LABEL } from "./sealed-files";
import { totp, wrongCode } from "./totp";

/** Bytes of a sealed file's shape, which no key opens: what the bucket takes since USE-143, for probes that never read a file. */
const SEALED_BYTES = Buffer.concat([Buffer.from([1]), Buffer.alloc(28)]);

// The authenticator app as a second step at sign-in (USE-49): the real server
// functions, the real proxy and the real database rules, with real code
// sign-ins and app codes computed here (./totp.ts). Account A turns the
// second step on; account B has none. A1 is a session of A that has given
// only the email code: it reaches nothing, through the app, the Data API,
// GraphQL or storage, while A's complete session and B's reach everything,
// and nothing of A's touches B's.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { proxy } = await import("@/proxy");
const second = await import("@/lib/auth/second-step");
const { verifyAppCode, signOutEverywhere } = await import("@/lib/auth/actions");
const tokens = await import("@/lib/tokens/manage");
const settings = await import("@/lib/settings/manage");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { GET: itemsRoute } = await import("@/app/api/items/route");
const { GET: itemRoute } = await import("@/app/api/items/[id]/route");
const { POST: searchRoute } = await import("@/app/api/search/route");
const { GET: exportPlanRoute } = await import("@/app/api/export/route");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const SITE = "https://tuckaway.example";
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const TABLES = ["items", "item_content", "item_embeddings", "capture_tokens", "usage", "user_settings", "imports", "item_deletions"] as const;
const REFUSED = "second_factor_required";

type StoredSession = { access_token: string; refresh_token: string; expires_at: number };
type WithFactor = SessionUser & { key: string; factorId: string };

/** The session the jar's cookies hold. */
function sessionOf(jar: Jar): StoredSession {
  const names = [...jar.keys()].filter((name) => /-auth-token(\.\d+)?$/.test(name)).sort();
  if (names.length === 0) throw new Error("no session cookie");
  const encoded = names.map((name) => jar.get(name)).join("");
  return JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString("utf8")) as StoredSession;
}

function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
}

/** A client that sends exactly this access token and never renews it. */
function withToken(accessToken: string): SupabaseClient {
  return createClient(local.url, local.anonKey, { ...options, global: { headers: { Authorization: `Bearer ${accessToken}` } } });
}

/** The sign-in service's own client on a jar's session, as the app's server makes it. */
function serviceClient(jar: Jar) {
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

/** A plain client signed in with an email code, as someone calling the sign-in service directly would be. */
async function signedInClient(user: TestUser): Promise<SupabaseClient> {
  const email = (await admin.auth.admin.getUserById(user.id)).data.user?.email;
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: email! });
  const client = createClient(local.url, local.anonKey, options);
  const { error } = await client.auth.verifyOtp({ email: email!, token: link.data.properties!.email_otp, type: "email" });
  if (error) throw new Error(`sign in: ${error.message}`);
  return client;
}

/** Turn the authenticator app on through the app's own server functions, from this jar's fresh session. */
async function turnOn(user: SessionUser): Promise<WithFactor> {
  const started = await withJar(user.jar, () => second.startSecondStep(user.id));
  if (!started.ok) throw new Error(`start: ${started.error}`);
  const confirmed = await withJar(user.jar, () => second.confirmSecondStep(user.id, started.factorId, totp(started.key)));
  if (!confirmed.ok) throw new Error(`confirm: ${confirmed.error}`);
  return { ...user, key: started.key, factorId: started.factorId };
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

/** Where a server function that ended in `redirect()` was sending the browser. */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT;")) return digest.split(";")[2];
    throw error;
  }
  throw new Error("no redirect");
}

async function counts(userId: string): Promise<{ sessions: number; factors: number; verified: number }> {
  const [row] = await sql`
    select (select count(*)::int from auth.sessions where user_id = ${userId}) as sessions,
           (select count(*)::int from auth.mfa_factors where user_id = ${userId}) as factors,
           (select count(*)::int from auth.mfa_factors where user_id = ${userId} and status = 'verified') as verified`;
  return { sessions: row.sessions, factors: row.factors, verified: row.verified };
}

/** Every row the account has in the tables users can reach, as a fingerprint. */
async function rows(userId: string): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of TABLES) {
    const [{ n }] = await sql`select count(*)::int as n from ${sql("public." + table)} where user_id = ${userId}`;
    result[table] = n;
  }
  const [{ files }] = await sql`select count(*)::int as files from storage.objects where bucket_id = 'items' and name like ${`${userId}/%`}`;
  result.files = files;
  return result;
}

/**
 * Everything a session's token would be used for, in one go: every table
 * signed-in users can reach (read, and writes that would change nothing even
 * when allowed), every API function, GraphQL and storage. Each entry is what
 * that call met: an error code, or how it went.
 */
async function reach(client: SupabaseClient, token: string, own: TestUser, other: TestUser): Promise<Record<string, string>> {
  const met: Record<string, string> = {};
  const code = (answer: { error: { code?: string } | null; data?: unknown }, ok: string) => answer.error?.code ?? ok;
  for (const table of TABLES) {
    const read = await client.from(table).select("user_id").eq("user_id", own.id);
    met[`${table} select`] = read.error?.code ?? `rows ${read.data?.length}`;
    // Writes aimed at the other account: refused or matching nothing when allowed at all.
    met[`${table} insert`] = code(await client.from(table).insert({ user_id: other.id }), "inserted");
    met[`${table} update`] = code(await client.from(table).update({ user_id: own.id }).eq("user_id", other.id), "ok");
    met[`${table} delete`] = code(await client.from(table).delete().eq("user_id", other.id), "ok");
  }
  const fresh = randomUUID();
  const none = { p_title: [], p_about: [], p_text: [], p_note: [], p_link: [] };
  met.search_sealed_items = code(await client.rpc("search_sealed_items", { ...none, p_embedding: null, p_embedding_model: null, p_min_similarity: 0, p_strong_similarity: null, p_limit: 5 }), "ok");
  met.retry_item = code(await client.rpc("retry_item", { p_item_id: fresh }), "ok");
  met.analyze_item = code(await client.rpc("analyze_item", { p_item_id: fresh }), "ok");
  met.correct_item = code(await client.rpc("correct_item", { ...NO_CORRECTION, p_item_id: fresh }), "ok");
  met.delete_item = code(await client.rpc("delete_item", { p_item_id: fresh }), "ok");
  met.check_import = code(await client.rpc("check_import", { p_import_id: fresh }), "ok");
  met.import_backlog = code(await client.rpc("import_backlog"), "ok");
  met.record_search_embedding = code(await client.rpc("record_search_embedding", { p_tokens: 0 }), "ok");
  met.record_export_images = code(await client.rpc("record_export_images", { p_count: 0, p_cap: 0 }), "ok");
  met.ai_budget_for_me = code(await client.rpc("ai_budget_for_me"), "ok");
  const probe = await client.rpc("session_state");
  met.session_state = probe.error?.code ?? String(probe.data);
  const graphql = await fetch(`${local.url}/graphql/v1`, {
    method: "POST",
    headers: { apikey: local.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: "{ __typename }" }),
  });
  const graphqlBody = await graphql.text();
  met.graphql = graphql.status === 401 && graphqlBody.includes(REFUSED) ? REFUSED : `status ${graphql.status}`;
  const bucket = client.storage.from("items");
  const list = await bucket.list(own.id);
  met["storage list"] = list.error ? "error" : `files ${list.data?.length}`;
  met["storage download"] = (await bucket.download(own.filePath)).error ? "error" : "ok";
  // Signing a download link is refused for every session since USE-130, so a
  // read of the file's details stands in for it.
  met["storage info"] = (await bucket.info(own.filePath)).error ? "error" : "ok";
  // Of a sealed file's shape and label: the only one the bucket takes (USE-143).
  const uploaded = await bucket.upload(`${own.id}/${fresh}.png`, SEALED_BYTES, { contentType: SEALED_LABEL });
  met["storage upload"] = uploaded.error ? "error" : "ok";
  if (!uploaded.error) await admin.storage.from("items").remove([`${own.id}/${fresh}.png`]);
  const removed = await bucket.remove([`${own.id}/${randomUUID()}.png`]);
  met["storage remove"] = removed.error ? "error" : `removed ${removed.data?.length}`;
  return met;
}

/** What every call above meets for a session that has given only the email code. */
function refusedEverywhere(met: Record<string, string>) {
  for (const [what, outcome] of Object.entries(met)) {
    if (what.startsWith("storage")) expect(outcome, what).toMatch(/^(error|files 0|removed 0)$/);
    else expect(outcome, what).toBe(REFUSED);
  }
}

/** A session that reaches the account: nothing meets the refusal, its own rows and file are there. */
function servedEverywhere(met: Record<string, string>) {
  for (const [what, outcome] of Object.entries(met)) expect(outcome, what).not.toBe(REFUSED);
  expect(met["items select"]).toBe("rows 2");
  expect(met["capture_tokens select"]).toBe("rows 1");
  expect(met.session_state).toBe("live");
  expect(met.graphql).toBe("status 200");
  expect(met["storage list"]).toBe("files 1");
  expect(met["storage info"]).toBe("ok");
  // Refused for every session since USE-133 (threat 239), so it says nothing
  // about this one; the listing and the look-up above do.
  expect(met["storage download"]).toBe("error");
}

function pageRequest(path: string, jar: Jar, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): NextRequest {
  return new NextRequest(`${SITE}${path}`, { method: init.method, headers: { cookie: cookieHeader(jar), ...init.headers }, body: init.body });
}

/** The cookies the proxy passes on to the page or endpoint, as a jar. */
function passedOn(response: Response, jar: Jar): Jar {
  const header = response.headers.get("x-middleware-request-cookie");
  if (header === null) return new Map(jar);
  return new Map(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as [string, string]),
  );
}

let a: WithFactor;
let b: SessionUser;
const extra: TestUser[] = [];
let logged: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("alice"), createUserWithData("bob")]);
  await parkQueuedJobs(userA, userB);
  const [signedA, signedB] = await Promise.all([signIn(userA), signIn(userB)]);
  a = await turnOn(signedA);
  b = signedB;
});

beforeEach(() => {
  logged?.mockRestore();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(async () => {
  logged?.mockRestore();
  await Promise.all([a, b, ...extra].map((user) => deleteUser(user)));
  await sql.end();
});

/** A fresh account with data, kept for clean-up. */
async function account(name: string): Promise<TestUser> {
  const user = await createUserWithData(name);
  await parkQueuedJobs(user);
  extra.push(user);
  return user;
}

/** The account's address, as the owner types it into the README's step. */
async function addressOf(user: { id: string }): Promise<string> {
  const [row] = await sql`select email from auth.users where id = ${user.id}`;
  return row.email as string;
}

/** README, "If you lose your authenticator app", step 1, as the SQL Editor runs it (as postgres): the function's answer. */
async function removeByAddress(address: string | null): Promise<string> {
  const [row] = await sql`select private.remove_authenticator(${address}) as answer`;
  return row.answer as string;
}

describe("a session that has given only the email code (A1)", () => {
  it("reaches nothing of A's through the Data API, GraphQL or storage, while A's complete session and B's reach everything", async () => {
    const a1 = await signIn(a);
    const a1Token = sessionOf(a1.jar).access_token;
    expect(claimsOf(a1Token).aal).toBe("aal1");
    const before = { a: await rows(a.id), b: await rows(b.id) };

    refusedEverywhere(await reach(withToken(a1Token), a1Token, a, b));
    expect({ a: await rows(a.id), b: await rows(b.id) }).toEqual(before);

    // Positive cases: A's complete session, and B's, which has no authenticator app.
    const complete = sessionOf(a.jar).access_token;
    expect(claimsOf(complete).aal).toBe("aal2");
    servedEverywhere(await reach(withToken(complete), complete, a, b));
    const bToken = sessionOf(b.jar).access_token;
    servedEverywhere(await reach(withToken(bToken), bToken, b, a));
    // Neither touched the other's rows. (Their own may count a search: the reads above are allowed to.)
    expect((await rows(b.id)).items).toBe(before.b.items);
    expect((await rows(a.id)).items).toBe(before.a.items);
  });

  it("is sent to the app-code step from every page, the sign-in page included, remembering the page", async () => {
    const a1 = await signIn(a);
    for (const path of ["/", "/settings", `/items/${a.itemId}`, "/import", "/export", "/share?id=0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", "/sign-in"]) {
      const to = new URL(getRedirectUrl(await proxy(pageRequest(path, a1.jar)))!);
      expect(to.pathname, path).toBe("/sign-in/app-code");
      if (path !== "/" && path !== "/sign-in") expect(to.searchParams.get("next"), path).toBe(path);
    }
    // The app-code step itself is let in, with the session's cookies.
    expect((await proxy(pageRequest("/sign-in/app-code?next=%2Fsettings", a1.jar))).headers.get("x-middleware-next")).toBe("1");
    // A's complete session passes everywhere, and is sent on from the app-code step.
    for (const path of ["/", "/settings", "/api/items"]) expect((await proxy(pageRequest(path, a.jar))).headers.get("x-middleware-next"), path).toBe("1");
    expect(new URL(getRedirectUrl(await proxy(pageRequest("/sign-in/app-code?next=%2Fsettings", a.jar)))!).pathname).toBe("/settings");
  });

  it("gets 401 from every endpoint through the proxy", async () => {
    const a1 = await signIn(a);
    for (const path of ["/api/items", `/api/items/${a.itemId}`, "/api/search", "/api/session", "/api/export", "/api/export/items", "/api/export/links", "/api/imports"]) {
      const response = await proxy(pageRequest(path, a1.jar, { headers: { "sec-fetch-site": "same-origin" } }));
      expect(response.status, path).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    }
  });

  it("saves nothing through the capture endpoints, while A's capture token on the same request still saves", async () => {
    const a1 = await signIn(a);
    const issued = await withJar(a.jar, () => tokens.createToken(a.id, "shortcut"));
    if (!issued.ok) throw new Error(`issue: ${issued.error}`);
    const id = randomUUID();
    // The upload carries the image itself (USE-101).
    for (const [path, type, body, route] of [
      ["/api/capture", "application/json", JSON.stringify({ id, kind: "note", note: "from an email-code session" }), captureRoute],
      [`/api/capture/upload?id=${id}`, "image/png", "image bytes, not read before the session is", uploadRoute],
    ] as const) {
      const request = (headers: Record<string, string> = {}) =>
        pageRequest(path, a1.jar, { method: "POST", headers: { host: "tuckaway.example", origin: SITE, "content-type": type, ...headers }, body });
      // Through the proxy: passed on, without the session's cookies.
      const gate = await proxy(request());
      expect(gate.headers.get("x-middleware-next")).toBe("1");
      const sent = passedOn(gate, a1.jar);
      expect([...sent.keys()].filter((name) => name.includes("-auth-token"))).toEqual([]);
      expect((await withJar(sent, () => route(request()))).status, path).toBe(401);
      // Past the proxy, with the cookies still on: the handler's own backstop.
      expect((await withJar(a1.jar, () => route(request()))).status, path).toBe(401);
    }
    expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);

    // The token is not a session: it keeps saving (decision 82).
    const tokenRequest = () =>
      new NextRequest(`${SITE}/api/capture`, {
        method: "POST",
        headers: { host: "tuckaway.example", "content-type": "application/json", authorization: `Bearer ${issued.token}`, cookie: cookieHeader(a1.jar) },
        body: JSON.stringify({ id, kind: "note", note: "saved with the token" }),
      });
    const gate = await proxy(tokenRequest());
    expect(gate.headers.get("x-middleware-next")).toBe("1");
    const saved = await withJar(passedOn(gate, a1.jar), () => captureRoute(tokenRequest()));
    expect(saved.status).toBe(201);
    expect((await admin.from("items").select("user_id, capture_token_id").eq("id", id).single()).data).toEqual({ user_id: a.id, capture_token_id: issued.id });
    await admin.from("items").delete().eq("id", id);
  });

  it("is refused as signed out by every server function, and creates no token", async () => {
    const a1 = await signIn(a);
    const before = await rows(a.id);
    const calls: [string, () => Promise<{ ok: boolean; error?: string }>][] = [
      ["createToken", () => tokens.createToken(a.id, "made by an email code")],
      ["listTokens", () => tokens.listTokens(a.id)],
      ["revokeToken", () => tokens.revokeToken(a.id, a.tokenId)],
      ["getSkipAiByDefault", () => settings.getSkipAiByDefault(a.id)],
      ["setSkipAiByDefault", () => settings.setSkipAiByDefault(a.id, true)],
      ["signOutEverywhere", () => signOutEverywhere(a.id)],
      ["readSecondStep", () => second.readSecondStep(a.id)],
      ["startSecondStep", () => second.startSecondStep(a.id)],
      ["confirmSecondStep", () => second.confirmSecondStep(a.id, a.factorId, totp(a.key))],
      ["cancelSecondStepSetup", () => second.cancelSecondStepSetup(a.id, a.factorId)],
      ["turnOffSecondStep", () => second.turnOffSecondStep(a.id, totp(a.key))],
    ];
    for (const [name, call] of calls) expect(await withJar(a1.jar, call), name).toEqual({ ok: false, error: "signed_out" });
    expect(await rows(a.id)).toEqual(before);
    expect((await counts(a.id)).verified).toBe(1);
    // Positive case: A's complete session lists the tokens.
    expect((await withJar(a.jar, () => tokens.listTokens(a.id))).ok).toBe(true);
  });

  it("gets the signed-out answer, never a server error, from each handler called past the proxy", async () => {
    const a1 = await signIn(a);
    const headers = { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": a.id };
    const calls: [string, () => Promise<Response>][] = [
      ["GET /api/items", () => itemsRoute(new NextRequest(`${SITE}/api/items`, { headers }))],
      ["GET /api/items/[id]", () => itemRoute(new NextRequest(`${SITE}/api/items/${a.itemId}`, { headers }), { params: Promise.resolve({ id: a.itemId }) })],
      ["POST /api/search", () => searchRoute(new NextRequest(`${SITE}/api/search`, { method: "POST", headers, body: JSON.stringify({ q: "title" }) }))],
      ["GET /api/export", () => exportPlanRoute(new NextRequest(`${SITE}/api/export`, { headers }))],
    ];
    for (const [name, call] of calls) {
      const response = await withJar(a1.jar, call);
      expect(response.status, name).toBe(401);
    }
    // Positive case: A's complete session is served.
    expect((await withJar(a.jar, () => itemsRoute(new NextRequest(`${SITE}/api/items`, { headers })))).status).toBe(200);
  });
});

describe("signing in with both codes", () => {
  it("gives a complete session after the app code, refuses a wrong one, and ends another device's unfinished sign-in", async () => {
    const one = await signIn(a);
    const two = await signIn(a);
    expect(await withJar(one.jar, () => verifyAppCode({}, form({ code: wrongCode(a.key), next: "/settings" })))).toEqual({ answer: "wrong" });
    expect(await withJar(one.jar, () => verifyAppCode({}, form({ code: "12345", next: "/settings" })))).toEqual({ answer: "format" });
    const twoSession = claimsOf(sessionOf(two.jar).access_token).session_id as string;

    expect(await redirectOf(() => withJar(one.jar, () => verifyAppCode({}, form({ code: ` ${totp(a.key).slice(0, 3)} ${totp(a.key).slice(3)} `, next: "/settings#sign-in" }))))).toBe("/settings#sign-in");
    const token = sessionOf(one.jar).access_token;
    expect(claimsOf(token).aal).toBe("aal2");
    expect((await withToken(token).from("items").select("id")).data?.length).toBe(2);

    // The service ends every session of the account below the app code: the second device's half-finished one.
    expect((await sql`select count(*)::int as n from auth.sessions where id = ${twoSession}`)[0].n).toBe(0);
    expect(await withJar(two.jar, () => verifyAppCode({}, form({ code: totp(a.key), next: "/" })))).toEqual({ answer: "ended" });
    // B is untouched throughout.
    expect((await withToken(sessionOf(b.jar).access_token).from("items").select("id")).data?.length).toBe(2);
  });

  it("renews the session after the app code, so a copy of its refresh token from before is refused once the reuse interval is over (threat 150)", async () => {
    // A copy of a half-finished sign-in's refresh token, as someone with the device could take.
    const half = await signIn(a);
    const copy = sessionOf(half.jar).refresh_token;
    const session = claimsOf(sessionOf(half.jar).access_token).session_id as string;
    expect(await redirectOf(() => withJar(half.jar, () => verifyAppCode({}, form({ code: totp(a.key), next: "/" }))))).toBe("/");
    const kept = sessionOf(half.jar);
    expect(claimsOf(kept.access_token).aal).toBe("aal2");
    expect(kept.refresh_token).not.toBe(copy);
    // The copy is presented after the service's 10 seconds for reuse.
    await sql`update auth.refresh_tokens set updated_at = updated_at - interval '11 seconds' where token = ${copy}`;
    const stolen = await createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: copy });
    expect(stolen.error?.code).toBe("refresh_token_already_used");
    expect(stolen.data.session).toBeNull();
    // The service then ends every refresh token of the session, so the owner's browser is signed out at its next renewal: seen, not silent.
    expect((await sql`select count(*)::int as n from auth.refresh_tokens where session_id = ${session} and not revoked`)[0].n).toBe(0);
    expect((await sql`select count(*)::int as n from auth.refresh_tokens where session_id = ${session}`)[0].n).toBeGreaterThanOrEqual(3);

    // The control, the check without the renewal: the copy gets the session the
    // check raised. If this fails, the service has changed how it treats a
    // used token, and the renewal should be looked at again.
    const control = await signIn(a);
    const controlCopy = sessionOf(control.jar).refresh_token;
    expect((await serviceClient(control.jar).auth.mfa.challengeAndVerify({ factorId: a.factorId, code: totp(a.key) })).error).toBeNull();
    await sql`update auth.refresh_tokens set updated_at = updated_at - interval '11 seconds' where token = ${controlCopy}`;
    const followed = await createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: controlCopy });
    expect(followed.error).toBeNull();
    expect(claimsOf(followed.data.session!.access_token).aal).toBe("aal2");
  });

  it("refuses an app code given more than 15 minutes after the email code: the database for a direct caller, the app before asking", async () => {
    // Someone calling the sign-in service directly: the trigger refuses, and nothing changes.
    const direct = await signedInClient(a);
    const directSession = claimsOf((await direct.auth.getSession()).data.session!.access_token).session_id as string;
    await sql`update auth.sessions set created_at = now() - interval '16 minutes' where id = ${directSession}`;
    const late = await direct.auth.mfa.challengeAndVerify({ factorId: a.factorId, code: totp(a.key) });
    expect(late.error?.status).toBe(500);
    expect((await sql`select aal::text from auth.sessions where id = ${directSession}`)[0].aal).toBe("aal1");
    expect((await direct.rpc("session_state")).error?.code).toBe(REFUSED);

    // The app: a token whose email code is 16 minutes old is answered "too late" without asking the service.
    const app = await signIn(a);
    const appSession = claimsOf(sessionOf(app.jar).access_token).session_id as string;
    await sql`update auth.sessions set created_at = now() - interval '16 minutes' where id = ${appSession}`;
    await sql`update auth.mfa_amr_claims set created_at = now() - interval '16 minutes', updated_at = now() - interval '16 minutes' where session_id = ${appSession}`;
    const { error } = await serviceClient(app.jar).auth.refreshSession();
    expect(error).toBeNull();
    expect(await withJar(app.jar, () => verifyAppCode({}, form({ code: totp(a.key), next: "/" })))).toEqual({ answer: "too_late" });
    expect((await sql`select aal::text from auth.sessions where id = ${appSession}`)[0].aal).toBe("aal1");
  });
});

describe("a copy of a session's refresh token from before a later code check (threat 150)", () => {
  // The service's check issues its token as the successor of the session's
  // FIRST refresh token (`updateMFASessionAndClaims`, `FindTokenBySessionID`,
  // oldest first), so every code check, not only the sign-in's, would let a
  // copy of that first token back in. The app renews the session after each.

  /** Present the copy as its holder would, after the service's 10 seconds for reuse. */
  async function presentLater(copy: string) {
    await sql`update auth.refresh_tokens set updated_at = updated_at - interval '11 seconds' where token = ${copy}`;
    return createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: copy });
  }

  async function activeTokens(session: string): Promise<number> {
    return (await sql`select count(*)::int as n from auth.refresh_tokens where session_id = ${session} and not revoked`)[0].n;
  }

  /** A sign-in with both codes through the app, and a copy of its email-code-era refresh token. */
  async function completeWithCopy(user: TestUser, key: string): Promise<{ signedIn: SessionUser; copy: string; session: string }> {
    const signedIn = await signIn(user);
    const copy = sessionOf(signedIn.jar).refresh_token;
    const session = claimsOf(sessionOf(signedIn.jar).access_token).session_id as string;
    expect(await redirectOf(() => withJar(signedIn.jar, () => verifyAppCode({}, form({ code: totp(key), next: "/" }))))).toBe("/");
    return { signedIn, copy, session };
  }

  it("is refused after turning the authenticator app on", async () => {
    const nora = await account("nora");
    const here = await signIn(nora);
    const copy = sessionOf(here.jar).refresh_token;
    const session = claimsOf(sessionOf(here.jar).access_token).session_id as string;
    await turnOn(here);
    const stolen = await presentLater(copy);
    expect(stolen.error?.code).toBe("refresh_token_already_used");
    expect(await activeTokens(session)).toBe(0);
  });

  it("is refused after turning it off", async () => {
    const olive = await account("olive");
    const on = await turnOn(await signIn(olive));
    const { signedIn, copy, session } = await completeWithCopy(olive, on.key);
    expect(await withJar(signedIn.jar, () => second.turnOffSecondStep(olive.id, totp(on.key)))).toEqual({ ok: true });
    const stolen = await presentLater(copy);
    expect(stolen.error?.code).toBe("refresh_token_already_used");
    expect(await activeTokens(session)).toBe(0);
  });

  it("is refused after a turn-off whose removal failed once the other devices were signed out", async () => {
    const pia = await account("pia");
    const on = await turnOn(await signIn(pia));
    const { signedIn, copy, session } = await completeWithCopy(pia, on.key);
    expect(await counts(pia.id)).toMatchObject({ sessions: 2, verified: 1 });
    // The removal refused for this one authenticator, as when another device signs in between the steps.
    const factorId = z.uuid().parse(on.factorId);
    await sql.unsafe(`create function private.use49_test_refuse_removal() returns trigger language plpgsql as $$ begin raise exception 'refused by the test'; end $$`);
    try {
      await sql.unsafe(`grant execute on function private.use49_test_refuse_removal() to supabase_auth_admin`);
      await sql.unsafe(`create trigger use49_test_refuse_removal before delete on auth.mfa_factors for each row when (old.id = '${factorId}') execute function private.use49_test_refuse_removal()`);
      expect(await withJar(signedIn.jar, () => second.turnOffSecondStep(pia.id, totp(on.key)))).toEqual({ ok: false, error: "failed_after_signout" });
    } finally {
      await sql.unsafe(`drop trigger if exists use49_test_refuse_removal on auth.mfa_factors`);
      await sql.unsafe(`drop function if exists private.use49_test_refuse_removal()`);
    }
    // Still on, and the other device signed out.
    expect(await counts(pia.id)).toMatchObject({ sessions: 1, verified: 1 });
    const stolen = await presentLater(copy);
    expect(stolen.error?.code).toBe("refresh_token_already_used");
    expect(await activeTokens(session)).toBe(0);
  });
});

describe("turning the authenticator app on", () => {
  it("is refused at the database from a session made more than 15 minutes ago: the authenticator stays unverified", async () => {
    const carol = await account("carol");
    const client = await signedInClient(carol);
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (enrolled.error) throw enrolled.error;
    const session = claimsOf((await client.auth.getSession()).data.session!.access_token).session_id as string;
    await sql`update auth.sessions set created_at = now() - interval '16 minutes' where id = ${session}`;
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    expect(verified.error?.status).toBe(500);
    expect(await counts(carol.id)).toMatchObject({ factors: 1, verified: 0 });
    // The app asks for a recent sign-in before it makes a key at all.
    const old = await signIn(carol);
    const oldSession = claimsOf(sessionOf(old.jar).access_token).session_id as string;
    await sql`update auth.mfa_amr_claims set updated_at = now() - interval '11 minutes' where session_id = ${oldSession}`;
    await serviceClient(old.jar).auth.refreshSession();
    expect(await withJar(old.jar, () => second.startSecondStep(carol.id))).toEqual({ ok: false, error: "too_old" });
  });

  it("works within the time: this account's other sessions end, and the other account's do not", async () => {
    const dave = await account("dave");
    const [here, elsewhere] = [await signIn(dave), await signIn(dave)];
    const before = { dave: await counts(dave.id), b: await counts(b.id), bRows: await rows(b.id) };
    expect(before.dave.sessions).toBeGreaterThanOrEqual(3);

    // An unfinished setup first: the next one removes it and says so.
    const first = await withJar(here.jar, () => second.startSecondStep(dave.id));
    if (!first.ok) throw new Error(first.error);
    expect(first.replacedUnfinished).toBe(false);
    expect(first.qrSvg).toMatch(/^<\?xml|^<svg/);
    expect(first.link).toMatch(/^otpauth:\/\/totp\//);
    expect(new URL(first.link!).searchParams.get("secret")).toBe(first.key);
    const started = await withJar(here.jar, () => second.startSecondStep(dave.id));
    if (!started.ok) throw new Error(started.error);
    expect(started.replacedUnfinished).toBe(true);
    expect(started.key).not.toBe(first.key);
    expect(await counts(dave.id)).toMatchObject({ factors: 1, verified: 0 });
    // The replaced setup's codes do not turn it on.
    expect(await withJar(here.jar, () => second.confirmSecondStep(dave.id, first.factorId, totp(first.key)))).toEqual({ ok: false, error: "setup_gone" });
    expect(await withJar(here.jar, () => second.confirmSecondStep(dave.id, started.factorId, wrongCode(started.key)))).toEqual({ ok: false, error: "wrong" });

    expect(await withJar(here.jar, () => second.confirmSecondStep(dave.id, started.factorId, totp(started.key)))).toEqual({ ok: true });
    // Only this session is left of the account's; the other account's are as they were.
    expect(await counts(dave.id)).toEqual({ sessions: 1, factors: 1, verified: 1 });
    expect(await counts(b.id)).toEqual(before.b);
    expect(await rows(b.id)).toEqual(before.bRows);
    expect((await withToken(sessionOf(elsewhere.jar).access_token).from("items").select("id")).error?.code).toBe("session_ended");
    expect(await withJar(here.jar, () => second.readSecondStep(dave.id))).toMatchObject({ ok: true, status: { on: true } });
    // Once on, it is on: another setup is refused.
    expect(await withJar(here.jar, () => second.startSecondStep(dave.id))).toEqual({ ok: false, error: "already_on" });
  });

  it("is not changed by a page drawn for another account, or a request from another site", async () => {
    const erin = await account("erin");
    const mine = await signIn(erin);
    expect(await withJar(mine.jar, () => second.startSecondStep(b.id))).toEqual({ ok: false, error: "account_changed" });
    expect(await withJar(mine.jar, () => second.startSecondStep(erin.id), { ...PAGE_HEADERS, origin: "https://evil.example", "sec-fetch-site": "cross-site" })).toEqual({ ok: false, error: "failed" });
    expect(await counts(erin.id)).toMatchObject({ factors: 0 });
  });
});

describe("one authenticator per account", () => {
  it("refuses a second authenticator becoming verified, even from a complete session through the sign-in service", async () => {
    const mona = await account("mona");
    const on = await turnOn(await signIn(mona));
    // The complete session, used directly against the sign-in service.
    const client = createClient(local.url, local.anonKey, options);
    const stored = sessionOf(on.jar);
    await client.auth.setSession({ access_token: stored.access_token, refresh_token: stored.refresh_token });
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Second app", issuer: "Tuckaway" });
    if (enrolled.error) throw enrolled.error;
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
    expect(verified.error?.status).toBe(500);
    expect(await counts(mona.id)).toMatchObject({ factors: 2, verified: 1 });
    // Positive case: the session still reaches the account, with the first authenticator's code.
    expect((await client.rpc("session_state")).data).toBe("live");
  });
});

describe("removing the authenticator app", () => {
  /** Every app code the account's sessions gave, made older than 5 minutes. */
  async function ageAppCodes(userId: string) {
    await sql`update auth.mfa_amr_claims c set updated_at = now() - interval '6 minutes'
      from auth.sessions s where c.session_id = s.id and s.user_id = ${userId} and c.authentication_method = 'totp'`;
  }

  /** A plain client on the session a jar holds, as someone calling the sign-in service directly. */
  async function directClient(jar: Jar): Promise<SupabaseClient> {
    const client = createClient(local.url, local.anonKey, options);
    const stored = sessionOf(jar);
    const { error } = await client.auth.setSession({ access_token: stored.access_token, refresh_token: stored.refresh_token });
    if (error) throw new Error(`set session: ${error.message}`);
    return client;
  }

  it("is refused through the sign-in service unless the removing session is the account's only one and gave a code itself in the last 5 minutes", async () => {
    const frank = await account("frank");
    const on = await turnOn(await signIn(frank));
    const client = await directClient(on.jar);
    // The code that turned it on was given just now: make it older than 5 minutes.
    await ageAppCodes(frank.id);
    const refused = await client.auth.mfa.unenroll({ factorId: on.factorId });
    expect(refused.error?.status).toBe(500);
    expect(await counts(frank.id)).toMatchObject({ sessions: 1, verified: 1 });

    // Positive case: the account's one session gives a code, then removes it.
    const before = await counts(frank.id);
    expect((await client.auth.mfa.challengeAndVerify({ factorId: on.factorId, code: totp(on.key) })).error).toBeNull();
    expect((await client.auth.mfa.unenroll({ factorId: on.factorId })).error).toBeNull();
    expect(await counts(frank.id)).toEqual({ ...before, factors: 0, verified: 0 });
  });

  it("is refused to a second complete session riding a code the owner gave elsewhere, before and after it signs the others out (QA's sequence)", async () => {
    const olga = await account("olga");
    const owner = await turnOn(await signIn(olga));
    // A complete session taken from another device long ago: it gave its app code more than 5 minutes back.
    const taken = await signIn(olga);
    expect(await redirectOf(() => withJar(taken.jar, () => verifyAppCode({}, form({ code: totp(owner.key), next: "/" }))))).toBe("/");
    await ageAppCodes(olga.id);
    const thief = await directClient(taken.jar);

    // The owner gives a code on their own device, then the other session tries to remove the authenticator.
    expect((await serviceClient(owner.jar).auth.mfa.challengeAndVerify({ factorId: owner.factorId, code: totp(owner.key) })).error).toBeNull();
    expect((await thief.auth.mfa.unenroll({ factorId: owner.factorId })).error?.status).toBe(500);
    expect(await counts(olga.id)).toMatchObject({ sessions: 2, verified: 1 });

    // It signs every other session out, the owner's included, and is the account's only one: still refused without a code of its own.
    expect((await thief.auth.signOut({ scope: "others" })).error).toBeNull();
    expect(await counts(olga.id)).toMatchObject({ sessions: 1, verified: 1 });
    expect((await thief.auth.mfa.unenroll({ factorId: owner.factorId })).error?.status).toBe(500);
    expect(await counts(olga.id)).toMatchObject({ sessions: 1, factors: 1, verified: 1 });
  });

  it("turns off through the app with a current code, signing the other sessions out, and refuses a wrong one", async () => {
    const gina = await account("gina");
    const on = await turnOn(await signIn(gina));
    // Another device, signed in with both codes.
    const other = await signIn(gina);
    expect(await redirectOf(() => withJar(other.jar, () => verifyAppCode({}, form({ code: totp(on.key), next: "/" }))))).toBe("/");
    // No code from either session in the last 5 minutes: the app must check one itself.
    await ageAppCodes(gina.id);
    const bBefore = { counts: await counts(b.id), rows: await rows(b.id) };
    expect(await withJar(on.jar, () => second.turnOffSecondStep(gina.id, wrongCode(on.key)))).toEqual({ ok: false, error: "wrong" });
    expect(await withJar(on.jar, () => second.turnOffSecondStep(gina.id, "12345"))).toEqual({ ok: false, error: "wrong" });
    expect(await counts(gina.id)).toEqual({ sessions: 2, factors: 1, verified: 1 });

    expect(await withJar(on.jar, () => second.turnOffSecondStep(gina.id, totp(on.key)))).toEqual({ ok: true });
    // Only the session that turned it off is left; the other device is signed out.
    expect(await counts(gina.id)).toEqual({ sessions: 1, factors: 0, verified: 0 });
    expect((await withToken(sessionOf(other.jar).access_token).from("items").select("id")).error?.code).toBe("session_ended");
    expect((await withToken(sessionOf(on.jar).access_token).from("items").select("id")).data?.length).toBe(2);
    expect(await withJar(on.jar, () => second.turnOffSecondStep(gina.id, totp(on.key)))).toEqual({ ok: false, error: "already_off" });
    // Another account's sessions and rows are untouched.
    expect(await counts(b.id)).toEqual(bBefore.counts);
    expect(await rows(b.id)).toEqual(bBefore.rows);
    // A new email-code session reaches everything again.
    const fresh = await signIn(gina);
    expect((await withToken(sessionOf(fresh.jar).access_token).from("items").select("id")).data?.length).toBe(2);
  });

  it("is refused through the secret key's delete-factor call, works with the owner's private.remove_authenticator as postgres, and lets the account be deleted", async () => {
    const hank = await account("hank");
    const on = await turnOn(await signIn(hank));
    const bBefore = await counts(b.id);
    // A lost phone: no code from it in the last 5 minutes.
    await ageAppCodes(hank.id);
    const viaKey = await admin.auth.admin.mfa.deleteFactor({ id: on.factorId, userId: hank.id });
    expect(viaKey.error).not.toBeNull();
    expect(await counts(hank.id)).toMatchObject({ verified: 1 });

    // README, "If you lose your authenticator app", step 1, in the SQL Editor (which runs as postgres).
    expect(await removeByAddress(await addressOf(hank))).toBe("removed");
    expect(await counts(hank.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await counts(b.id)).toEqual(bBefore);
    // An email code is then enough.
    const back = await signIn(hank);
    expect((await withToken(sessionOf(back.jar).access_token).from("items").select("id")).data?.length).toBe(2);

    // An account with a verified authenticator can be deleted, with no recent code.
    const ivy = await account("ivy");
    await turnOn(await signIn(ivy));
    await signIn(ivy);
    await ageAppCodes(ivy.id);
    const deleted = await admin.auth.admin.deleteUser(ivy.id);
    expect(deleted.error).toBeNull();
    expect((await sql`select count(*)::int as n from auth.users where id = ${ivy.id}`)[0].n).toBe(0);
  });

  // The README shows these two statements by id under step 1 until the owner
  // has pushed USE-222's migration. The follow-up that drops them from the
  // README drops this test too.
  it("the README's steps from before USE-222's upgrade: the two statements by id, as postgres, remove it and end every session", async () => {
    const hal = await account("hal");
    await turnOn(await signIn(hal));
    const bBefore = await counts(b.id);
    await ageAppCodes(hal.id);

    await sql.begin(async (tx) => {
      await tx`delete from auth.mfa_factors where user_id = ${hal.id}`;
      await tx`delete from auth.sessions where user_id = ${hal.id}`;
    });
    expect(await counts(hal.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await counts(b.id)).toEqual(bBefore);
    // An email code is then enough.
    const back = await signIn(hal);
    expect((await withToken(sessionOf(back.jar).access_token).from("items").select("id")).data?.length).toBe(2);
  });
});

describe("the rules themselves", () => {
  /** The three answers for these claims, asked as the database owner inside a transaction that is rolled back. */
  async function rules(claims: Record<string, unknown>): Promise<{ given: boolean; allowed: boolean; state: string }> {
    let answer: { given: boolean; allowed: boolean; state: string } | undefined;
    await sql
      .begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`;
        [answer] = (await tx`select guard.second_factor_given() as given, guard.request_allowed() as allowed, public.session_state() as state`) as unknown as [typeof answer];
        throw new Error("rollback");
      })
      .catch((error: Error) => {
        if (error.message !== "rollback") throw error;
      });
    return answer!;
  }

  async function liveSession(userId: string): Promise<string> {
    const [row] = await sql`select id from auth.sessions where user_id = ${userId} order by created_at desc limit 1`;
    return row.id;
  }

  it("pass everyone who is not a signed-in user", async () => {
    for (const claims of [{ role: "anon" }, { role: "service_role" }, {}]) expect(await rules(claims)).toEqual({ given: true, allowed: true, state: "live" });
  });

  it("pass an account with no authenticator at aal1, and fail one with a verified authenticator at aal1 or with no level", async () => {
    const bSession = await liveSession(b.id);
    expect(await rules({ role: "authenticated", sub: b.id, session_id: bSession, aal: "aal1" })).toEqual({ given: true, allowed: true, state: "live" });
    const aSession = await liveSession(a.id);
    expect(await rules({ role: "authenticated", sub: a.id, session_id: aSession, aal: "aal1" })).toEqual({ given: false, allowed: false, state: REFUSED });
    expect(await rules({ role: "authenticated", sub: a.id, session_id: aSession })).toEqual({ given: false, allowed: false, state: REFUSED });
    expect(await rules({ role: "authenticated", sub: a.id, session_id: aSession, aal: "AAL2" })).toEqual({ given: false, allowed: false, state: REFUSED });
    expect(await rules({ role: "authenticated", sub: a.id, session_id: aSession, aal: "aal2" })).toEqual({ given: true, allowed: true, state: "live" });
    // An ended session is "ended" first, whatever its level.
    expect(await rules({ role: "authenticated", sub: a.id, session_id: randomUUID(), aal: "aal2" })).toEqual({ given: true, allowed: false, state: "ended" });
  });

  it("pass an account whose only authenticator is unverified, and are not moved by another account's", async () => {
    const jack = await account("jack");
    const client = await signedInClient(jack);
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (enrolled.error) throw enrolled.error;
    const jackSession = await liveSession(jack.id);
    expect(await rules({ role: "authenticated", sub: jack.id, session_id: jackSession, aal: "aal1" })).toEqual({ given: true, allowed: true, state: "live" });
    // B has none, while A has a verified one: B is not moved by A's.
    expect(await rules({ role: "authenticated", sub: b.id, session_id: await liveSession(b.id) })).toMatchObject({ given: true, state: "live" });
  });
});

describe("the worker and capture tokens with the authenticator app on", () => {
  it("processes A's note and A's token capture with the service role, as before", async () => {
    const issued = await withJar(a.jar, () => tokens.createToken(a.id, "worker check"));
    if (!issued.ok) throw new Error(issued.error);
    const id = randomUUID();
    const request = new NextRequest(`${SITE}/api/capture`, {
      method: "POST",
      headers: { host: "tuckaway.example", "content-type": "application/json", authorization: `Bearer ${issued.token}` },
      body: JSON.stringify({ id, kind: "note", note: "a note saved with a token" }),
    });
    expect((await withJar(undefined, () => captureRoute(request))).status).toBe(201);
    // Only this job is due: this file runs alone on the stack (tests/db/stack-alone.json), and its own accounts' other jobs are parked.
    await parkQueuedJobs(a, b, ...extra);
    await makeDue((await getJobForItem(id)).id);
    const createAi = () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake" }));
    const result = await runWorker({ queue: createQueue(admin), createAi, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger(() => {}), enrichers: NOTES_ONLY });
    expect(result.done).toBeGreaterThanOrEqual(1);
    expect((await admin.from("items").select("status").eq("id", id).single()).data?.status).toBe("ready");
    await admin.from("items").delete().eq("id", id);
  });
});

describe("one account's authenticator and the other account", () => {
  it("leaves the other account's sessions and authenticators alone through enrol, verify, removal and the owner's removal by address", async () => {
    const kim = await account("kim");
    const lee = await account("lee");
    const leeSignedIn = await signIn(lee);
    const leeOn = await turnOn(leeSignedIn);
    const leeBefore = await counts(lee.id);
    const leeToken = sessionOf(leeOn.jar).access_token;

    const kimSignedIn = await signIn(kim);
    const started = await withJar(kimSignedIn.jar, () => second.startSecondStep(kim.id));
    if (!started.ok) throw new Error(started.error);
    expect(await counts(lee.id)).toEqual(leeBefore);
    expect((await withJar(kimSignedIn.jar, () => second.confirmSecondStep(kim.id, started.factorId, totp(started.key)))).ok).toBe(true);
    expect(await counts(lee.id)).toEqual(leeBefore);
    expect(await withJar(kimSignedIn.jar, () => second.turnOffSecondStep(kim.id, totp(started.key)))).toEqual({ ok: true });
    expect(await counts(lee.id)).toEqual(leeBefore);
    // On again, then removed by the owner, by Kim's address.
    await turnOn(await signIn(kim));
    expect(await counts(lee.id)).toEqual(leeBefore);
    expect(await removeByAddress(await addressOf(kim))).toBe("removed");
    expect(await counts(kim.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await counts(lee.id)).toEqual(leeBefore);
    // Lee's complete session still reaches Lee's items, and Kim's code never reaches Lee's authenticator.
    expect((await withToken(leeToken).from("items").select("id")).data?.length).toBe(2);
    const kimClient = await signedInClient(kim);
    const crossed = await kimClient.auth.mfa.challengeAndVerify({ factorId: leeOn.factorId, code: totp(leeOn.key) });
    expect(crossed.error).not.toBeNull();
    expect(await counts(lee.id)).toEqual(leeBefore);
    // Nor can Kim remove it.
    expect((await kimClient.auth.mfa.unenroll({ factorId: leeOn.factorId })).error).not.toBeNull();
    expect(await counts(lee.id)).toEqual(leeBefore);
  });
});

// USE-222 (decision 231): the owner removes a lost authenticator app by typing
// the account's address into private.remove_authenticator in the SQL Editor,
// in place of copying its id into two statements. It removes the apps and
// ends the sessions of exactly one account, through no API and with nothing
// sent, and changes nothing, saying why, for any other address. Run here as
// postgres, as the SQL Editor runs it, against accounts set up through the
// app's real server functions and the real sign-in service.
describe("the owner's removal by address, private.remove_authenticator (USE-222)", () => {
  /** The rows of the sign-in service's tables that hold the account's apps and sessions: ids and states, never a token. */
  async function signInRows(userId: string): Promise<{ sessions: unknown[]; factors: unknown[]; refresh_tokens: unknown[]; claims: unknown[] }> {
    const [row] = await sql`
      select (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'aal', s.aal) order by s.id), '[]') from auth.sessions s where s.user_id = ${userId}) as sessions,
             (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'status', f.status) order by f.id), '[]') from auth.mfa_factors f where f.user_id = ${userId}) as factors,
             (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'revoked', r.revoked) order by r.id), '[]') from auth.refresh_tokens r where r.user_id = ${userId}) as refresh_tokens,
             (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'method', c.authentication_method) order by c.id), '[]')
                from auth.mfa_amr_claims c join auth.sessions s on s.id = c.session_id where s.user_id = ${userId}) as claims`;
    return { sessions: row.sessions, factors: row.factors, refresh_tokens: row.refresh_tokens, claims: row.claims };
  }

  /**
   * What the removal must leave as it was: the account's own row, its capture
   * token's revocation, its sign-in email records, the sign-in log's entries
   * that name it, and the mail sent to its address, after giving a stray
   * message `waitMs` to arrive.
   */
  async function untouched(
    user: TestUser,
    waitMs: number,
  ): Promise<{ account: unknown; token_revoked_at: unknown; sign_in_emails: number; log_entries: number; mail: number }> {
    const [row] = await sql`
      select (select to_jsonb(u) from auth.users u where u.id = ${user.id}) as account,
             (select revoked_at from public.capture_tokens where id = ${user.tokenId}) as token_revoked_at,
             (select count(*)::int from private.sign_in_emails where user_id = ${user.id}) as sign_in_emails,
             (select count(*)::int from auth.audit_log_entries a
               where a.payload ->> 'actor_id' = ${user.id} or a.payload -> 'traits' ->> 'user_id' = ${user.id}) as log_entries`;
    return {
      account: row.account,
      token_revoked_at: row.token_revoked_at,
      sign_in_emails: row.sign_in_emails,
      log_entries: row.log_entries,
      mail: (await mailAfter(await addressOf(user), waitMs)).length,
    };
  }

  /** What a renewal with this refresh token answers: "session", or its error's code; never the session itself. */
  async function renewal(refreshToken: string): Promise<string> {
    const { data, error } = await createClient(local.url, local.anonKey, options).auth.refreshSession({ refresh_token: refreshToken });
    return error ? `error:${error.code ?? "none"}` : data.session ? "session" : "no session";
  }

  it("removes exactly one account's app and ends every session it has, given its address in capitals with spaces at either end, and sends nothing", async () => {
    // X: the app on, a second session that has given only the email code, and a capture token.
    const x = await account("remove-x");
    const xOn = await turnOn(await signIn(x));
    const xEmailOnly = await signIn(x);
    // Y: the app on, with a complete session and an email-code-only one.
    const y = await account("remove-y");
    const yOn = await turnOn(await signIn(y));
    const yEmailOnly = await signIn(y);
    // Z: no app, with sessions.
    const z = await account("remove-z");
    await signIn(z);
    expect(await counts(x.id)).toEqual({ sessions: 2, factors: 1, verified: 1 });
    expect(await counts(y.id)).toEqual({ sessions: 2, factors: 1, verified: 1 });
    expect(await counts(z.id)).toEqual({ sessions: 2, factors: 0, verified: 0 });

    const xSessions = [sessionOf(xOn.jar), sessionOf(xEmailOnly.jar)];
    const before = {
      x: { rows: await rows(x.id), untouched: await untouched(x, 0) },
      y: { rows: await rows(y.id), signIn: await signInRows(y.id) },
      z: { rows: await rows(z.id), signIn: await signInRows(z.id) },
    };
    expect(before.x.untouched).toMatchObject({ token_revoked_at: null });
    expect(before.x.untouched.account).not.toBeNull();

    expect(await removeByAddress(`  ${(await addressOf(x)).toUpperCase()} `)).toBe("removed");

    // X: no app and no session left, and nothing else of X's changed. The
    // service was never called, so it sent nothing and logged nothing.
    expect(await counts(x.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await signInRows(x.id)).toEqual({ sessions: [], factors: [], refresh_tokens: [], claims: [] });
    expect(await rows(x.id)).toEqual(before.x.rows);
    expect(await untouched(x, 1_500)).toEqual(before.x.untouched);
    for (const session of xSessions) expect((await withToken(session.access_token).from("items").select("id")).error?.code).toBe("session_ended");
    for (const session of xSessions) expect(await renewal(session.refresh_token)).toMatch(/^error:/);

    // Y and Z: as they were. Y's complete session still reaches its items,
    // and its email-code-only session still needs the app.
    expect(await rows(y.id)).toEqual(before.y.rows);
    expect(await signInRows(y.id)).toEqual(before.y.signIn);
    expect((await withToken(sessionOf(yOn.jar).access_token).from("items").select("id")).data?.length).toBe(2);
    expect((await withToken(sessionOf(yEmailOnly.jar).access_token).from("items").select("id")).error?.code).toBe(REFUSED);
    expect(await rows(z.id)).toEqual(before.z.rows);
    expect(await signInRows(z.id)).toEqual(before.z.signIn);

    // X signs in with an email code alone, reaches its items, and can turn the app on again.
    const back = await signIn(x);
    expect((await withToken(sessionOf(back.jar).access_token).from("items").select("id")).data?.length).toBe(2);
    await turnOn(back);
    expect(await counts(x.id)).toEqual({ sessions: 1, factors: 1, verified: 1 });
  });

  it("changes nothing, and says why, for an unknown address, one that isn't plain, one more than one account has, and an account with no app", async () => {
    // X: the app on, with two sessions.
    const x = await account("remove-keep");
    await turnOn(await signIn(x));
    await signIn(x);
    const address = await addressOf(x);
    // P: the app on, stored with an address that isn't plain (an apostrophe).
    const p = await account("remove-not-plain");
    await turnOn(await signIn(p));
    const notPlain = `apos'trophe-${randomUUID()}@example.test`;
    await sql`update auth.users set email = ${notPlain} where id = ${p.id}`;
    // Z: no app. J: only a setup started and never finished.
    const z = await account("remove-none");
    const j = await account("remove-unverified");
    const enrolled = await (await signedInClient(j)).auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (enrolled.error) throw new Error(`enroll: ${enrolled.error.code}`);
    expect(await counts(j.id)).toMatchObject({ factors: 1, verified: 0 });

    const everyone = [x, p, z, j];
    const state = async () => Promise.all(everyone.map(async (user) => ({ rows: await rows(user.id), signIn: await signInRows(user.id) })));
    const before = await state();
    expect(before[0].signIn.factors).toEqual([expect.objectContaining({ status: "verified" })]);
    expect(before[1].signIn.factors).toEqual([expect.objectContaining({ status: "verified" })]);

    const answers: [string | null, string][] = [
      [`remove-nobody-${randomUUID()}@example.test`, "not_found"],
      // Since USE-301 these are refused before any lookup: an id has no @.
      [x.id, "not_plain"],
      [null, "not_plain"],
      ["", "not_plain"],
      [notPlain, "not_plain"],
      [`ren${String.fromCodePoint(0xe9)}e-${randomUUID()}@example.test`, "not_plain"],
      [`zero${String.fromCodePoint(0x200b)}width-${randomUUID()}@example.test`, "not_plain"],
      [`two@at@${randomUUID()}.example.test`, "not_plain"],
      [`inner space-${randomUUID()} @example.test`, "not_plain"],
      [`\tleading-tab-${randomUUID()}@example.test`, "not_plain"],
      [`trailing-newline-${randomUUID()}@example.test\n`, "not_plain"],
      [`no-at-${randomUUID()}.example.test`, "not_plain"],
      [await addressOf(z), "no_authenticator"],
      // An app set up and never confirmed is never asked for, so it counts as none, and stays.
      [await addressOf(j), "no_authenticator"],
    ];
    for (const [given, answer] of answers) expect(await removeByAddress(given), JSON.stringify(given)).toBe(answer);
    expect(await state()).toEqual(before);

    // A second account row with X's address, as single sign-on would make one.
    const twin = randomUUID();
    await sql`insert into auth.users (instance_id, id, aud, role, email, is_sso_user, created_at, updated_at)
              values ('00000000-0000-0000-0000-000000000000', ${twin}, 'authenticated', 'authenticated', ${address}, true, now(), now())`;
    try {
      expect(await removeByAddress(address)).toBe("ambiguous");
    } finally {
      await sql`delete from auth.users where id = ${twin}`;
    }
    expect(await state()).toEqual(before);

    // Positive case: X alone, then again, which finds nothing to remove.
    expect(await removeByAddress(address)).toBe("removed");
    expect(await counts(x.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await removeByAddress(address)).toBe("no_authenticator");
    expect((await state()).slice(1)).toEqual(before.slice(1));
  });

  it("runs only as the database owner: through no API, with no key or session, and for no API role, the service's own role or the backup's", async () => {
    const [fn] = await sql`
      select p.prosecdef as definer, p.proconfig::text[] as config,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
        from pg_proc p where p.oid = 'private.remove_authenticator(text)'::regprocedure`;
    expect({ ...fn }).toEqual({ definer: false, config: ['search_path=""'], everyone: false });
    const named = await sql`
      select r.rolname, has_function_privilege(r.oid, p.oid, 'execute') as allowed, pg_has_role(r.oid, p.proowner, 'usage') as owners_rights
        from pg_roles r, pg_proc p
       where p.oid = 'private.remove_authenticator(text)'::regprocedure
         and r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin', 'authenticator', 'tuckaway_backup')
       order by 1`;
    expect(named.map((row) => ({ ...row }))).toEqual(
      ["anon", "authenticated", "authenticator", "service_role", "supabase_auth_admin", "tuckaway_backup"].map((rolname) => ({ rolname, allowed: false, owners_rights: false })),
    );
    // No other role but a superuser, or one that holds the owner's own rights.
    const others = await sql`
      select r.rolname from pg_roles r, pg_proc p
       where p.oid = 'private.remove_authenticator(text)'::regprocedure
         and has_function_privilege(r.oid, p.oid, 'execute') and not r.rolsuper and not pg_has_role(r.oid, p.proowner, 'usage')`;
    expect(others.map((row) => row.rolname)).toEqual([]);

    // X and Y with the app on: every caller of the Data API is refused, and nothing changes.
    const x = await account("remove-api");
    const xOn = await turnOn(await signIn(x));
    const y = await account("remove-api-other");
    const yOn = await turnOn(await signIn(y));
    const address = await addressOf(x);
    const before = { x: await signInRows(x.id), y: await signInRows(y.id) };
    const callers: Record<string, SupabaseClient> = {
      "the publishable key": createClient(local.url, local.anonKey, options),
      "X's own session": withToken(sessionOf(xOn.jar).access_token),
      "Y's session": withToken(sessionOf(yOn.jar).access_token),
      "the secret key": admin,
    };
    for (const [who, client] of Object.entries(callers)) {
      const viaPublic = await client.rpc("remove_authenticator", { p_email: address });
      expect(viaPublic.error, who).not.toBeNull();
      expect(viaPublic.data, who).toBeNull();
      const viaPrivate = await client.schema("private").rpc("remove_authenticator", { p_email: address });
      expect(viaPrivate.error, who).not.toBeNull();
      expect(viaPrivate.data, who).toBeNull();
    }
    expect({ x: await signInRows(x.id), y: await signInRows(y.id) }).toEqual(before);

    // In SQL, as each API role: refused. Unprepared, and different text for
    // each role, so no plan made for one role answers for another.
    const as = (role: string) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`set local role ${role}`);
        const [row] = await tx.unsafe(`select private.remove_authenticator('${address}') as answer -- as ${role}`);
        return row.answer as string;
      });
    for (const role of ["anon", "authenticated", "service_role"]) await expect(as(role), role).rejects.toMatchObject({ code: "42501" });
    expect({ x: await signInRows(x.id), y: await signInRows(y.id) }).toEqual(before);
    // Positive case: as the database owner, it runs.
    expect(await as("postgres")).toBe("removed");
    expect(await counts(x.id)).toEqual({ sessions: 0, factors: 0, verified: 0 });
    expect(await signInRows(y.id)).toEqual(before.y);
  });
});
