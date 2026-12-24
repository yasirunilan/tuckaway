import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { makeSignUpAccount, SIGN_UP_MARKER, TERMS_RECORD } from "@/lib/auth/sign-up";
import { readSignUpSettings, type SignUpSettings } from "@/lib/auth/sign-up-settings";
import { SIGN_UP_HOLD_MS } from "@/lib/auth/sign-up-state";

import { NO_EMAIL_SHARE, readEmailShare, setEmailShare, type EmailShare } from "./email-share";
import { linkGoogle, returnAccount, returnIdentity, returnReads, returnSteps, serviceRole, startGoogle, WORKSPACE, type GoogleAccount } from "./google-return";
import { admin, anon, blockedBy, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, sealedItem, signInWithCode, type TestUser } from "./helpers";
import { codeIn, mailAfter, waitForMail } from "./mail";
import { totp } from "./totp";

// Creating an account from the sign-in page (USE-106, threats 37 and 226 to
// 228). The sign-up module is called the way the create-account step's
// server function calls it: through runSignUp, with the real sign_up_state()
// asked as a visitor and the real module holding the service key. The
// browser's code request is the real one too, and its email arrives in the
// local mailbox.
//
// This file changes the cap on accounts and counts every account on the
// stack, so it runs alone (tests/db/stack-alone.json). It sets new accounts'
// share of the sign-in emails (USE-104) out of its way: its own code
// requests would use it up. tests/db/sign-in-emails.test.ts tests the share.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { askSignUpState, runSignUp } = await import("@/lib/auth/sign-up-flow");
const { checkBotToken } = await import("@/lib/auth/bot-check");
const { requestCode } = await import("@/lib/auth/request-code");

const VERSION = "2026-12-01";
const OPEN: SignUpSettings = { open: true, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: VERSION };
const SAME_ORIGIN = new Headers({ origin: "http://app.example.test", host: "app.example.test", "x-forwarded-proto": "http", "sec-fetch-site": "same-origin" });

const made: string[] = [];
let limits: { items_max: number; items_per_day: number; files_bytes_max: string; accounts_max: number };
let emailShare: EmailShare;

const address = (name: string) => `${name}-${randomUUID()}@example.com`;

/** The create-account step's server function, as it runs in the app, with `settings` and a record of calls to the module. */
function signUp(email: string, { settings = OPEN, calls = [] as string[] } = {}) {
  const data = new FormData();
  data.set("email", email);
  data.set("agree", "yes");
  data.set("terms", VERSION);
  const lines: string[] = [];
  const started = Date.now();
  return runSignUp(data, {
    headers: async () => SAME_ORIGIN,
    settings: () => settings,
    // The real check, switched off as off-host (BOT_CHECK=off): it asks
    // nobody. The check itself is tested in src/lib/auth/bot-check.test.ts
    // and through the built app in tests/built/sign-up.test.ts.
    botCheck: (token, hostname) =>
      checkBotToken(token, hostname, {
        env: { BOT_CHECK: "off" },
        fetcher: async () => {
          throw new Error("The bot check must not reach Cloudflare here.");
        },
        log: (line) => void lines.push(line),
      }),
    signUpState: async () => {
      calls.push("state");
      return askSignUpState();
    },
    makeAccount: async (typed, version) => {
      calls.push("make");
      return makeSignUpAccount(typed, version, admin);
    },
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => void lines.push(line),
  }).then((reply) => ({ reply, ms: Date.now() - started, lines }));
}

async function idOf(email: string): Promise<string | null> {
  const [row] = await sql`select id from auth.users where email = ${email}`;
  if (row) made.push(row.id);
  return row?.id ?? null;
}

/** The account's row as the sign-in service stores it, whole. */
async function rowOf(id: string): Promise<string> {
  const [row] = await sql`select to_jsonb(u) as row from auth.users u where id = ${id}`;
  return JSON.stringify(row.row);
}

const counted = async () => Number((await sql`select private.counted_accounts() as n`)[0].n);
const accounts = async () => Number((await sql`select count(*) as n from auth.users`)[0].n);

async function setAccountsMax(max: number) {
  await sql.unsafe(`create or replace function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
    returns record language sql stable set search_path = '' as $$ select ${limits.items_max}, ${limits.items_per_day}, ${limits.files_bytes_max}::bigint, ${max} $$`);
}

/** Room for every test that wants sign-ups open. */
const roomForAll = async () => setAccountsMax((await counted()) + 100);

