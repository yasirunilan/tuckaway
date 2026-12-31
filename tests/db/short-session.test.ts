import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRedirectUrl } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import type { GoogleCallbackSettings } from "@/lib/auth/google-flow";
import { cookieOptions } from "@/lib/supabase/cookie-options";

import { SESSION_HOOK } from "../../scripts/hosted-auth.mjs";
import { BEFORE, claimsOf, cookieHeader, expectShortToken, PAGE_HEADERS, SESSION_CLAIMS, signIn, withJar, type Jar, type SessionUser } from "./app-session";
import { admin, anon, createUserWithData, deleteUser, parkQueuedJobs, signInWithCode, type TestUser } from "./helpers";
import { totp } from "./totp";

// A session holds the account's id and address, and how and when it was
// signed in. It holds none of the account's stored details (USE-409): the
// Custom Access Token hook, on in supabase/config.toml, takes them out of
// every token, and the app keeps them out of its cookie. Two accounts, one
// with no details of its own and one with as many as it may keep, whose
// addresses are of one length, get sessions of one length and one shape.
//
// It replaces the hook's function for one of its own accounts at a time, and
// puts it back, so it runs alone (tests/db/stack-alone.json).

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { proxy } = await import("@/proxy");
const { verifyAppCode } = await import("@/lib/auth/actions");
const second = await import("@/lib/auth/second-step");
const { finishGoogleSignIn, startGoogleSignIn } = await import("@/lib/auth/google-flow");
const { POST: signOutRoute } = await import("@/app/api/sign-out/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const SITE = "https://tuckaway.example";
const SIGNATURE = "private.short_session(jsonb)";
const options = { auth: { persistSession: false, autoRefreshToken: false } };
/** What `many` keeps about itself: near the 16 KB it may (threat 294). */
const DETAILS = { note: "n".repeat(15_000), name: "Made-up Name" };

type StoredSession = { access_token: string; refresh_token: string; expires_at: number };

const sessionNames = (jar: Jar) => [...jar.keys()].filter((name) => /-auth-token(\.\d+)?$/.test(name)).sort();

/** The session the jar's cookies hold, whole or in parts. */
function sessionOf(jar: Jar): StoredSession & Record<string, unknown> {
  const encoded = sessionNames(jar).map((name) => jar.get(name)).join("");
  return JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString("utf8"));
}

/** The jar's session as one whose hour is up, in as many parts as it had. */
function runOut(jar: Jar): Jar {
  const value = `base64-${Buffer.from(JSON.stringify({ ...sessionOf(jar), expires_at: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}`;
  const names = sessionNames(jar);
  const size = Math.ceil(value.length / names.length);
  return new Map(names.map((name, index) => [name, value.slice(index * size, (index + 1) * size)]));
}

/** The browser's jar after a reply: what it sets is kept, what it deletes is gone. */
function after(jar: Jar, response: Response): Jar {
  const next = new Map(jar);
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0];
    const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    if (value === "" || /;\s*Max-Age=0/i.test(line)) next.delete(name);
    else next.set(name, value);
  }
  return next;
}

const page = (path: string, jar: Jar) => proxy(new NextRequest(`${SITE}${path}`, { headers: { cookie: cookieHeader(jar) } }));
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";
const withToken = (accessToken: string): SupabaseClient => createClient(local.url, local.anonKey, { ...options, global: { headers: { Authorization: `Bearer ${accessToken}` } } });
const itemsSeen = async (accessToken: string) => ((await withToken(accessToken).from("items").select("user_id")).data ?? []).map((row) => row.user_id as string);

/** A jar's session, in the browser and at the app's server: one cookie with the tokens and their times, and a token that says only what a session needs. */
function expectShort(jar: Jar): string {
  expect(sessionNames(jar)).toEqual(["tuckaway-auth-token"]);
  const held = sessionOf(jar);
  expect(Object.keys(held).sort()).toEqual(["access_token", "expires_at", "expires_in", "refresh_token", "token_type"]);
  expectShortToken(held.access_token);
  return held.access_token;
}

