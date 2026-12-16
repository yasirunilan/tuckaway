import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { mainKeySettings, withMainKey, wrongMainKeys } from "../content-key-env";
import { cookieHeader, signIn, withJar, type SessionUser } from "./app-session";
import { admin, anon, createAccount, deleteAccount, PNG, signInWithCode, type TestUser } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";
import { TEST_ACCOUNTS } from "./stack-lock";

// Each account's own content key (USE-134, threats 209 to 213): the table
// `account_keys`, its three doors (`create_account_key` for a session,
// `token_account_key` for a capture token, `job_account_key` for the worker),
// and the app's saves, which make the key the first time and refuse to save
// with a wrong main key. Against the local stack, with the run's made-up
// main key (tests/content-key-setup.ts). Cross-account cases first.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The token path's own client. Session saves never use it.
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

const { proxy } = await import("@/proxy");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { bytesForDatabase, keyRowFromDatabase, newWrappedCandidate, openAccountKey } = await import("@/lib/crypto");
const { contentKeyLogLine } = await import("@/lib/crypto/errors");
const { sessionAccountKey } = await import("@/lib/keys/session");
const { generateToken, hashToken } = await import("@/lib/tokens/format");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ROUTES = { "/api/capture": captureRoute, "/api/capture/upload": uploadRoute } as const;
const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** A plain account: its id, its email, and a client signed in with a code. */
type Account = { id: string; email: string; client: SupabaseClient };
type Keyed = Account & { token: string; tokenHash: string };

const made: string[] = [];

async function account(name: string): Promise<Account> {
  // The address the stack lock treats as a test account's (tests/db/stack-lock.ts).
  const email = `keys-${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  made.push(id);
  return { id, email, client: await signInWithCode(email) };
}

/** An account with a live capture token, whose value the test keeps. */
async function withToken(name: string): Promise<Keyed> {
  const user = await account(name);
  const token = generateToken();
  const tokenHash = hashToken(token);
  const { error } = await admin.from("capture_tokens").insert({ user_id: user.id, token_hash: tokenHash, label: `${name} phone` });
  if (error) throw new Error(`token: ${error.message}`);
  return { ...user, token, tokenHash };
}

const session = (user: Account) => signIn({ id: user.id } as TestUser);

/** A new wrapped key for `userId`, as the database API takes it. */
function offer(userId: string) {
  const candidate = newWrappedCandidate(userId);
  return { p_kek_id: candidate.kekId, p_wrapped: bytesForDatabase(candidate.wrapped) };
}

type Row = { user_id: string; kek_id: string; wrapped: Buffer; created_at: Date };

/** The account's row as stored, read past every rule. */
async function keyRow(userId: string): Promise<Row | null> {
  const [row] = await sql<Row[]>`select user_id, kek_id, wrapped, created_at from public.account_keys where user_id = ${userId}`;
  return row ? { ...row } : null;
}

const asApi = (row: Row | null) => (row ? { kek_id: row.kek_id, wrapped: bytesForDatabase(row.wrapped) } : null);
const firstOf = (data: unknown) => (Array.isArray(data) ? (data[0] ?? null) : data);

async function itemCount(userId: string): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from public.items where user_id = ${userId}`;
  return n;
}

async function fileCount(userId: string): Promise<number> {
  const { data, error } = await admin.storage.from("items").list(userId, { limit: 1000 });
  if (error) throw new Error(`files: ${error.message}`);
  return data.length;
}

type Send = { session?: SessionUser; token?: string; query?: string; raw?: BodyInit; type?: string };