/** A sign-in code for `email`, made without sending mail. It works for 10 minutes, and until it is used. */
async function codeFor(email: string): Promise<string> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign-in code: ${link.error?.message}`);
  return code;
}

/** Enters `code` for `email`, as verifyCode does, from a fresh browser. */
async function enter(email: string, code: string) {
  const client = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.verifyOtp({ email, token: code, type: "email" });
  return { session: data.session, error };
}

/** What the sign-in service holds for the account: a first sign-in, sessions, refresh tokens. */
async function signedInState(id: string) {
  const [row] = await sql`select (select last_sign_in_at from auth.users where id = ${id}) as last_sign_in_at,
                                 (select count(*)::int from auth.sessions where user_id = ${id}) as sessions,
                                 (select count(*)::int from auth.refresh_tokens where user_id = ${id}::text) as refresh_tokens`;
  return { ...row };
}

/** A sign-up made by the module, with room, its id recorded for clean-up. */
async function madeSignUp(name: string): Promise<{ email: string; id: string }> {
  const email = address(name);
  expect(await makeSignUpAccount(email, VERSION, admin)).toBe("created");
  return { email, id: (await idOf(email))! };
}

/** Signs in with the emailed code, as a person would: the browser asks for the code, the email arrives. */
async function signInFromMail(email: string): Promise<SupabaseClient> {
  expect(await requestCode(email)).toMatchObject({ step: "code", email });
  const [mail] = await waitForMail(email);
  const code = codeIn(mail);
  const client = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.verifyOtp({ email, token: code, type: "email" });
  expect(error).toBeNull();
  expect(data.session).not.toBeNull();
  return client;
}

beforeAll(async () => {
  const [row] = await sql`select items_max, items_per_day, files_bytes_max::text, accounts_max from private.account_limits()`;
  limits = row as typeof limits;
  expect(limits.accounts_max).toBe(30);
  emailShare = await readEmailShare(sql);
  await setEmailShare(sql, NO_EMAIL_SHARE);
});

afterAll(async () => {
  try {
    await setAccountsMax(limits.accounts_max);
    if (emailShare) await setEmailShare(sql, emailShare);
    for (const id of made) await deleteAccount(id);
  } finally {
    await sql.end();
  }
});

describe("an account made by the create-account step", () => {
  let owner: TestUser;
  let email: string;
  let id: string;
  let client: SupabaseClient;

  beforeAll(async () => {
    await roomForAll();
    owner = await createUserWithData("signup-owner");
    await parkQueuedJobs(owner);
    email = address("signup-new");
    const { reply } = await signUp(email);
    expect(reply).toEqual({ step: "code", email });
    id = (await idOf(email))!;
    expect(id).not.toBeNull();
  });

  afterAll(async () => {
    await deleteUser(owner);
  });

  it("is confirmed, has no password, carries the terms version, and was sent no email by being made", async () => {
    const [row] = await sql`select email_confirmed_at is not null as confirmed, coalesce(encrypted_password, '') as password, last_sign_in_at,
                                   raw_app_meta_data ->> ${TERMS_RECORD} as terms, raw_user_meta_data ? ${SIGN_UP_MARKER} as marked
                              from auth.users where id = ${id}`;
    expect({ ...row }).toEqual({ confirmed: true, password: "", last_sign_in_at: null, terms: VERSION, marked: true });
    expect(await mailAfter(email, 500)).toEqual([]);
  });

  it("signs in with the emailed code, which marks it claimed", async () => {
    client = await signInFromMail(email);
    const [row] = await sql`select last_sign_in_at is not null as claimed from auth.users where id = ${id}`;
    expect(row.claimed).toBe(true);
    const { data } = await client.auth.getUser();
    expect(data.user?.id).toBe(id);
  });

  it("starts with the same defaults as an account the owner script makes", async () => {
    const scriptEmail = address("signup-script");
    const scriptId = await createAccount(scriptEmail);
    made.push(scriptId);
    const script = await signInWithCode(scriptEmail);
    for (const table of ["user_settings", "account_keys", "items", "usage", "capture_tokens"]) {
      const [row] = await sql.unsafe(`select count(*)::int as n from public.${table} where user_id = $1`, [id]);
      expect(row.n, table).toBe(0);
    }
    const [mine, theirs] = await Promise.all([client.rpc("my_limits"), script.rpc("my_limits")]);
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual(theirs.data);
    const [budget, scriptBudget] = await Promise.all([client.rpc("ai_budget_for_me"), script.rpc("ai_budget_for_me")]);
    expect(budget.error).toBeNull();
    expect(budget.data).toEqual(scriptBudget.data);
  });

  // Rule 1 and threat 8, with a freshly made account on one side.
  const TABLES = ["items", "item_content", "item_embeddings", "capture_tokens", "usage", "user_settings", "imports", "item_deletions", "account_keys"] as const;

  it("sees none of another account's rows in any table, while that account sees its own", async () => {
    for (const table of TABLES) {
      const theirs = await client.from(table).select("user_id");
      expect(theirs.error, table).toBeNull();
      expect(theirs.data, table).toEqual([]);
    }
    // Without this, the line above would pass on an empty database.
    const own = await owner.client.from("items").select("user_id");
    expect(own.data).toHaveLength(2);
    expect((await client.from("items").select("id").eq("id", owner.itemId)).data).toEqual([]);
  });

  it("cannot read, list or change another account's files, nor write in its folder", async () => {
    // The owner's look-up works (no session downloads since USE-133), the new account's doesn't.
    expect((await owner.client.storage.from("items").info(owner.filePath)).error).toBeNull();
    expect((await client.storage.from("items").download(owner.filePath)).error).not.toBeNull();
    expect((await client.storage.from("items").info(owner.filePath)).error).not.toBeNull();
    expect((await client.storage.from("items").list(owner.id)).data ?? []).toEqual([]);
    const written = await client.storage.from("items").upload(`${owner.id}/${randomUUID()}.png`, new Uint8Array([1]), { contentType: "application/octet-stream" });
    expect(written.error).not.toBeNull();
    expect((await client.storage.from("items").remove([owner.filePath])).data ?? []).toEqual([]);
    expect((await owner.client.storage.from("items").info(owner.filePath)).error).toBeNull();
  });

  it("and is seen by no other account", async () => {
    const saved = await admin.from("items").insert(await sealedItem({ user_id: id, kind: "note", user_note: "new account's note" })).select("id").single();
    expect(saved.error).toBeNull();
    // Without this, the check below would pass with nothing to find.
    expect((await client.from("items").select("id")).data).toEqual([{ id: saved.data!.id }]);
    for (const table of TABLES) {
      const seen = await owner.client.from(table).select("user_id").eq("user_id", id);
      expect(seen.data, table).toEqual([]);
    }
  });
});

// Threat 37: "Send code" gives every address the same reply, after the same
// wait, and changes no account it did not make.
describe("the same reply for every address", () => {
  const kinds: Record<string, { email: string; id: string; before: string }> = {};

  beforeAll(async () => {
    await roomForAll();
    for (const name of ["existing", "authenticator", "stopped", "invited"]) {
      const email = address(`signup-${name}`);
      let id: string;
      if (name === "invited") {
        // The dashboard's "Send invitation": made, never confirmed.
        const invited = await admin.auth.admin.generateLink({ type: "invite", email });
        id = invited.data.user!.id;
      } else {
        id = await createAccount(email);
      }
      made.push(id);
      if (name === "authenticator") {
        const user = await signInWithCode(email);
        const enrolled = await user.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
        if (enrolled.error) throw enrolled.error;
        const verified = await user.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
        if (verified.error) throw verified.error;
      }
      if (name === "stopped") await sql`select private.stop_account(${email})`;
      kinds[name] = { email, id, before: await rowOf(id) };
    }
  });

  it("answers a new address and each kind of existing one with the same reply, each after the hold", async () => {
    const fresh = address("signup-fresh");
    const runs = await Promise.all([fresh, ...Object.values(kinds).map((kind) => kind.email)].map((email) => signUp(email)));
    await idOf(fresh);
    for (const [index, { reply, ms }] of runs.entries()) {
      const email = index === 0 ? fresh : Object.values(kinds)[index - 1].email;
      expect(reply).toEqual({ step: "code", email });
      expect(ms).toBeGreaterThanOrEqual(SIGN_UP_HOLD_MS - 5);
    }
  });

  it("takes as long for a new address as for one with an account (timing)", async () => {
    // One at a time, so neither waits on the other. Both are held to the
    // same floor; what is left is noise, well under the hold.
    const times: Record<"new" | "existing", number[]> = { new: [], existing: [] };
    for (let round = 0; round < 3; round += 1) {
      const fresh = address("signup-timing");
      const a = await signUp(fresh);
      await idOf(fresh);
      const b = await signUp(kinds.existing.email);
      expect(a.reply).toEqual({ step: "code", email: fresh });
      expect(b.reply).toEqual({ step: "code", email: kinds.existing.email });
      times.new.push(a.ms);
      times.existing.push(b.ms);
    }
    const median = (values: number[]) => [...values].sort((x, y) => x - y)[1];
    for (const ms of [...times.new, ...times.existing]) expect(ms).toBeGreaterThanOrEqual(SIGN_UP_HOLD_MS - 5);
    expect(Math.abs(median(times.new) - median(times.existing))).toBeLessThan(250);
  });

  // QA, 16 Dec 2026: with one place left, a sign-up for an unknown address
  // turned the state to full, and one for a known address left it open, so
  // anyone could tell them apart. No request takes a place now.
  it("with one place left, leaves the state open and the count unchanged for every address, and past the last place", async () => {
    await setAccountsMax((await counted()) + 1);
    const before = await counted();
    const emails = [address("signup-last-new"), kinds.existing.email, kinds.stopped.email, kinds.invited.email, kinds.authenticator.email];
    for (const email of [...emails, address("signup-past-1"), address("signup-past-2"), address("signup-past-3")]) {
      const { reply } = await signUp(email);
      await idOf(email);
      expect(reply).toEqual({ step: "code", email });
      expect((await anon.rpc("sign_up_state")).data, email).toBe("open");
      expect(await counted(), email).toBe(before);
    }
    await roomForAll();
  });

  it("changed no existing account, byte for byte, and made none for them", async () => {
    for (const [name, kind] of Object.entries(kinds)) {
      expect(await rowOf(kind.id), name).toBe(kind.before);
      const [row] = await sql`select count(*)::int as n from auth.users where email = ${kind.email}`;
      expect(row.n, name).toBe(1);
    }
  });

  it("then gets the same answer from the sign-in service for a code: new, existing, with an authenticator, stopped", async () => {
    const fresh = address("signup-code");
    expect((await signUp(fresh)).reply).toEqual({ step: "code", email: fresh });
    await idOf(fresh);
    // Signing in to set up the authenticator sent a code moments ago; within
    // the minute every address is refused alike, so that time is moved back.
    await sql`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = ${kinds.authenticator.id}`;
    const statuses: Record<string, number> = {};
    for (const [name, email] of [["new", fresh], ["existing", kinds.existing.email], ["authenticator", kinds.authenticator.email], ["stopped", kinds.stopped.email]]) {
      const response = await fetch(`${local.url}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: local.anonKey, "content-type": "application/json" },
        body: JSON.stringify({ email, create_user: false }),
      });
      statuses[name] = response.status;
    }
    expect(statuses).toEqual({ new: 200, existing: 200, authenticator: 200, stopped: 200 });
  });
});