/** The sign-in service's answer to a renewal, as it gives it. */
async function askToRenew(refreshToken: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await fetch(`${local.url}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: local.anonKey, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: refreshToken }) });
  return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
}

/**
 * Runs `run` while the hook's function answers `answer`, an SQL expression on
 * `event`, for this one account, and as always for every other. The function
 * is put back as it was, whatever happens.
 */
async function withHookFor<T>(accountId: string, answer: string, run: () => Promise<T>): Promise<T> {
  const definition = async () => (await sql`select pg_get_functiondef(${SIGNATURE}::regprocedure) as text`)[0].text as string;
  const before = await definition();
  await sql.unsafe(`
    create or replace function private.short_session(event jsonb) returns jsonb language sql stable set search_path = '' as $$
      select case when event ->> 'user_id' = '${accountId}' then ${answer}
             else jsonb_build_object('claims', (event -> 'claims') - 'user_metadata' - 'app_metadata') end
    $$`);
  try {
    return await run();
  } finally {
    await sql.unsafe(before);
    expect(await definition()).toBe(before);
  }
}

let none: TestUser;
let many: TestUser;
const extra: TestUser[] = [];
let logged: ReturnType<typeof vi.spyOn>;

async function account(name: string, details: Record<string, string>): Promise<TestUser> {
  const user = await createUserWithData(name);
  extra.push(user);
  await parkQueuedJobs(user);
  const { error } = await admin.auth.admin.updateUserById(user.id, { user_metadata: details });
  if (error) throw new Error(`details: ${error.message}`);
  return user;
}

beforeAll(async () => {
  none = await account("session-none", {});
  many = await account("session-many", DETAILS);
});

beforeEach(() => {
  logged?.mockRestore();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(async () => {
  logged?.mockRestore();
  for (const user of extra) await deleteUser(user);
  await sql.end();
});

describe("the hook's function", () => {
  it("is the one supabase/config.toml and `pnpm hosted:auth` name, is there after every migration, and runs for the sign-in service only", async () => {
    expect(SESSION_HOOK).toBe("pg-functions://postgres/private/short_session");
    const rows = await sql`
      select r.rolname, has_function_privilege(r.rolname, ${SIGNATURE}::regprocedure, 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin')
      order by r.rolname`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { rolname: "anon", allowed: false },
      { rolname: "authenticated", allowed: false },
      { rolname: "service_role", allowed: false },
      { rolname: "supabase_auth_admin", allowed: true },
    ]);
  });

  it("takes the account's two sets of details out of the claims, and changes nothing else", async () => {
    // Every claim of today, and one a later version of the service might add.
    const kept = {
      iss: "https://example.test/auth/v1", sub: randomUUID(), aud: "authenticated", exp: 1_800_000_000, iat: 1_799_996_400,
      email: "anyone@example.test", phone: "", role: "authenticated", aal: "aal2", session_id: randomUUID(), is_anonymous: false,
      amr: [{ method: "totp", timestamp: 1_799_996_400 }, { method: "otp", timestamp: 1_799_996_300 }],
      a_later_claim: { user_metadata: "kept: it is not one of the two" },
    };
    const event = { user_id: kept.sub, authentication_method: "otp", claims: { ...kept, user_metadata: DETAILS, app_metadata: { provider: "email", providers: ["email"] } } };
    const [both] = await sql`select private.short_session(${sql.json(event)}) as answer`;
    expect(both.answer).toEqual({ claims: kept });
    const [neither] = await sql`select private.short_session(${sql.json({ ...event, claims: kept })}) as answer`;
    expect(neither.answer).toEqual({ claims: kept });
  });

  it("cannot be reached through the database API, signed out, signed in or with the service key", async () => {
    const signedIn = await signInWithCode((await admin.auth.admin.getUserById(none.id)).data.user!.email!);
    for (const client of [anon, signedIn, admin]) {
      expect((await client.rpc("short_session", { event: { claims: {} } })).error).not.toBeNull();
      expect((await client.schema("private").rpc("short_session", { event: { claims: {} } })).error).not.toBeNull();
    }
    // Positive case: the signed-in client does reach the API.
    expect((await signedIn.from("items").select("id")).data).toHaveLength(2);
  });
});

describe("the check before the hook is turned on", () => {
  // The line people run, as the README and the upgrade note give it.
  const START = "select has_schema_privilege('supabase_auth_admin', 'private', 'usage') and has_function_privilege('supabase_auth_admin', 'private.short_session(jsonb)', 'execute')";
  const lineOf = (file: string) => {
    const lines = readFileSync(join(process.cwd(), file), "utf8").split("\n").map((line) => line.trim()).filter((line) => line.startsWith(START));
    expect(lines, file).toHaveLength(1);
    return lines[0];
  };
  const LINE = lineOf("README.md");
  const ready = async (on: postgres.Sql | postgres.TransactionSql) => (await on.unsafe(LINE)).map((row) => ({ ...row }));

  /** What the line answers once `change` has been made, which is then taken back. */
  async function readyAfter(change: string): Promise<unknown> {
    let met: unknown;
    await sql.begin(async (tx) => {
      await tx.unsafe(change);
      met = await tx.savepoint((inner) => ready(inner)).catch((error: { code?: string }) => error.code);
      throw new Error("taken back");
    }).catch((error: Error) => {
      if (error.message !== "taken back") throw error;
    });
    return met;
  }

  it("is the same line in the README and in the upgrade note, and answers true once the migrations are in", async () => {
    expect(lineOf("docs/UPGRADE_NOTES.md")).toBe(LINE);
    expect(await ready(sql)).toEqual([{ ready: true }]);
  });

  it.each([
    ["the function is missing", "drop function private.short_session(jsonb)", "42883"],
    ["it was moved to another schema", "alter function private.short_session(jsonb) set schema public", "42883"],
    ["the service may not run it", "revoke execute on function private.short_session(jsonb) from supabase_auth_admin", [{ ready: false }]],
    ["the service may not reach the schema, as after \"Delete hook\" in the dashboard", "revoke usage on schema private from supabase_auth_admin", [{ ready: false }]],
    ["it leaves the details in", "create or replace function private.short_session(event jsonb) returns jsonb language sql immutable as $$ select event $$", [{ ready: false }]],
    ["it takes out more than the details", "create or replace function private.short_session(event jsonb) returns jsonb language sql immutable as $$ select '{\"claims\": {}}'::jsonb $$", [{ ready: false }]],
    ["it fails", "create or replace function private.short_session(event jsonb) returns jsonb language sql stable as $$ select to_jsonb((event ->> 'claims')::int) $$", "22P02"],
  ])("does not answer true when %s", async (_name, change, met) => {
    expect(await readyAfter(change)).toEqual(met);
    expect(await ready(sql)).toEqual([{ ready: true }]);
  });
});

// What the dashboard's "Delete hook" runs besides turning a hook off, from
// Supabase's public source, and the README's lines that undo it.
describe("the README's lines for after \"Delete hook\"", () => {
  const lines = () => {
    const all = readFileSync(join(process.cwd(), "README.md"), "utf8").split("\n").map((line) => line.trim());
    const at = all.indexOf("grant usage on schema private to supabase_auth_admin;");
    expect(at).toBeGreaterThan(0);
    expect(all[at + 3]).toBe("```");
    return all.slice(at, at + 3).join("\n");
  };

  it.each(["short_session", "refuse_sms"])("give the sign-in service back what it had, and take from everyone else what they got, for private.%s", async (name) => {
    const rights = async (on: postgres.Sql | postgres.TransactionSql) =>
      (await on`
        select r.rolname as role, has_schema_privilege(r.rolname, 'private', 'usage') as schema, has_function_privilege(r.rolname, ${`private.${name}(jsonb)`}::regprocedure, 'execute') as function
        from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin') order by r.rolname`).map((row) => ({ ...row }));
    const before = await rights(sql);
    expect(before.find((row) => row.role === "supabase_auth_admin")).toEqual({ role: "supabase_auth_admin", schema: true, function: true });
    let deleted: unknown;
    let mended: unknown;
    await sql.begin(async (tx) => {
      await tx.unsafe(`
        revoke execute on function private.${name} from supabase_auth_admin;
        revoke usage on schema private from supabase_auth_admin;
        grant execute on function private.${name} to authenticated, anon, public;`);
      deleted = await rights(tx);
      await tx.unsafe(lines().replaceAll("private.short_session(jsonb)", `private.${name}(jsonb)`));
      mended = await rights(tx);
      throw new Error("taken back");
    }).catch((error: Error) => {
      if (error.message !== "taken back") throw error;
    });
    expect(deleted).not.toEqual(before);
    expect(mended).toEqual(before);
    expect(await rights(sql)).toEqual(before);
  });
});