/** One request as the app receives it: through the proxy, then the route. */
async function send(routePath: keyof typeof ROUTES, body: unknown, how: Send): Promise<Response> {
  const headers = new Headers({ host: HOST, "content-type": how.type ?? "application/json" });
  if (how.token) headers.set("authorization", `Bearer ${how.token}`);
  if (how.session) {
    headers.set("cookie", cookieHeader(how.session.jar));
    headers.set("origin", SITE);
  }
  const request = new NextRequest(`${SITE}${routePath}${how.query ?? ""}`, { method: "POST", headers, body: how.raw ?? JSON.stringify(body) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return withJar(how.session?.jar, () => ROUTES[routePath](request));
}

const saveNote = (how: Send, note = "a note to keep") => send("/api/capture", { id: randomUUID(), kind: "note", note }, how);
const saveLink = (how: Send) => send("/api/capture", { id: randomUUID(), kind: "link", url: "https://example.com/kept" }, how);
const upload = (how: Send, id: string) => send("/api/capture/upload", null, { ...how, query: `?id=${id}`, raw: PNG as BodyInit, type: "image/png" });
const confirm = (how: Send, id: string) => send("/api/capture", { id, kind: "image", contentType: "image/png" }, how);

let a: Account;
let b: Account;

beforeAll(async () => {
  [a, b] = await Promise.all([account("a"), account("b")]);
  for (const user of [a, b]) {
    const { error } = await user.client.rpc("create_account_key", offer(user.id));
    if (error) throw new Error(`first key: ${error.message}`);
  }
});

afterAll(async () => {
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

describe("an account's own key, through the table (threat 212)", () => {
  it("is read by its own account only: never another's", async () => {
    // Both rows exist, so the empty answers below are about the rules.
    expect((await keyRow(a.id))?.kek_id).toBe("k0");
    expect((await keyRow(b.id))?.kek_id).toBe("k0");
    const own = await a.client.from("account_keys").select("user_id, kek_id, wrapped, created_at");
    expect(own.error).toBeNull();
    expect(own.data?.map((row) => row.user_id)).toEqual([a.id]);
    expect(keyRowFromDatabase(own.data?.[0])).not.toBeNull();
    const theirs = await a.client.from("account_keys").select("user_id").eq("user_id", b.id);
    expect(theirs).toMatchObject({ error: null, data: [] });
    const signedOut = await anon.from("account_keys").select("user_id");
    expect(signedOut.error?.code).toBe("42501");
  });

  // No privilege at all, not a row rule: a grant added later, even with no
  // policy to use it, fails these (a row rule answers with another message).
  const NO_PRIVILEGE = { code: "42501", message: "permission denied for table account_keys" };

  it("cannot be changed or deleted, the account's own or another's", async () => {
    const before = [await keyRow(a.id), await keyRow(b.id)];
    for (const target of [a, b]) {
      const fresh = offer(a.id);
      const replace = await a.client.from("account_keys").update({ kek_id: fresh.p_kek_id, wrapped: fresh.p_wrapped }).eq("user_id", target.id).select();
      expect(replace.error, "replace").toMatchObject(NO_PRIVILEGE);
      const update = await a.client.from("account_keys").update({ kek_id: "k9" }).eq("user_id", target.id).select();
      expect(update.error, "update").toMatchObject(NO_PRIVILEGE);
      const remove = await a.client.from("account_keys").delete().eq("user_id", target.id).select();
      expect(remove.error, "delete").toMatchObject(NO_PRIVILEGE);
    }
    expect([await keyRow(a.id), await keyRow(b.id)]).toEqual(before);
  });

  it("cannot be inserted through the table, with the account's own id, another's or none", async () => {
    const fresh = await account("insert");
    const { p_kek_id: kek_id, p_wrapped: wrapped } = offer(fresh.id);
    const rows: Record<string, string>[] = [{ user_id: fresh.id, kek_id, wrapped }, { user_id: b.id, kek_id, wrapped }, { kek_id, wrapped }];
    for (const row of rows) {
      const insert = await fresh.client.from("account_keys").insert(row);
      expect(insert.error).toMatchObject(NO_PRIVILEGE);
      const upsert = await fresh.client.from("account_keys").upsert(row);
      expect(upsert.error).toMatchObject(NO_PRIVILEGE);
    }
    expect(await keyRow(fresh.id)).toBeNull();
    expect(asApi(await keyRow(b.id))).not.toEqual({ kek_id, wrapped });
  });

  it("is never replaced: a second offer gets the first key back, and B's key cannot be named", async () => {
    const first = await keyRow(a.id);
    for (let again = 0; again < 2; again += 1) {
      const second = await a.client.rpc("create_account_key", offer(a.id));
      expect(second.error).toBeNull();
      expect(firstOf(second.data)).toEqual(asApi(first));
    }
    expect(await keyRow(a.id)).toEqual(first);
    // There is no parameter for a user: the call does not match the function.
    const theirsBefore = await keyRow(b.id);
    const named = await a.client.rpc("create_account_key", { ...offer(b.id), p_user_id: b.id });
    expect(named.error).not.toBeNull();
    expect(await keyRow(b.id)).toEqual(theirsBefore);
  });

  it("refuses a value of the wrong shape and writes nothing, then takes a right one", async () => {
    const fresh = await account("shape");
    const right = offer(fresh.id);
    const hex = right.p_wrapped.slice(2);
    for (const [name, args, code] of [
      ["60 bytes", { ...right, p_wrapped: `\\x${hex.slice(0, -2)}` }, "23514"],
      ["62 bytes", { ...right, p_wrapped: `\\x${hex}00` }, "23514"],
      ["a first byte of 2", { ...right, p_wrapped: `\\x02${hex.slice(2)}` }, "23514"],
      ["no bytes", { ...right, p_wrapped: "\\x" }, "23514"],
      ["a key id that is not one", { ...right, p_kek_id: "x1" }, "23514"],
      ["a key id of four digits", { ...right, p_kek_id: "k1234" }, "23514"],
      ["a key id in capitals", { ...right, p_kek_id: "K1" }, "23514"],
      // One written form for a key id since USE-153 (decision 124).
      ["zero written twice", { ...right, p_kek_id: "k00" }, "23514"],
      ["a key id with a leading zero", { ...right, p_kek_id: "k01" }, "23514"],
      ["a key id with two leading zeros", { ...right, p_kek_id: "k001" }, "23514"],
      ["ten with a leading zero", { ...right, p_kek_id: "k010" }, "23514"],
      ["no key id", { ...right, p_kek_id: null }, "23502"],
      ["no bytes at all", { ...right, p_wrapped: null }, "23502"],
    ] as const) {
      const refused = await fresh.client.rpc("create_account_key", args);
      expect(refused.error?.code, name).toBe(code);
      expect(await keyRow(fresh.id), name).toBeNull();
    }
    const taken = await fresh.client.rpc("create_account_key", right);
    expect(taken.error).toBeNull();
    expect(firstOf(taken.data)).toEqual(right.p_kek_id === "k0" ? { kek_id: "k0", wrapped: right.p_wrapped } : null);
    expect(asApi(await keyRow(fresh.id))).toEqual({ kek_id: "k0", wrapped: right.p_wrapped });
  });

  it("refuses a key id in any other form for one account, at its own door and its token's, and leaves another's key as it was (USE-153)", async () => {
    // A has no key; B, from beforeAll, has one.
    const holder = await withToken("ids");
    const theirs = await keyRow(b.id);
    expect(theirs?.kek_id).toBe("k0");
    for (const id of ["k00", "k01", "k001"]) {
      const own = await holder.client.rpc("create_account_key", { ...offer(holder.id), p_kek_id: id });
      expect(own.error?.code, `${id}, by session`).toBe("23514");
      const token = await admin.rpc("token_account_key", { p_token_hash: holder.tokenHash, ...offer(holder.id), p_kek_id: id });
      expect(token.error?.code, `${id}, by token`).toBe("23514");
    }
    expect(await keyRow(holder.id)).toBeNull();
    expect(await keyRow(b.id)).toEqual(theirs);
    // The same offer with its own id is taken, so the refusals were the id's.
    const right = offer(holder.id);
    expect(firstOf((await holder.client.rpc("create_account_key", right)).data)).toEqual({ kek_id: "k0", wrapped: right.p_wrapped });
  });

  it("planted by its own account as garbage of the right shape breaks only that account's key", async () => {
    // Threat 212's residual: a signed-in user can call create_account_key
    // first with bytes that open nowhere. Only their own key is affected.
    const planter = await account("planter");
    const garbage = { p_kek_id: "k0", p_wrapped: `\\x01${randomBytes(60).toString("hex")}` };
    expect((await planter.client.rpc("create_account_key", garbage)).error).toBeNull();
    await expect(sessionAccountKey(planter.client, planter.id, { create: true })).rejects.toMatchObject({ name: "AccountKeyError", code: "unwrap_failed" });
    // Another account's key copied into its own row opens for no one either.
    const copier = await account("copier");
    const copied = asApi(await keyRow(b.id))!;
    expect((await copier.client.rpc("create_account_key", { p_kek_id: copied.kek_id, p_wrapped: copied.wrapped })).error).toBeNull();
    await expect(sessionAccountKey(copier.client, copier.id, { create: true })).rejects.toMatchObject({ code: "unwrap_failed" });
    expect((await sessionAccountKey(b.client, b.id, { create: false }))?.userId).toBe(b.id);
  });
});

describe("who may call each door", () => {
  it("lets no visitor, no service role, no ended session and no email-code-only session make a key", async () => {
    const target = await account("door");
    // A visitor and the service key.
    expect((await anon.rpc("create_account_key", offer(target.id))).error).not.toBeNull();
    expect((await admin.rpc("create_account_key", offer(target.id))).error?.code).toBe("42501");
    // A session that has ended: its access token is still well formed and unexpired.
    const ended = await account("ended");
    const endedToken = (await ended.client.auth.getSession()).data.session!.access_token;
    expect((await admin.auth.admin.signOut(endedToken, "local")).error).toBeNull();
    const endedClient = createClient(local.url, local.anonKey, { ...options, global: { headers: { Authorization: `Bearer ${endedToken}` } } });
    const endedCall = await endedClient.rpc("create_account_key", offer(ended.id));
    expect(endedCall.error?.code).toBe("session_ended");
    // A session that has given only the email code, on an account with an authenticator app.
    const halfway = await account("halfway");
    await sql`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
              values (gen_random_uuid(), ${halfway.id}, 'made-up app', 'totp', 'verified', now(), now(), 'made-up')`;
    const halfwayCall = await halfway.client.rpc("create_account_key", offer(halfway.id));
    expect(halfwayCall.error?.code).toBe("second_factor_required");
    for (const user of [target, ended, halfway]) expect(await keyRow(user.id)).toBeNull();
  });

  it("asks the same rule itself, so an ended or email-code-only session is refused without the Data API's pre-request", async () => {
    // The pre-request is a role setting that a restore can lose (threat 150).
    // Called here as the database API would, with the claims it sets.
    const asSession = async (user: Account, sessionId: string, aal: string, args: { p_kek_id: string; p_wrapped: string }) =>
      sql.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, role: "authenticated", session_id: sessionId, aal })}, true)`;
        await tx`set local role authenticated`;
        return tx`select kek_id from public.create_account_key(${args.p_kek_id}, decode(${args.p_wrapped.slice(2)}, 'hex'))`;
      });
    const live = await account("rule-live");
    const [liveSession] = await sql`select id from auth.sessions where user_id = ${live.id} order by created_at desc limit 1`;
    await expect(asSession(live, randomUUID(), "aal1", offer(live.id))).rejects.toMatchObject({ code: "42501" });
    expect(await keyRow(live.id)).toBeNull();
    const halfway = await account("rule-halfway");
    const [halfwaySession] = await sql`select id from auth.sessions where user_id = ${halfway.id} order by created_at desc limit 1`;
    await sql`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
              values (gen_random_uuid(), ${halfway.id}, 'made-up app', 'totp', 'verified', now(), now(), 'made-up')`;
    await expect(asSession(halfway, halfwaySession.id, "aal1", offer(halfway.id))).rejects.toMatchObject({ code: "42501" });
    expect(await keyRow(halfway.id)).toBeNull();
    // The same call with the live session's own id makes the key.
    expect(await asSession(live, liveSession.id, "aal1", offer(live.id))).toEqual([{ kek_id: "k0" }]);
    expect((await keyRow(live.id))?.kek_id).toBe("k0");
  });

  it("lets a signed-in user run neither the token's door nor the worker's", async () => {
    const holder = await withToken("doors");
    const token = await a.client.rpc("token_account_key", { p_token_hash: holder.tokenHash, ...offer(holder.id) });
    expect(token.error).not.toBeNull();
    const job = await a.client.rpc("job_account_key", { p_job_id: randomUUID(), p_user_id: holder.id, p_lock_token: randomUUID(), ...offer(holder.id) });
    expect(job.error).not.toBeNull();
    expect(await keyRow(holder.id)).toBeNull();
  });
});

describe("the token's door, token_account_key (threat 14)", () => {
  it("gets and makes the key of a live token's owner only, once", async () => {
    const [owner, bystander] = await Promise.all([withToken("token-owner"), withToken("token-bystander")]);
    const bBefore = await keyRow(b.id);
    // Read only, before there is a key: nothing.
    const none = await admin.rpc("token_account_key", { p_token_hash: owner.tokenHash, p_kek_id: null, p_wrapped: null });
    expect(none).toMatchObject({ error: null, data: [] });
    expect(await keyRow(owner.id)).toBeNull();
    const first = offer(owner.id);
    const created = await admin.rpc("token_account_key", { p_token_hash: owner.tokenHash, ...first });
    expect(created.error).toBeNull();
    expect(firstOf(created.data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    // Offered again: the first stays.
    const again = await admin.rpc("token_account_key", { p_token_hash: owner.tokenHash, ...offer(owner.id) });
    expect(firstOf(again.data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    const read = await admin.rpc("token_account_key", { p_token_hash: owner.tokenHash, p_kek_id: null, p_wrapped: null });
    expect(firstOf(read.data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    // It opens for the owner, and nobody else's row was touched.
    expect(openAccountKey(owner.id, keyRowFromDatabase(firstOf(read.data))!).userId).toBe(owner.id);
    expect(await keyRow(bystander.id)).toBeNull();
    expect(await keyRow(b.id)).toEqual(bBefore);
  });

  it("gives nothing, and makes nothing, for a revoked, unknown or empty hash, or a stopped account's token", async () => {
    const [revoked, stopped] = await Promise.all([withToken("token-revoked"), withToken("token-stopped")]);
    const { error } = await admin.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("user_id", revoked.id);
    expect(error).toBeNull();
    // The owner's step from the SQL Editor (README, "Stopping an account") revokes every token.
    const [stop] = await sql`select tokens_revoked from private.stop_account(${stopped.email})`;
    expect(stop.tokens_revoked).toBe(1);
    for (const [name, hash, owner] of [
      ["a revoked token", revoked.tokenHash, revoked],
      ["a stopped account's token", stopped.tokenHash, stopped],
      ["a hash no token has", hashToken(generateToken()), revoked],
      ["an empty hash", "", revoked],
      ["no hash", null, revoked],
    ] as const) {
      const answer = await admin.rpc("token_account_key", { p_token_hash: hash, ...offer(owner.id) });
      expect(answer, name).toMatchObject({ error: null, data: [] });
    }
    expect(await keyRow(revoked.id)).toBeNull();
    expect(await keyRow(stopped.id)).toBeNull();
  });

  // The token code reads first and offers a key only when there is none (USE-153).
  it("makes A's key at A's first token save, keeps it as it was at the next, and leaves B's key as it was", async () => {
    const [holderA, holderB] = await Promise.all([withToken("first-token-a"), withToken("first-token-b")]);
    expect((await holderB.client.rpc("create_account_key", offer(holderB.id))).error).toBeNull();
    const bBefore = await keyRow(holderB.id);
    expect(bBefore?.kek_id).toBe("k0");
    expect(await keyRow(holderA.id)).toBeNull();
    expect((await saveNote({ token: holderA.token })).status).toBe(201);
    const aFirst = await keyRow(holderA.id);
    expect(aFirst?.kek_id).toBe("k0");
    expect(await keyRow(holderB.id)).toEqual(bBefore);
    // The second save opens the stored key: the row, its bytes and its time, is unchanged.
    expect((await saveNote({ token: holderA.token })).status).toBe(201);
    expect(await keyRow(holderA.id)).toEqual(aFirst);
    expect(await keyRow(holderB.id)).toEqual(bBefore);
  });

  // Threat 212's residual, stated: the service role cannot read the table,
  // but can read every live token's hash, so this function hands it the
  // wrapped key of any account with a live token. Only the main key opens it,
  // and only for its own account.
  it("answers the service key with a live token's owner's wrapped key, which opens for that owner only, and a revoked token with nothing", async () => {
    const [holderA, holderB] = await Promise.all([withToken("reach-a"), withToken("reach-b")]);
    expect((await holderB.client.rpc("create_account_key", offer(holderB.id))).error).toBeNull();
    const read = await admin.rpc("token_account_key", { p_token_hash: holderB.tokenHash, p_kek_id: null, p_wrapped: null });
    expect(read.error).toBeNull();
    expect(firstOf(read.data)).toEqual(asApi(await keyRow(holderB.id)));
    const row = keyRowFromDatabase(firstOf(read.data))!;
    expect(openAccountKey(holderB.id, row).userId).toBe(holderB.id);
    const asA = (() => {
      try {
        return openAccountKey(holderA.id, row);
      } catch (error) {
        return error;
      }
    })();
    expect(asA).toMatchObject({ name: "AccountKeyError", code: "unwrap_failed" });
    const { error } = await admin.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("user_id", holderB.id);
    expect(error).toBeNull();
    expect(await admin.rpc("token_account_key", { p_token_hash: holderB.tokenHash, p_kek_id: null, p_wrapped: null })).toMatchObject({ error: null, data: [] });
  });
});

describe("the worker's door, job_account_key", () => {
  type Running = { user: Account; jobId: string; lockToken: string };

  /** A job being read right now for `user`, held by `lockToken`. */
  async function running(user: Account): Promise<Running> {
    const itemId = randomUUID();
    // A note of the sealed shape: sealing a real one would make the account's key, which these tests make themselves.
    const item = await admin.from("items").insert({ id: itemId, user_id: user.id, kind: "note", user_note_sealed: SEALED_SHAPE, skip_ai: true });
    if (item.error) throw new Error(`item: ${item.error.message}`);
    const lockToken = randomUUID();
    const now = new Date().toISOString();
    const job = await admin
      .from("jobs")
      .insert({ user_id: user.id, item_id: itemId, kind: "enrich", status: "running", attempts: 1, max_attempts: 3, locked_at: now, claimed_at: now, lock_token: lockToken })
      .select("id")
      .single();
    if (job.error) throw new Error(`job: ${job.error.message}`);
    return { user, jobId: job.data.id, lockToken };
  }

  const ask = (jobId: string, userId: string, lockToken: string, args: { p_kek_id: string | null; p_wrapped: string | null }) =>
    admin.rpc("job_account_key", { p_job_id: jobId, p_user_id: userId, p_lock_token: lockToken, ...args });

  it("answers only while a running job matches its id, its user and its lock together", async () => {
    const [h, i] = await Promise.all([account("job-h"), account("job-i")]);
    const [hJob, iJob] = await Promise.all([running(h), running(i)]);
    // Every other mix of the two jobs' parts.
    const parts = (pick: number) => [pick & 1 ? iJob.jobId : hJob.jobId, pick & 2 ? iJob.user.id : hJob.user.id, pick & 4 ? iJob.lockToken : hJob.lockToken] as const;
    for (let pick = 1; pick < 7; pick += 1) {
      const [jobId, userId, lockToken] = parts(pick);
      const answer = await ask(jobId, userId, lockToken, offer(userId));
      expect(answer, `mix ${pick}`).toMatchObject({ error: null, data: [] });
    }
    // An old lock, and a job that is no longer running.
    expect(await ask(hJob.jobId, h.id, randomUUID(), offer(h.id))).toMatchObject({ error: null, data: [] });
    await sql`update public.jobs set status = 'queued', locked_at = null, lock_token = null, run_after = now() + interval '1 year' where id = ${iJob.jobId}`;
    expect(await ask(iJob.jobId, i.id, iJob.lockToken, offer(i.id))).toMatchObject({ error: null, data: [] });
    expect(await keyRow(h.id)).toBeNull();
    expect(await keyRow(i.id)).toBeNull();
    // The right three, read only: nothing yet. Then the key is made, once.
    expect(await ask(hJob.jobId, h.id, hJob.lockToken, { p_kek_id: null, p_wrapped: null })).toMatchObject({ error: null, data: [] });
    const first = offer(h.id);
    expect(firstOf((await ask(hJob.jobId, h.id, hJob.lockToken, first)).data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    expect(firstOf((await ask(hJob.jobId, h.id, hJob.lockToken, offer(h.id))).data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    expect(asApi(await keyRow(h.id))).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    expect(await keyRow(i.id)).toBeNull();
  });

  it("answers nothing for a job that has left running but still holds its lock, so the status alone refuses it", async () => {
    const k = await account("job-left");
    const job = await running(k);
    // The table lets a job that is not running keep its lock token
    // (jobs_running_is_locked binds running jobs only), so here the id, the
    // user and the lock all match and only the status can refuse. Parked a
    // year ahead, so no worker claims it while it is queued.
    for (const status of ["queued", "done", "failed"]) {
      await sql`update public.jobs set status = ${status}, run_after = now() + interval '1 year' where id = ${job.jobId}`;
      const [held] = await sql<{ lock_token: string }[]>`select lock_token from public.jobs where id = ${job.jobId}`;
      expect(held.lock_token, status).toBe(job.lockToken);
      expect(await ask(job.jobId, k.id, job.lockToken, offer(k.id)), status).toMatchObject({ error: null, data: [] });
      expect(await ask(job.jobId, k.id, job.lockToken, { p_kek_id: null, p_wrapped: null }), status).toMatchObject({ error: null, data: [] });
    }
    expect(await keyRow(k.id)).toBeNull();
    // Running again under the same lock, the same three are answered.
    await sql`update public.jobs set status = 'running' where id = ${job.jobId}`;
    const first = offer(k.id);
    expect(firstOf((await ask(job.jobId, k.id, job.lockToken, first)).data)).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    expect(asApi(await keyRow(k.id))).toEqual({ kek_id: "k0", wrapped: first.p_wrapped });
    // Then it ends again: the key it made stays, and is no longer handed out.
    await sql`update public.jobs set status = 'done' where id = ${job.jobId}`;
    expect(await ask(job.jobId, k.id, job.lockToken, { p_kek_id: null, p_wrapped: null })).toMatchObject({ error: null, data: [] });
  });
});

describe("the first save", () => {
  it("makes the account's key: the database holds it only wrapped, 61 bytes under k0", async () => {
    const saver = await session(await account("first-save"));
    expect(await keyRow(saver.id)).toBeNull();
    expect((await saveNote({ session: saver })).status).toBe(201);
    const row = await keyRow(saver.id);
    expect(row?.kek_id).toBe("k0");
    expect(row?.wrapped.length).toBe(61);
    expect(row?.wrapped[0]).toBe(1);
    // Saving again keeps it.
    expect((await saveLink({ session: saver })).status).toBe(201);
    expect(await keyRow(saver.id)).toEqual(row);
  });

  it("made twice at the same moment stores one key, and both requests open the same one", async () => {
    // Two saves of a new account at once: both succeed, one row.
    const racer = await session(await account("race-saves"));
    const replies = await Promise.all([saveNote({ session: racer }), saveNote({ session: racer })]);
    expect(replies.map((reply) => reply.status)).toEqual([201, 201]);
    const [{ n }] = await sql`select count(*)::int as n from public.account_keys where user_id = ${racer.id}`;
    expect(n).toBe(1);
    // Two first asks at once, from two sessions: each opens what the database kept.
    const twice = await account("race-keys");
    const second = await signInWithCode(twice.email);
    const [one, two] = await Promise.all([sessionAccountKey(twice.client, twice.id, { create: true }), sessionAccountKey(second, twice.id, { create: true })]);
    const itemId = randomUUID();
    expect(two!.open("items.user_note", itemId, one!.seal("items.user_note", itemId, "same key")).toString()).toBe("same key");
    // And two offers at once: both get the one stored.
    const third = await account("race-offers");
    const offers = await Promise.all([third.client.rpc("create_account_key", offer(third.id)), third.client.rpc("create_account_key", offer(third.id))]);
    const stored = asApi(await keyRow(third.id));
    expect(offers.map((answer) => firstOf(answer.data))).toEqual([stored, stored]);
  });
});

describe("a wrong or missing main key (threat 211)", () => {
  it("refuses every save with a 500 and one fixed line, and makes no key and stores nothing", async () => {
    const victim = await withToken("wrong-key");
    const signedIn = await session(victim);
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const { name, code, settings } of wrongMainKeys()) {
        await withMainKey(settings, async () => {
          for (const [what, reply] of [
            ["a session's note", () => saveNote({ session: signedIn })],
            ["a session's upload", () => upload({ session: signedIn }, randomUUID())],
            ["a token's note", () => saveNote({ token: victim.token })],
            ["a token's upload", () => upload({ token: victim.token }, randomUUID())],
          ] as const) {
            const response = await reply();
            expect(response.status, `${name}: ${what}`).toBe(500);
            expect(await response.json(), `${name}: ${what}`).toEqual({ error: "server_error", message: "The item could not be saved. Try again." });
          }
        });
        // The fixed line for this fault, once however many saves met it.
        expect(lines.filter((line) => line === contentKeyLogLine(code as never)), name).toHaveLength(1);
        expect(await keyRow(victim.id), name).toBeNull();
        expect(await itemCount(victim.id), name).toBe(0);
        expect(await fileCount(victim.id), name).toBe(0);
        // Nothing of any setting is in a line.
        for (const value of Object.values(settings).filter((value): value is string => typeof value === "string" && value.trim().length > 3)) {
          for (const line of lines) expect(line).not.toContain(value.trim().slice(3));
        }
      }
      // Every line is one of the fixed ones.
      expect(lines.every((line) => /^content_key refused: [a-z_]+\. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected \(README, "The content key"\)\.$/.test(line))).toBe(true);
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
    // With the run's key back, the same saves work and make the key.
    expect((await saveNote({ token: victim.token })).status).toBe(201);
    expect((await saveNote({ session: signedIn })).status).toBe(201);
    expect((await keyRow(victim.id))?.kek_id).toBe("k0");
  });
});

describe("during a save (threat 209)", () => {
  it("no unwrapped key appears in a log line, a reply or a stored row", async () => {
    const saver = await withToken("leak");
    const signedIn = await session(saver);
    const printed: string[] = [];
    const replies: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void printed.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))),
    );
    const keep = async (response: Response) => {
      replies.push(`${response.status} ${JSON.stringify([...response.headers])} ${await response.text()}`);
      expect(response.status).toBeLessThan(300);
    };
    try {
      for (const how of [{ session: signedIn }, { token: saver.token }]) {
        await keep(await saveNote(how, "leak check note"));
        await keep(await saveLink(how));
        const imageId = randomUUID();
        await keep(await upload(how, imageId));
        await keep(await confirm(how, imageId));
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    // The key, opened here with this test's own code from the documented format.
    const row = await keyRow(saver.id);
    expect(row?.wrapped.length).toBe(61);
    expect(row?.wrapped[0]).toBe(1);
    const mainText = mainKeySettings().key!;
    expect(mainText).toMatch(/^k0\.[A-Za-z0-9_-]{43}$/);
    const mainBytes = Buffer.from(mainText.slice(3), "base64url");
    const decipher = createDecipheriv("aes-256-gcm", mainBytes, row!.wrapped.subarray(1, 13), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`tuckaway:1:account-key:k0:${saver.id}`, "utf8"));
    decipher.setAuthTag(row!.wrapped.subarray(13, 29));
    const accountBytes = Buffer.concat([decipher.update(row!.wrapped.subarray(29)), decipher.final()]);
    expect(accountBytes.length).toBe(32);

    const needles = [accountBytes, mainBytes].flatMap((bytes) => [bytes.toString("hex"), bytes.toString("base64"), bytes.toString("base64url")]);
    needles.push(mainText);
    // Every row of every table in public and private, as text.
    const tables = await sql<{ name: string }[]>`
      select format('%I.%I', n.nspname, c.relname) as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') order by 1`;
    expect(tables.map((table) => table.name)).toEqual(expect.arrayContaining(["public.account_keys", "public.items", "private.request_counts"]));
    const rows: string[] = [];
    for (const { name } of tables) {
      for (const found of await sql.unsafe(`select row_to_json(t)::text as row from ${name} t`)) rows.push(found.row as string);
    }
    // The saves are there to look at: this account's items, and its wrapped key.
    expect(rows.filter((text) => text.includes(saver.id)).length).toBeGreaterThan(8);
    expect(rows.some((text) => text.includes(row!.wrapped.toString("hex")))).toBe(true);
    for (const [where, texts] of [
      ["the log", printed],
      ["the replies", replies],
      ["the database", rows],
    ] as const) {
      expect(texts.length, where).toBeGreaterThan(0);
      for (const needle of needles) expect(texts.some((text) => text.includes(needle)), where).toBe(false);
    }
  });
});

// Last, so it sees every account the file made. A run that stops before its
// clean-up leaves these behind, and a file that runs alone sets aside the
// work of test accounts only (tests/db/stack-lock.ts).
describe("the accounts this file made", () => {
  it("all have the address the stack lock treats as a test account's, by its own comparison", async () => {
    expect(made.length).toBeGreaterThan(10);
    const [{ n }] = await sql<{ n: number }[]>`select count(*)::int as n from auth.users where id = any(${made}::uuid[]) and email like ${TEST_ACCOUNTS}`;
    expect(n).toBe(made.length);
  });
});