describe("closed and full", () => {
  it.each([undefined, "", "on", " open", "OPEN"])("with SIGN_UPS=%j, makes nothing and asks nothing", async (value) => {
    await roomForAll();
    const settings = readSignUpSettings({ SIGN_UPS: value, TERMS_URL: OPEN.termsUrl, PRIVACY_URL: OPEN.privacyUrl, TERMS_VERSION: VERSION });
    const email = address("signup-closed");
    const before = await accounts();
    const calls: string[] = [];
    const { reply, ms } = await signUp(email, { settings, calls });
    expect(reply).toEqual({ step: "refused", reason: "closed" });
    expect(calls).toEqual([]);
    expect(ms).toBeLessThan(SIGN_UP_HOLD_MS);
    expect(await accounts()).toBe(before);
    expect(await idOf(email)).toBeNull();
  });

  it("answers full for every address when the counted accounts reach accounts_max, and closed at 0", async () => {
    const existing = address("signup-full-existing");
    made.push(await createAccount(existing));
    await setAccountsMax(await counted());
    for (const email of [address("signup-full"), existing]) {
      const calls: string[] = [];
      const { reply } = await signUp(email, { calls });
      expect(reply).toEqual({ step: "refused", reason: "full" });
      expect(calls).toEqual(["state"]);
    }
    expect((await anon.rpc("sign_up_state")).data).toBe("full");
    await setAccountsMax(0);
    expect((await signUp(address("signup-zero"))).reply).toEqual({ step: "refused", reason: "closed" });
    expect((await anon.rpc("sign_up_state")).data).toBe("closed");
    await roomForAll();
    expect((await anon.rpc("sign_up_state")).data).toBe("open");
  });
});