describe("two accounts that differ only in the details they keep", () => {
  it("get sessions of one shape and one length from an email code and at every renewal, in the browser and at the app's server", async () => {
    let jars = [(await signIn(none)).jar, (await signIn(many)).jar];
    for (const step of ["email code", "first renewal", "second renewal"]) {
      const tokens = jars.map(expectShort);
      expect(tokens[1].length, step).toBe(tokens[0].length);
      expect(cookieHeader(jars[1]).length, step).toBe(cookieHeader(jars[0]).length);
      for (const [index, user] of [none, many].entries()) {
        const claims = claimsOf(tokens[index]);
        expect(claims).toMatchObject({ sub: user.id, role: "authenticated", aud: "authenticated", aal: "aal1", is_anonymous: false });
        // Each reaches its own items, and none of the other's.
        expect(await itemsSeen(tokens[index]), step).toEqual([user.id, user.id]);
      }
      const answers = await Promise.all(jars.map((jar) => page("/", runOut(jar))));
      for (const answer of answers) expect(passed(answer), step).toBe(true);
      const renewed = jars.map((jar, index) => after(jar, answers[index]));
      for (const [index, jar] of renewed.entries()) expect(sessionOf(jar).refresh_token, step).not.toBe(sessionOf(jars[index]).refresh_token);
      jars = renewed;
    }
    // The service still keeps the details, and gives them to the account itself.
    const own = await withToken(sessionOf(jars[1]).access_token).auth.getUser(sessionOf(jars[1]).access_token);
    expect(own.data.user?.user_metadata).toMatchObject(DETAILS);
  });

  it("get the same from an authenticator app's code: turning it on, signing in with it, renewing, turning it off and signing out, and saving on the way", async () => {
    const met = [];
    for (const user of [none, many]) {
      const lengths: number[] = [];
      const keep = (jar: Jar, aal: string) => {
        const token = expectShort(jar);
        expect(claimsOf(token).aal).toBe(aal);
        lengths.push(token.length, cookieHeader(jar).length);
      };
      const form = (fields: Record<string, string>) => {
        const data = new FormData();
        for (const [name, value] of Object.entries(fields)) data.set(name, value);
        return data;
      };
      const one = await signIn(user);
      const started = await withJar(one.jar, () => second.startSecondStep(user.id));
      if (!started.ok) throw new Error(`start: ${started.error}`);
      expect(await withJar(one.jar, () => second.confirmSecondStep(user.id, started.factorId, totp(started.key)))).toMatchObject({ ok: true });
      keep(one.jar, "aal2");

      const two = await signIn(user);
      keep(two.jar, "aal1");
      expect(await itemsSeen(sessionOf(two.jar).access_token)).toEqual([]);
      await expect(withJar(two.jar, () => verifyAppCode({}, form({ code: totp(started.key), next: "/" })))).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;/) });
      keep(two.jar, "aal2");
      expect(await itemsSeen(sessionOf(two.jar).access_token)).toEqual([user.id, user.id]);

      const renewed = after(two.jar, await page("/", runOut(two.jar)));
      keep(renewed, "aal2");
      const saved = await withJar(renewed, () =>
        captureRoute(new NextRequest(`${SITE}/api/capture`, { method: "POST", headers: { ...PAGE_HEADERS, host: "tuckaway.example", "x-forwarded-proto": "https", origin: SITE, "content-type": "application/json", cookie: cookieHeader(renewed), "x-tuckaway-account": user.id }, body: JSON.stringify({ kind: "note", note: "saved with a short session" }) })),
      );
      expect(saved.status).toBe(201);
      await admin.from("items").delete().eq("user_id", user.id).eq("kind", "note");

      expect(await withJar(renewed, () => second.turnOffSecondStep(user.id, totp(started.key)))).toMatchObject({ ok: true });
      expectShort(renewed);

      const session = claimsOf(sessionOf(renewed).access_token).session_id as string;
      const out = await signOutRoute(new NextRequest(`${SITE}/api/sign-out`, { method: "POST", headers: { cookie: cookieHeader(renewed), origin: SITE, host: "tuckaway.example", "x-forwarded-proto": "https", "sec-fetch-site": "same-origin" } }));
      expect(out.status).toBe(303);
      expect(sessionNames(after(renewed, out))).toEqual([]);
      expect(await sql`select 1 from auth.sessions where id = ${session}`).toHaveLength(0);
      met.push(lengths);
    }
    expect(met[1]).toEqual(met[0]);
  });

  // Google can't answer on the local stack, so this writes what Supabase keeps
  // once it has, with made-up tokens of Google's. The app's own two steps and
  // the trade of the code for the session are real.
  it("get the same from the last step of a Google sign-in", async () => {
    const lengths = [];
    for (const user of [none, many]) {
      const code = randomUUID();
      const answers: Record<string, unknown>[] = [];
      const settings: GoogleCallbackSettings = {
        supabaseUrl: local.url,
        publishableKey: local.anonKey,
        cookieOptions,
        secure: false,
        enabled: true,
        signUpState: async () => "open",
        fetch: async (input, init) => {
          const reply = await fetch(input, init);
          if (String(input).includes("grant_type=pkce")) answers.push((await reply.clone().json()) as Record<string, unknown>);
          return reply;
        },
      };
      const start = await startGoogleSignIn(new NextRequest(`${SITE}/sign-in/google`), [], settings);
      const challenge = new URL(start.headers.get("location")!).searchParams.get("code_challenge")!;
      const jar = after(new Map(), start);
      await sql`
        insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, provider_access_token, provider_refresh_token, auth_code_issued_at, created_at, updated_at)
        values (${randomUUID()}, ${user.id}, 'google', 'oauth', ${code}, 's256', ${challenge}, 'made-up-google-access', 'made-up-google-refresh', now(), now(), now())`;
      const cookies = [...jar].map(([name, value]) => ({ name, value }));
      const reply = await finishGoogleSignIn(new NextRequest(`${SITE}/sign-in/google/callback?code=${code}`), cookies, settings);
      expect(reply.headers.get("location")).toBe("/");
      // The service does pass Google's tokens on, so the app is what keeps them out.
      expect(answers).toEqual([expect.objectContaining({ provider_token: "made-up-google-access", provider_refresh_token: "made-up-google-refresh" })]);
      const held = after(jar, reply);
      const token = expectShort(held);
      expect(claimsOf(token)).toMatchObject({ sub: user.id, amr: [{ method: "oauth" }] });
      expect(await itemsSeen(token)).toEqual([user.id, user.id]);
      lengths.push([token.length, cookieHeader(held).length]);
    }
    expect(lengths[1]).toEqual(lengths[0]);
  });
});

describe("a session from before", () => {
  const AS_BEFORE = "jsonb_build_object('claims', event -> 'claims')";
  const SMALLER = { note: "n".repeat(3_000), name: "Made-up Name" };
  let person: TestUser;

  beforeAll(async () => {
    person = await account("session-before", SMALLER);
  });

  /** Signed in as before the hook was on, by the app as it was then. */
  async function signedInBefore(): Promise<SessionUser> {
    const session = await withHookFor(person.id, AS_BEFORE, () => signIn(person, { encode: BEFORE }));
    // Long, or the cases below would show nothing.
    expect(sessionNames(session.jar).length).toBeGreaterThan(1);
    const held = sessionOf(session.jar);
    expect(held.user).toMatchObject({ user_metadata: SMALLER });
    expect(claimsOf(held.access_token)).toMatchObject({ user_metadata: SMALLER, app_metadata: { provider: "email" } });
    expect(Object.keys(claimsOf(held.access_token)).sort()).toEqual([...SESSION_CLAIMS, "app_metadata", "user_metadata"].sort());
    return session;
  }

  it("goes on working as it is, and is short from its next renewal, with nothing of the old one left in the browser", async () => {
    const { jar } = await signedInBefore();
    const answer = await page("/", jar);
    expect(passed(answer)).toBe(true);
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(await itemsSeen(sessionOf(jar).access_token)).toEqual([person.id, person.id]);

    const renewal = await page("/", runOut(jar));
    expect(passed(renewal)).toBe(true);
    const renewed = after(jar, renewal);
    const token = expectShort(renewed);
    // The same session, not a new sign-in.
    expect(claimsOf(token).session_id).toBe(claimsOf(sessionOf(jar).access_token).session_id);
    expect(passed(await page("/", renewed))).toBe(true);
    expect(await itemsSeen(token)).toEqual([person.id, person.id]);
  });

  it("is ended by \"Sign out\", which clears every part of its cookie", async () => {
    const { jar } = await signedInBefore();
    const session = claimsOf(sessionOf(jar).access_token).session_id as string;
    expect(await sql`select 1 from auth.sessions where id = ${session}`).toHaveLength(1);
    const out = await signOutRoute(new NextRequest(`${SITE}/api/sign-out`, { method: "POST", headers: { cookie: cookieHeader(jar), origin: SITE, host: "tuckaway.example", "x-forwarded-proto": "https", "sec-fetch-site": "same-origin" } }));
    expect(out.status).toBe(303);
    expect(sessionNames(after(jar, out))).toEqual([]);
    expect(await sql`select 1 from auth.sessions where id = ${session}`).toHaveLength(0);
    expect(new URL(getRedirectUrl(await page("/", after(jar, out)))!).pathname).toBe("/sign-in");
  });
});