// Decision 136, threats 37 and 226: an unclaimed sign-up takes no place, and
// the cap is checked when its code is first entered (sign_up_claim).
describe("the cap, checked at a sign-up's first sign-in", () => {
  it("lets the first of two sign-ups in at the last place and turns the second away without a session, until a place opens", async () => {
    const [first, second] = [await madeSignUp("signup-claim-a"), await madeSignUp("signup-claim-b")];
    const max = (await counted()) + 1;
    await setAccountsMax(max);
    const [firstCode, secondCode] = [await codeFor(first.email), await codeFor(second.email)];

    expect((await enter(first.email, firstCode)).session).not.toBeNull();
    const refused = await enter(second.email, secondCode);
    expect(refused.session).toBeNull();
    // verifyCode reads this answer, and only this one, as "ask the state".
    expect(refused.error?.status).toBe(500);
    expect(await signedInState(second.id)).toEqual({ last_sign_in_at: null, sessions: 0, refresh_tokens: 0 });
    expect(await counted()).toBe(max);
    expect((await anon.rpc("sign_up_state")).data).toBe("full");

    // The refusal used nothing up: the same code works once there is room.
    await setAccountsMax(max + 1);
    expect((await enter(second.email, secondCode)).session).not.toBeNull();
    expect(await counted()).toBe(max + 1);
  });

  it("holds the cap for a claim more than an hour late, and lets it in when there is room", async () => {
    const late = await madeSignUp("signup-late");
    await sql`update auth.users set created_at = now() - interval '61 minutes' where id = ${late.id}`;
    const max = await counted();
    await setAccountsMax(max);
    const code = await codeFor(late.email);
    expect((await enter(late.email, code)).session).toBeNull();
    expect(await counted()).toBeLessThanOrEqual(max);
    expect((await signedInState(late.id)).last_sign_in_at).toBeNull();
    await setAccountsMax(max + 1);
    expect((await enter(late.email, code)).session).not.toBeNull();
  });

  it("counts a claimed sign-up whatever its age, and never lists it", async () => {
    await roomForAll();
    const before = await counted();
    const claimed = await madeSignUp("signup-claimed-old");
    expect(await counted()).toBe(before);
    await signInWithCode(claimed.email);
    expect(await counted()).toBe(before + 1);
    await sql`update auth.users set created_at = now() - interval '61 minutes' where id = ${claimed.id}`;
    expect(await counted()).toBe(before + 1);
    expect((await admin.rpc("unclaimed_sign_ups", { p_limit: 50 })).data).not.toContain(claimed.id);
  });

  it("counts an account with no marker from the start, never lists or removes it, and never refuses its first sign-in", async () => {
    await roomForAll();
    const before = await counted();
    const email = address("signup-unmarked");
    const id = await createAccount(email);
    made.push(id);
    expect(await counted()).toBe(before + 1);
    await sql`update auth.users set created_at = now() - interval '2 hours' where id = ${id}`;
    expect(await counted()).toBe(before + 1);
    expect((await admin.rpc("unclaimed_sign_ups", { p_limit: 50 })).data).not.toContain(id);
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: id })).data).toBe(false);
    await setAccountsMax(await counted());
    expect((await enter(email, await codeFor(email))).session).not.toBeNull();
  });

  it("lets an account already claimed sign in again at the cap and over it", async () => {
    await roomForAll();
    const claimed = await madeSignUp("signup-again");
    await signInWithCode(claimed.email);
    await setAccountsMax(await counted());
    expect((await enter(claimed.email, await codeFor(claimed.email))).session).not.toBeNull();
    await setAccountsMax((await counted()) - 1);
    expect((await enter(claimed.email, await codeFor(claimed.email))).session).not.toBeNull();
  });

  it("refuses every first sign-in at accounts_max = 0", async () => {
    await roomForAll();
    const closed = await madeSignUp("signup-zero-claim");
    await setAccountsMax(0);
    const code = await codeFor(closed.email);
    expect((await enter(closed.email, code)).session).toBeNull();
    expect((await signedInState(closed.id)).last_sign_in_at).toBeNull();
    await roomForAll();
    expect((await enter(closed.email, code)).session).not.toBeNull();
  });

  /** Two more connections, for one transaction to hold while another waits on it. */
  async function twoConnections<T>(run: (one: postgres.Sql, two: postgres.Sql) => Promise<T>): Promise<T> {
    const one = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    const two = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    try {
      return await run(one, two);
    } finally {
      await Promise.all([one.end(), two.end()]);
    }
  }

  /** Waits until a statement matching `like` waits on a lock, for at most 5 seconds; false if none did. */
  async function waitingOnLock(like: string): Promise<boolean> {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; ) {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike ${like}`;
      if (row.n > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  it("makes a second first sign-in at the last place wait for the first, then refuses it with TA001", async () => {
    const [first, second] = [await madeSignUp("signup-lock-a"), await madeSignUp("signup-lock-b")];
    await setAccountsMax((await counted()) + 1);
    const refusal = await twoConnections(async (one, two) => {
      let pending: Promise<unknown> | undefined;
      let waited = false;
      await one.begin(async (tx) => {
        await tx`update auth.users set last_sign_in_at = now() where id = ${first.id}`;
        pending = two`update auth.users set last_sign_in_at = now() where id = ${second.id}`.then(
          () => null,
          (error: unknown) => error,
        );
        waited = await waitingOnLock("update auth.users set last_sign_in_at%");
      });
      expect(waited).toBe(true);
      return pending;
    });
    expect((refusal as { code?: string } | null)?.code).toBe("TA001");
    expect((await signedInState(first.id)).last_sign_in_at).not.toBeNull();
    expect((await signedInState(second.id)).last_sign_in_at).toBeNull();
  });

  it("makes a removal wait for a first sign-in in progress, and then keep the account", async () => {
    await roomForAll();
    const claiming = await madeSignUp("signup-lock-remove");
    await sql`update auth.users set created_at = now() - interval '61 minutes' where id = ${claiming.id}`;
    const removed = await twoConnections(async (one, two) => {
      let pending: Promise<unknown> | undefined;
      let waited = false;
      await one.begin(async (tx) => {
        await tx`update auth.users set last_sign_in_at = now() where id = ${claiming.id}`;
        pending = two`select public.remove_unclaimed_sign_up(${claiming.id}) as removed`.then(([row]) => row.removed);
        waited = await waitingOnLock("select public.remove_unclaimed_sign_up%");
      });
      expect(waited).toBe(true);
      return pending;
    });
    expect(removed).toBe(false);
    expect((await sql`select 1 from auth.users where id = ${claiming.id}`).length).toBe(1);
  });

  // Tidiness, not a guard: Postgres checks EXECUTE on a trigger function when
  // the trigger is created, not when it fires, and a trigger function cannot
  // be called on its own. The sign-in service holds no grant either, and the
  // first sign-ins above still run the trigger.
  it("is granted to no role", async () => {
    const [row] = await sql`
      select has_function_privilege('anon', 'private.sign_up_claim()', 'execute') as anon,
             has_function_privilege('authenticated', 'private.sign_up_claim()', 'execute') as authenticated,
             has_function_privilege('service_role', 'private.sign_up_claim()', 'execute') as service_role,
             has_function_privilege('supabase_auth_admin', 'private.sign_up_claim()', 'execute') as auth_admin`;
    expect({ ...row }).toEqual({ anon: false, authenticated: false, service_role: false, auth_admin: false });
  });
});

// Threat 228: the scheduled run removes only sign-ups nobody claimed.
describe("sign-ups nobody claimed", () => {
  const age = (id: string, minutes: number) => sql`update auth.users set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`;
  const ids: Record<string, string> = {};
  let bystander: TestUser;
  let bystanderBefore: string;

  beforeAll(async () => {
    await roomForAll();
    bystander = await createUserWithData("signup-bystander");
    await parkQueuedJobs(bystander);
    bystanderBefore = await rowOf(bystander.id);
    for (const name of ["old", "young", "claimed", "with_item"]) {
      const email = address(`signup-${name}`);
      expect(await makeSignUpAccount(email, VERSION, admin)).toBe("created");
      ids[name] = (await idOf(email))!;
      if (name === "claimed") await signInWithCode(email);
      if (name === "with_item") {
        const { error } = await admin.from("items").insert(await sealedItem({ user_id: ids[name], kind: "note", user_note: "kept" }));
        expect(error).toBeNull();
      }
      await age(ids[name], name === "young" ? 59 : 61);
    }
    // An account the script made, never signed in, an hour old.
    const plain = address("signup-plain");
    ids.plain = await createAccount(plain);
    made.push(ids.plain);
    await age(ids.plain, 61);
    // A claimed account that set the marker on itself afterwards.
    const self = address("signup-self");
    ids.self = await createAccount(self);
    made.push(ids.self);
    const selfClient = await signInWithCode(self);
    expect((await selfClient.auth.updateUser({ data: { [SIGN_UP_MARKER]: "mine" } })).error).toBeNull();
    await age(ids.self, 61);
  });

  afterAll(async () => {
    await deleteUser(bystander);
  });

  it("lists only the one more than an hour old, never signed in, with the marker", async () => {
    const { data, error } = await admin.rpc("unclaimed_sign_ups", { p_limit: 50 });
    expect(error).toBeNull();
    const ours = (data as string[]).filter((id) => Object.values(ids).includes(id));
    expect(ours.sort()).toEqual([ids.old, ids.with_item].sort());
  });

  // "Send a new code" at minute 58 must not lose the account at minute 60
  // while that code still works. The sign-in service stamps recovery_sent_at
  // with each code it sends; the account is kept until that code expires.
  it("keeps one whose newest code was sent less than 10 minutes ago, until that code expires", async () => {
    const pressed = await madeSignUp("signup-new-code");
    await age(pressed.id, 61);
    expect(await requestCode(pressed.email)).toMatchObject({ step: "code", email: pressed.email });
    await waitForMail(pressed.email);
    const [stamped] = await sql`select recovery_sent_at > now() - interval '1 minute' as recent from auth.users where id = ${pressed.id}`;
    expect(stamped.recent).toBe(true);
    expect((await admin.rpc("unclaimed_sign_ups", { p_limit: 50 })).data).not.toContain(pressed.id);
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: pressed.id })).data).toBe(false);
    await sql`update auth.users set recovery_sent_at = now() - interval '9 minutes' where id = ${pressed.id}`;
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: pressed.id })).data).toBe(false);
    // Positive case: once the code has expired, it goes.
    await sql`update auth.users set recovery_sent_at = now() - interval '11 minutes' where id = ${pressed.id}`;
    expect((await admin.rpc("unclaimed_sign_ups", { p_limit: 50 })).data).toContain(pressed.id);
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: pressed.id })).data).toBe(true);
    expect((await sql`select 1 from auth.users where id = ${pressed.id}`).length).toBe(0);
  });

  // Anyone can ask for a code for any address, so asking every 9 minutes
  // would keep a sign-up's newest code live for ever. Past 24 hours it goes,
  // whatever its codes; before them, a live code keeps it.
  it("removes one nobody claimed within 24 hours even while a code is live, and keeps a younger one with a live code", async () => {
    const day = await madeSignUp("signup-day-old");
    const younger = await madeSignUp("signup-under-a-day");
    await age(day.id, 24 * 60 + 1);
    await age(younger.id, 24 * 60 - 1);
    await sql`update auth.users set recovery_sent_at = now() where id in ${sql([day.id, younger.id])}`;
    const listed = (await admin.rpc("unclaimed_sign_ups", { p_limit: 50 })).data as string[];
    expect(listed).toContain(day.id);
    expect(listed).not.toContain(younger.id);
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: younger.id })).data).toBe(false);
    expect((await sql`select 1 from auth.users where id = ${younger.id}`).length).toBe(1);
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: day.id })).data).toBe(true);
    expect((await sql`select 1 from auth.users where id = ${day.id}`).length).toBe(0);
    // A claimed account, or one with an item, is kept at any age.
    for (const name of ["claimed", "with_item"]) {
      await age(ids[name], 48 * 60);
      expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids[name] })).data, name).toBe(false);
      await age(ids[name], 61);
    }
  });

  it("removes it, keeps every other one, and checks again under the lock", async () => {
    for (const name of ["young", "claimed", "with_item", "plain", "self"]) {
      const { data, error } = await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids[name] });
      expect(error, name).toBeNull();
      expect(data, name).toBe(false);
      expect((await sql`select 1 from auth.users where id = ${ids[name]}`).length, name).toBe(1);
    }
    const { data, error } = await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids.old });
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect((await sql`select 1 from auth.users where id = ${ids.old}`).length).toBe(0);
    expect((await sql`select 1 from auth.identities where user_id = ${ids.old}`).length).toBe(0);
    // Again: nothing left to remove.
    expect((await admin.rpc("remove_unclaimed_sign_up", { p_user_id: ids.old })).data).toBe(false);
    expect(await rowOf(bystander.id)).toBe(bystanderBefore);
    expect((await admin.from("items").select("id").eq("user_id", bystander.id)).data).toHaveLength(2);
  });

  it("cannot be listed or removed by a visitor or a signed-in account, nor can an address be looked up", async () => {
    const signedIn = await signInWithCode((await admin.auth.admin.getUserById(bystander.id)).data.user!.email!);
    for (const [who, client] of [["visitor", anon], ["signed in", signedIn], ["the bystander's own client", bystander.client]] as const) {
      expect((await client.rpc("unclaimed_sign_ups", { p_limit: 50 })).error, who).not.toBeNull();
      expect((await client.rpc("remove_unclaimed_sign_up", { p_user_id: ids.with_item })).error, who).not.toBeNull();
      expect((await client.rpc("sign_up_address_taken", { p_email: "anyone@example.com" })).error, who).not.toBeNull();
    }
    expect((await sql`select 1 from auth.users where id = ${ids.with_item}`).length).toBe(1);
    // sign_up_state is the one a visitor may call, and it says no number.
    expect(typeof (await anon.rpc("sign_up_state")).data).toBe("string");
  });

  it("refuses limits outside 1 to 50", async () => {
    for (const limit of [0, 51, null]) expect((await admin.rpc("unclaimed_sign_ups", { p_limit: limit })).error).not.toBeNull();
  });
});

// Threat 92 (USE-245; the architect's plan 888076dc on USE-243, section 10):
// the scheduled removal keeps taking the sign-up's row first, then takes its
// identities without waiting. A Google sign-in's return for an account
// already linked updates the identity (411) and keeps it while it waits for
// the account's row (414), so the removal keeps a sign-up whose identity is
// held that run, instead of meeting the return in a deadlock. A deletion
// makes the account's request counts first, whose foreign key locks the
// account's row, so the removal meets it there, before either holds an
// identity. The return is the stand-in of tests/db/google-return.ts, run as
// the sign-in service's role.
describe("removing a sign-up nobody claimed while a Google sign-in comes back for it (USE-245, threat 92)", () => {
  const ROUNDS = 25;
  /** The USE-245 block, exactly as the migration writes it: the control takes it out. */
  const SKIP_HELD = "  begin\n    perform 1 from auth.identities i where i.user_id = v_id order by i.id for update nowait;\n  exception when lock_not_available then\n    return false;\n  end;\n";
  const GONE = { account: 0, identities: 0, flows: 0, log: 0 };

  type Claimable = GoogleAccount & { flow: string; earlier: string };
  type Step = (tx: postgres.TransactionSql) => Promise<string>;
  type Control = { sql: string; fn: string };

  const mine: Claimable[] = [];
  const service = serviceRole(local.dbUrl);
  // A connection for each side, so that a side that waits holds only its own.
  const [sweeper, deleter, holder] = [0, 1, 2].map(() => postgres(local.dbUrl, { max: 1, onnotice: () => {} }));

  beforeAll(async () => {
    await roomForAll();
  });

  afterAll(async () => {
    try {
      // A control whose removal was the side aborted, or a case that failed, leaves its sign-up; the deletion clears its sign-in records after it.
      for (const a of mine) await sql`select private.delete_account_now(${a.id}::uuid)`;
      // What a control's return wrote, or a case that failed, and Google sign-ins never finished.
      for (const a of mine) await sql`select private.forget_sign_in_records(${a.id}::uuid, ${a.email})`;
      await sql`delete from auth.flow_state where id = any(${mine.flatMap((a) => [a.flow, a.earlier])}::uuid[])`;
    } finally {
      await Promise.all([service, sweeper, deleter, holder].map((conn) => conn.end()));
    }
  });

  /**
   * A sign-up nobody claimed, more than an hour old, at the made-up
   * Workspace domain, with a Google identity linked, as a Google attempt
   * turned away for want of room can leave one, and that attempt's
   * flow-state row naming it, which the removal forgets. Then a Google
   * sign-in in progress: the return's own flow-state row.
   */
  async function claimable(): Promise<Claimable> {
    const email = `signup-google-${randomUUID()}@${WORKSPACE}`;
    expect(await makeSignUpAccount(email, VERSION, admin)).toBe("created");
    const id = (await idOf(email))!;
    await sql`update auth.users set created_at = now() - interval '61 minutes' where id = ${id}`;
    const a: Claimable = { id, email, identityId: "", flow: "", earlier: randomUUID() };
    mine.push(a);
    a.identityId = await linkGoogle(service, id, email);
    await service`
      insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
      values (${a.earlier}, ${id}, 'google', 'oauth', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
    a.flow = await startGoogle(service);
    return a;
  }

  /** What the removal would delete of the sign-up: its row, its identities, and the sign-in records it forgets, matched as forget_sign_in_records matches them. */
  async function rowsOf(a: Claimable) {
    const [row] = await sql`
      select (select count(*)::int from auth.users where id = ${a.id}) as account,
             (select count(*)::int from auth.identities where user_id = ${a.id}) as identities,
             (select count(*)::int from auth.flow_state where user_id = ${a.id}) as flows,
             (select count(*)::int from auth.audit_log_entries l
               where l.payload ->> 'actor_id' = ${a.id} or l.payload -> 'traits' ->> 'user_id' = ${a.id}
                  or lower(l.payload ->> 'actor_username') = ${a.email} or lower(l.payload -> 'traits' ->> 'user_email') = ${a.email}) as log`;
    return { ...row } as typeof GONE;
  }

  /** A call's answer, or its error code. */
  const outcome = (run: Promise<string>) => run.catch((error: { code?: string }) => `error:${error.code ?? "unknown"}`);

  /**
   * Start `run` on `conn`, in a transaction of its own, after `before` (a
   * control's temporary function, made on the connection that runs it).
   * Resolves with the transaction's process id once `run` is sent; `answer`
   * is its answer or its error code.
   */
  async function startOn(conn: postgres.Sql, run: Step, before?: string) {
    let started!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => (started = resolve));
    const answer = outcome(
      conn.begin(async (tx) => {
        // A cycle is found after deadlock_timeout (1 s); this only keeps anything else from hanging.
        await tx`set local lock_timeout = '20s'`;
        if (before) await tx.unsafe(before);
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        started(pid as number);
        return run(tx);
      }),
    );
    const pid = await Promise.race([ready, answer]);
    if (typeof pid === "string") throw new Error(`the call ended before it was sent: ${pid}`);
    return { pid, answer };
  }

  /**
   * Run `first` in a transaction on `conn` and keep it open: `finish` runs
   * `second` and commits, and resolves with its answer or its error code.
   * Resolves once `first` has run, with the transaction's process id.
   */
  async function holdSteps(conn: postgres.Sql, first: (tx: postgres.TransactionSql) => Promise<unknown>, second: Step) {
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    let held!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => (held = resolve));
    const done = outcome(
      conn.begin(async (tx) => {
        await tx`set local lock_timeout = '20s'`;
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        await first(tx);
        held(pid as number);
        await gate;
        return second(tx);
      }),
    );
    const pid = await Promise.race([ready, done]);
    if (typeof pid === "string") throw new Error(`the held call ended before its second step: ${pid}`);
    return { pid, finish: () => (go(), done) };
  }

  /** A lock held on `holder` until `finish` is called. */
  const holdLock = (lock: (tx: postgres.TransactionSql) => Promise<unknown>) => holdSteps(holder, lock, async () => "released");

  /** The worker's call for the sign-up, on `sweeper` as the owner, whose rights it runs with either way, or the control's temporary copy: "true", "false", or its error code. */
  const startSweep = (a: Claimable, control?: Control) =>
    startOn(
      sweeper,
      async (tx) => {
        const [row] = await tx.unsafe(`select ${control?.fn ?? "public.remove_unclaimed_sign_up"}($1::uuid) as removed`, [a.id]);
        return String(row.removed);
      },
      control?.sql,
    );

  /** The account's deletion on `deleter`, as the app's server function and the owner's SQL Editor run it: "deleted", "not_found", or its error code. */
  const startDeletion = (a: Claimable) =>
    startOn(deleter, async (tx) => {
      const [row] = await tx`select private.delete_account_now(${a.id}::uuid) as answer`;
      return row.answer as string;
    });

  /** The return, whole, on the service's role: "committed", or its error code. */
  const startReturn = (a: Claimable) => startOn(service, (tx) => returnSteps(tx, a, a.flow));

  /** The return held just after its identity's update (411), whose row it keeps: `finish` sends it on to the account (414) and commits. */
  const returnAtIdentity = (a: Claimable) =>
    holdSteps(
      service,
      async (tx) => {
        await returnReads(tx, a);
        await returnIdentity(tx, a);
      },
      (tx) => returnAccount(tx, a, a.flow),
    );

  /**
   * remove_unclaimed_sign_up as it is now without the USE-245 block, in
   * main's order, as a temporary function with the caller's rights: here the
   * owner's. On a stack without the migration there is no block to take out.
   */
  async function sweepAsOnMain(): Promise<Control> {
    const [row] = await sql`select prosrc from pg_proc where oid = 'public.remove_unclaimed_sign_up(uuid)'::regprocedure`;
    const old = (row.prosrc as string).split(SKIP_HELD).join("");
    expect(old).not.toMatch(/\bnowait\b/);
    expect(old).not.toContain("$old$");
    return {
      sql: `create or replace function pg_temp.remove_unclaimed_sign_up_on_main(p_user_id uuid) returns boolean language plpgsql set search_path = '' as $old$${old}$old$`,
      fn: "pg_temp.remove_unclaimed_sign_up_on_main",
    };
  }

  /** The tables outside the catalog that the backend `pid` holds a lock on, asked on `sql`. */
  async function tablesLockedBy(pid: number): Promise<string[]> {
    const rows = await sql`
      select distinct l.relation::regclass::text as name from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
       where l.pid = ${pid} and l.locktype = 'relation' and l.granted and c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
       order by 1`;
    return rows.map((row) => row.name as string);
  }

  /** The database's count of deadlocks, read once the statistics have settled, as tests/db/delete-account.test.ts reads it. */
  async function settledDeadlocks(): Promise<number> {
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    const [row] = await sql`select deadlocks::int as n from pg_stat_database where datname = current_database()`;
    return row.n as number;
  }

  /**
   * The answer of a call that must never wait for the backend `holder`:
   * resolves with it, and fails the moment the backend `pid` waits for a
   * lock `holder` holds. Asked every 25 ms on `sql`. The answer alone can't
   * tell: a removal that waited for the identity would still answer false
   * once startOn's lock_timeout (20 s) raised the same lock_not_available
   * the block catches (QA, comment c0ea3b08 on USE-245). Whether it waited
   * is read from the database, not from a clock, so a slow machine can't
   * fail it and a wait of any length can't pass.
   */
  async function answerWithoutWaitingFor(pid: number, holder: number, answer: Promise<string>): Promise<string> {
    let settled: string | undefined;
    void answer.then((value) => (settled = value));
    const deadline = Date.now() + 15_000;
    for (;;) {
      if (settled !== undefined) return settled;
      const [row] = await sql`select ${holder}::int = any(pg_blocking_pids(${pid}::int)) as blocked`;
      if (row.blocked) throw new Error("the removal waited for a lock the return holds");
      if (settled !== undefined) return settled;
      if (Date.now() > deadline) throw new Error("the removal neither answered nor waited for the return");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  it("H1. keeps a sign-up whose identity a Google sign-in's return (stand-in) holds after its identity's update: false at once, nothing changed, and the return then finishes; the next run removes it", async () => {
    const a = await claimable();
    const before = await rowsOf(a);
    expect(before).toMatchObject({ account: 1, flows: 1 });
    expect(before.identities).toBeGreaterThan(0);
    expect(before.log).toBeGreaterThan(0);
    const r = await returnAtIdentity(a);
    try {
      // Answered while the return still holds the identity, and never waiting for it on the way.
      const sweeping = await startSweep(a);
      expect(await answerWithoutWaitingFor(sweeping.pid, r.pid, sweeping.answer)).toBe("false");
      expect(await rowsOf(a)).toEqual(before);
      expect(await r.finish()).toBe("committed");
    } finally {
      await r.finish();
    }
    // The return's account steps: its log row, and its flow-state row filled with the sign-up.
    expect(await rowsOf(a)).toEqual({ ...before, flows: before.flows + 1, log: before.log + 1 });
    // The next run decides again, by the same rules.
    expect(await (await startSweep(a)).answer).toBe("true");
    expect(await rowsOf(a)).toEqual(GONE);
  }, 60_000);

  it("H1 with the removal as on main: it takes the sign-up's row and waits for the identity the return holds, the return waits for the row, and Postgres aborts one side", async () => {
    const a = await claimable();
    const r = await returnAtIdentity(a);
    try {
      const sweeping = await startSweep(a, await sweepAsOnMain());
      // In its delete's cascade, at the identity.
      await blockedBy(sql, sweeping.pid, r.pid, sweeping.answer, { what: "the removal" });
      const [returned, swept] = await Promise.all([r.finish(), sweeping.answer]);
      if (swept === "error:40P01") expect(returned).toBe("committed");
      else expect([returned, swept]).toEqual(["error:40P01", "true"]);
    } finally {
      await r.finish();
    }
  }, 60_000);

  it("D1. a deletion first, held at its lock on the identities: the removal waits at the sign-up's row, the deletion ends `deleted`, and the removal answers false", async () => {
    const a = await claimable();
    const h = await holdLock((tx) => tx`select 1 from auth.identities where user_id = ${a.id} for update`);
    try {
      const deleting = await startDeletion(a);
      // At its USE-243 lock, holding the key share its request counts took on the sign-up's row.
      await blockedBy(sql, deleting.pid, h.pid, deleting.answer, { what: "the deletion" });
      const sweeping = await startSweep(a);
      // At the sign-up's row, for that key share, holding nothing.
      await blockedBy(sql, sweeping.pid, deleting.pid, sweeping.answer, { what: "the removal" });
      expect(await h.finish()).toBe("released");
      expect(await Promise.all([deleting.answer, sweeping.answer])).toEqual(["deleted", "false"]);
    } finally {
      await h.finish();
    }
    expect(await rowsOf(a)).toEqual(GONE);
  }, 60_000);

  it("S1. the removal first, held at a sign-in record it forgets: a deletion waits at its first statement, then the removal answers true and the deletion `not_found`", async () => {
    const a = await claimable();
    // The earlier attempt's flow-state row, which the removal deletes once it holds the sign-up's row and its identities.
    const h = await holdLock((tx) => tx`select 1 from auth.flow_state where id = ${a.earlier} for update`);
    try {
      const sweeping = await startSweep(a);
      await blockedBy(sql, sweeping.pid, h.pid, sweeping.answer, { what: "the removal" });
      // It holds the identities.
      expect(await outcome(sql`select 1 from auth.identities where user_id = ${a.id} for key share nowait`.then(() => "locked"))).toBe("error:55P03");
      const deleting = await startDeletion(a);
      await blockedBy(sql, deleting.pid, sweeping.pid, deleting.answer, { what: "the deletion" });
      // At its first statement, the request counts it makes, whose foreign key waits for the sign-up's row; it has locked none of its capture tokens (step 1).
      const locked = await tablesLockedBy(deleting.pid);
      expect(locked).toContain("private.request_counts");
      expect(locked).not.toContain("public.capture_tokens");
      expect(await h.finish()).toBe("released");
      expect(await Promise.all([sweeping.answer, deleting.answer])).toEqual(["true", "not_found"]);
    } finally {
      await h.finish();
    }
    expect(await rowsOf(a)).toEqual(GONE);
  }, 60_000);

  // USE-242's Done when, line 6. The return reads the sign-up and takes
  // nothing, so the removal goes first and clears the sign-in records; the
  // return's writes come after it, and the service's database library
  // doesn't check that they found a row. Its flow-state row is then refused,
  // so the service sends the browser back with an error and not a code, and
  // the app shows its ordinary Google "failed" notice
  // (src/lib/auth/google-flow.test.ts).
  it("L6. a Google sign-in's return (stand-in) that read the sign-up just before the removal and writes just after it: the removal answers true without waiting, the return is refused at its flow-state row, nothing names the sign-up, and the return's own row gets no account and no code", async () => {
    const a = await claimable();
    const r = await holdSteps(
      service,
      (tx) => returnReads(tx, a),
      async (tx) => {
        await returnIdentity(tx, a);
        return returnAccount(tx, a, a.flow);
      },
    );
    try {
      const sweeping = await startSweep(a);
      expect(await answerWithoutWaitingFor(sweeping.pid, r.pid, sweeping.answer)).toBe("true");
      expect(await r.finish()).toBe("error:23503");
    } finally {
      await r.finish();
    }
    expect(await rowsOf(a)).toEqual(GONE);
    const [flow] = await sql`select user_id, auth_code_issued_at from auth.flow_state where id = ${a.flow}`;
    expect({ ...flow }).toEqual({ user_id: null, auth_code_issued_at: null });
  }, 60_000);

  it("R1. a removal and the sign-up's deletion at the same moment, 25 times: exactly one of them removes it, and no deadlock", async () => {
    const before = await settledDeadlocks();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await claimable();
      const [swept, deleted] = await Promise.all([startSweep(a).then((s) => s.answer), startDeletion(a).then((d) => d.answer)]);
      expect(["true not_found", "false deleted"]).toContain(`${swept} ${deleted}`);
      expect(await rowsOf(a)).toEqual(GONE);
    }
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);

  it("R2. a removal and a Google sign-in's return (stand-in) for the sign-up at the same moment, 25 times: the return finishes, or is refused once the removal has gone first, the removal removes or keeps the sign-up, and no deadlock", async () => {
    const before = await settledDeadlocks();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = await claimable();
      const [swept, returned] = await Promise.all([startSweep(a).then((s) => s.answer), startReturn(a).then((r) => r.answer)]);
      // Since USE-242 a return that comes after the removal is refused at its flow-state row (threat 233).
      expect(["true committed", "false committed", "true error:23503"]).toContain(`${swept} ${returned}`);
      // A removed sign-up leaves nothing, whichever came first.
      if (swept === "true") expect(await rowsOf(a)).toEqual(GONE);
      else expect((await rowsOf(a)).account).toBe(1);
    }
    expect(await settledDeadlocks()).toBe(before);
  }, 180_000);
});