// What the upgrade note counts on when it says to turn the hook off again:
// sign-ins and renewals fail while its function does, and nobody has lost a
// session by it. The page people see meanwhile is in src/proxy-busy.test.ts.
describe("while the hook's function fails", () => {
  const FAILS = "to_jsonb((event ->> 'user_id')::int)";

  it("no sign-in and no renewal works, a session already open goes on, and both work again afterwards with the same session", async () => {
    const person = await account("session-fails", {});
    const { jar } = await signIn(person);
    const held = sessionOf(jar);
    const session = claimsOf(held.access_token).session_id;

    await withHookFor(person.id, FAILS, async () => {
      await expect(signIn(person)).rejects.toThrow(/^sign in: /);
      const refused = await askToRenew(held.refresh_token);
      expect(refused.status).toBe(500);
      // The kind of answer the proxy keeps the cookies on.
      expect(refused.body).toMatchObject({ error_code: "unexpected_failure" });
      expect(JSON.stringify(refused.body)).not.toContain(person.id);
      // The token it has works until its hour is up.
      expect(passed(await page("/", jar))).toBe(true);
      expect(await itemsSeen(held.access_token)).toEqual([person.id, person.id]);
      // The other accounts of this file sign in as always.
      expectShort((await signIn(none)).jar);
    });

    const renewal = await page("/", runOut(jar));
    expect(passed(renewal)).toBe(true);
    expect(claimsOf(expectShort(after(jar, renewal))).session_id).toBe(session);
    expectShort((await signIn(person)).jar);
  });
});
