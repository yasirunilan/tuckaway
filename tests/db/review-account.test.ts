import { createHash, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { reviewSignIn } from "@/lib/auth/review-sign-in";

import { expectShortToken } from "./app-session";
import { admin, anon, blockedBy, createAccount, createUserWithData, deleteAccount, deleteUser, parkQueuedJobs, sealedItem, signInWithCode, waiterOf, type TestUser } from "./helpers";
import { codeIn, mailAfter, waitForMail } from "./mail";
import { totp } from "./totp";

// USE-110, threats 196 and 260 to 263: Google Play's reviewers sign in to one
// account, the review account, with a fixed code in place of an emailed one.
// The app compares the code (src/lib/auth/review-code.ts); these tests cover
// the database's half and the real sign-in service: which account it opens,
// how often, what that account can't do, and that it is isolated from every
// other account like any account.
//
// Runs alone (tests/db/stack-alone.json): there is one review account on a
// stack, and these tests mark, unmark and stop it.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 3, onnotice: () => {} });

const made: string[] = [];
const address = (name: string) => `${name}-${randomUUID()}@example.test`;
const visitor = () => createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
const hash = () => createHash("sha256").update(randomUUID()).digest("hex");

type Account = { id: string; email: string };

async function account(name: string): Promise<Account> {
  const email = address(name);
  const id = await createAccount(email);
  made.push(id);
  return { id, email };
}

const mark = async (email: string) => (await sql`select private.mark_review_account(${email}) as id`)[0].id as string;
const unmark = () => sql`select private.unmark_review_account()`;
const marked = async () => (await sql`select user_id from private.review_account`).map((row) => row.user_id as string);

/** What the review sign-in module's one database call answers, as one row. */
async function ask(email: string | null): Promise<{ outcome: string; user_id: string | null }> {
  const { data, error } = await admin.rpc("review_sign_in", { p_email: email });
  if (error) throw new Error(`review_sign_in: ${error.code}`);
  return Array.isArray(data) ? data[0] : data;
}

const reviewCounts = async (id: string) =>
  (await sql`select minute_count, day_count from private.request_counts where user_id = ${id} and kind = 'review'`).map((row) => ({ minute: row.minute_count as number, day: row.day_count as number }));
const clearCounts = (id: string) => sql`delete from private.request_counts where user_id = ${id} and kind = 'review'`;
/** Starts a new minute for the review account's count, so the store alone decides the next call. */
const nextMinute = () => sql`update private.request_counts set minute_count = 0 where user_id = ${review.id} and kind = 'review'`;
/** The store of review sign-ins (decision 176): how much is used, as of when. */
const store = async () => {
  const [row] = await sql`select sign_ins::text as used, sign_ins_at as at from private.review_account`;
  return { used: row.used as string, at: (row.at as Date).toISOString() };
};
const refill = () => sql`update private.review_account set sign_ins = 0`;
const codeRows = async (id: string) => Number((await sql`select count(*)::int as n from private.sign_in_emails where user_id = ${id} and kind = 'code'`)[0].n);
const sessionsOf = async (id: string) => Number((await sql`select count(*)::int as n from auth.sessions where user_id = ${id}`)[0].n);

/** Moves the account's last code two minutes back, with every trigger off, so the sign-in service sends it another now. */
async function minutePassed(id: string) {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = ${id}`;
  });
}

/** Makes a session two minutes older than it is, as the deletion's minute reads it. */
async function older(client: SupabaseClient) {
  const token = (await client.auth.getSession()).data.session?.access_token;
  if (!token) throw new Error("no session");
  await sql`update auth.sessions set created_at = created_at - interval '2 minutes' where id = ${claimsOf(token).session_id as string}`;
}

/** Signs in as the sign-in server function does: the module's one-time sign-in, exchanged by a fresh browser. */
async function reviewSession(email: string): Promise<SupabaseClient> {
  const link = await reviewSignIn(email, admin);
  if (!link.ok) throw new Error(`review sign-in: ${link.outcome}`);
  const client = visitor();
  const { data, error } = await client.auth.verifyOtp({ token_hash: link.tokenHash, type: "recovery" });
  if (error || !data.session) throw new Error(`exchange: ${error?.code ?? "no session"}`);
  return client;
}

let review: Account;
let sampleId: string;
let other: TestUser;
let otherEmail: string;

beforeAll(async () => {
  // A stack this file ran on before may hold a mark.
  await unmark();
  review = await account("review");
  // The review account holds made-up sample items only.
  const sample = await sealedItem({ user_id: review.id, kind: "link", source_url: "https://example.com/sample-recipe", user_note: "A made-up sample note" });
  const inserted = await admin.from("items").insert(sample).select("id").single();
  if (inserted.error) throw new Error(`sample item: ${inserted.error.code}`);
  sampleId = inserted.data.id;
  other = await createUserWithData("review-other");
  made.push(other.id);
  await parkQueuedJobs(other);
  otherEmail = (await sql`select email from auth.users where id = ${other.id}`)[0].email as string;
  expect(await mark(review.email)).toBe(review.id);
});

afterAll(async () => {
  await unmark();
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

beforeEach(async () => {
  await clearCounts(review.id);
  await refill();
});

/** Puts the mark back on the review account after a test that moved it. */
async function markReviewAgain() {
  await unmark();
  expect(await mark(review.email)).toBe(review.id);
}

describe("the mark", () => {
  it("is one row, readable and writable by the database owner alone, with row-level security and a non-null user_id", async () => {
    const [table] = await sql`
      select c.relrowsecurity as rls, (select count(*)::int from pg_policy where polrelid = c.oid) as policies,
             (select attnotnull from pg_attribute where attrelid = c.oid and attname = 'user_id') as user_id_not_null,
             (select confdeltype from pg_constraint where conrelid = c.oid and contype = 'f') as on_delete
        from pg_class c where c.oid = 'private.review_account'::regclass`;
    expect({ ...table }).toEqual({ rls: true, policies: 0, user_id_not_null: true, on_delete: "c" });
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [row] = await sql`select has_table_privilege(${role}, 'private.review_account', 'select, insert, update, delete, truncate, references, trigger') as can`;
      expect(row.can, role).toBe(false);
    }
    for (const [name, client] of [["anon", anon], ["other", other.client], ["service", admin]] as const) {
      const table = client.schema("private").from("review_account");
      expect((await table.select("user_id")).data ?? [], name).toEqual([]);
      expect((await table.insert({ user_id: other.id })).error, name).not.toBeNull();
    }
    expect(await marked()).toEqual([review.id]);
    // One row at most, whoever writes it.
    await expect(sql`insert into private.review_account (user_id) values (${other.id})`).rejects.toMatchObject({ code: "23505" });
    await expect(sql`insert into private.review_account (user_id, one_row) values (${other.id}, false)`).rejects.toMatchObject({ code: "23514" });
    // The store holds 30, never more and never less than none.
    for (const used of [-1, 30.5, 31]) await expect(sql`update private.review_account set sign_ins = ${used}`).rejects.toMatchObject({ code: "23514" });
    for (const used of [0, 30]) await sql`update private.review_account set sign_ins = ${used}`;
  });

  it("is made and changed by the database owner alone", async () => {
    const rows = await sql`
      select p.proname as name, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('mark_review_account', 'unmark_review_account', 'end_review_sessions', 'review_limits')
       order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual(
      ["end_review_sessions", "mark_review_account", "review_limits", "unmark_review_account"].map((name) => ({ name, definer: false, anon: false, authenticated: false, service_role: false })),
    );
    for (const client of [anon, other.client, admin]) {
      expect((await client.schema("private").rpc("mark_review_account", { p_email: otherEmail })).error).not.toBeNull();
      expect((await client.rpc("mark_review_account", { p_email: otherEmail })).error).not.toBeNull();
      expect((await client.schema("private").rpc("unmark_review_account")).error).not.toBeNull();
    }
    expect(await marked()).toEqual([review.id]);
    // per_day is the highest count_request takes: it is never meant to refuse (decision 176).
    expect({ ...(await sql`select * from private.review_limits()`)[0] }).toEqual({ per_minute: 2, per_day: 9999999, store: 30, refill_seconds: 8640 });
  });

  it("answers the same account again, by its address in any case, and changes nothing", async () => {
    const [before] = await sql`select marked_at from private.review_account`;
    expect(await mark(review.email)).toBe(review.id);
    expect(await mark(`  ${review.email.toUpperCase()} `)).toBe(review.id);
    const [after] = await sql`select marked_at from private.review_account`;
    expect(after.marked_at).toEqual(before.marked_at);
  });

  it("refuses an address with no account", async () => {
    await expect(mark(address("nobody"))).rejects.toMatchObject({ code: "P0002" });
    expect(await marked()).toEqual([review.id]);
  });

  it("refuses another account while one is marked, and marks it once the first is unmarked", async () => {
    const next = await account("review-next");
    await expect(mark(next.email)).rejects.toThrow("Another account is the review account.");
    expect(await marked()).toEqual([review.id]);
    await unmark();
    expect(await marked()).toEqual([]);
    expect(await mark(next.email)).toBe(next.id);
    expect(await marked()).toEqual([next.id]);
    await markReviewAgain();
  });

  it("refuses an account with an authenticator app, finished or not", async () => {
    const withApp = await account("review-app");
    const client = await signInWithCode(withApp.email);
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (enrolled.error) throw enrolled.error;
    await unmark();
    try {
      await expect(mark(withApp.email)).rejects.toThrow("That account has an authenticator app.");
      expect(await marked()).toEqual([]);
      // Positive case: without it, the same account is marked.
      await sql`delete from auth.mfa_factors where user_id = ${withApp.id}`;
      expect(await mark(withApp.email)).toBe(withApp.id);
    } finally {
      await markReviewAgain();
    }
  });

  it("refuses an account with a capture token that isn't revoked, and takes one whose tokens are all revoked", async () => {
    const withToken = await account("review-token");
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${withToken.id}, ${hash()}, 'phone')`;
    await unmark();
    try {
      await expect(mark(withToken.email)).rejects.toThrow("That account has a capture token that isn't revoked.");
      expect(await marked()).toEqual([]);
      await sql`update public.capture_tokens set revoked_at = now() where user_id = ${withToken.id}`;
      expect(await mark(withToken.email)).toBe(withToken.id);
    } finally {
      await markReviewAgain();
    }
  });

  it("goes with the account when the account is deleted", async () => {
    const gone = await account("review-gone");
    await unmark();
    try {
      expect(await mark(gone.email)).toBe(gone.id);
      await deleteAccount(gone.id);
      expect(await marked()).toEqual([]);
      expect(await ask(gone.email)).toEqual({ outcome: "not_review", user_id: null });
    } finally {
      await markReviewAgain();
    }
  });
});

describe("review_sign_in", () => {
  it("can be called with the service key alone", async () => {
    for (const client of [anon, other.client]) {
      const { data, error } = await client.rpc("review_sign_in", { p_email: review.email });
      expect(error?.code).toBe("42501");
      expect(data).toBeNull();
    }
    expect(await reviewCounts(review.id)).toEqual([]);
    // Positive case: the service key gets an answer, and counts it.
    expect(await ask(review.email)).toEqual({ outcome: "ok", user_id: review.id });
    expect(await reviewCounts(review.id)).toEqual([{ minute: 1, day: 1 }]);
  });

  it("answers ok for the marked account's address as the sign-in page sends it, or in another case", async () => {
    expect(await ask(review.email)).toEqual({ outcome: "ok", user_id: review.id });
    expect(await ask(` ${review.email.toUpperCase()} `)).toEqual({ outcome: "ok", user_id: review.id });
  });

  it("answers not_review, and writes nothing, for any other address, for none, and while nothing is marked", async () => {
    for (const email of [otherEmail, address("nobody"), "", null]) expect(await ask(email)).toEqual({ outcome: "not_review", user_id: null });
    expect(await reviewCounts(review.id)).toEqual([]);
    expect(await reviewCounts(other.id)).toEqual([]);
    await unmark();
    try {
      expect(await ask(review.email)).toEqual({ outcome: "not_review", user_id: null });
      expect(await reviewCounts(review.id)).toEqual([]);
    } finally {
      await markReviewAgain();
    }
  });

  it("answers stopped, and counts nothing, while the owner has stopped the account", async () => {
    await sql`select * from private.stop_account(${review.email})`;
    try {
      expect(await ask(review.email)).toEqual({ outcome: "stopped", user_id: null });
      expect(await reviewCounts(review.id)).toEqual([]);
    } finally {
      await sql`select private.restart_account(${review.email})`;
    }
    expect(await ask(review.email)).toEqual({ outcome: "ok", user_id: review.id });
  });

  // USE-265: the same answer every other check of a stopped account gives,
  // for a stop that ended nothing as well: here the mark set directly.
  it("answers stopped, and counts and uses nothing, for the stop's mark set directly, and ok again once it has run out", async () => {
    const full = await store();
    await sql`update auth.users set banned_until = now() + interval '100 years' where id = ${review.id}`;
    try {
      expect(await ask(review.email)).toEqual({ outcome: "stopped", user_id: null });
      expect(await reviewCounts(review.id)).toEqual([]);
      expect(await store()).toEqual(full);
      // A stop that has run out is no stop.
      await sql`update auth.users set banned_until = now() - interval '1 minute' where id = ${review.id}`;
      expect(await ask(review.email)).toEqual({ outcome: "ok", user_id: review.id });
    } finally {
      await sql`update auth.users set banned_until = null where id = ${review.id}`;
    }
  });

  it("allows 2 a minute, counting the refused ones, and 2 more in the next minute", async () => {
    expect((await ask(review.email)).outcome).toBe("ok");
    expect((await ask(review.email)).outcome).toBe("ok");
    expect(await ask(review.email)).toEqual({ outcome: "over_limit", user_id: null });
    expect(await reviewCounts(review.id)).toEqual([{ minute: 3, day: 3 }]);
    await sql`update private.request_counts set minute_start = minute_start - interval '61 seconds' where user_id = ${review.id} and kind = 'review'`;
    expect(await ask(review.email)).toEqual({ outcome: "ok", user_id: review.id });
  });

  it("leaves the store as it is when the minute refuses", async () => {
    expect((await ask(review.email)).outcome).toBe("ok");
    expect((await ask(review.email)).outcome).toBe("ok");
    const before = await store();
    expect(Number(before.used)).toBeCloseTo(2, 3);
    expect((await ask(review.email)).outcome).toBe("over_limit");
    expect(await store()).toEqual(before);
  });

  // Decision 176: a store of 30 that refills by one every 2 hours 24 minutes.
  describe("the store of review sign-ins", () => {
    /** Calls review_sign_in `count` times, each in a minute of its own. */
    async function signIns(count: number) {
      const outcomes: string[] = [];
      for (let call = 0; call < count; call += 1) {
        await nextMinute();
        outcomes.push((await ask(review.email)).outcome);
      }
      return outcomes;
    }

    it("gives 30 from a full store, then refuses the 31st and leaves the store as it is", async () => {
      expect(await signIns(30)).toEqual(Array(30).fill("ok"));
      const empty = await store();
      expect(Number(empty.used)).toBeCloseTo(30, 3);
      expect(await signIns(1)).toEqual(["over_limit"]);
      expect(await store()).toEqual(empty);
    });

    it("gives one more 2 hours 24 minutes later, and then none", async () => {
      await signIns(30);
      await sql`update private.review_account set sign_ins_at = sign_ins_at - interval '2 hours 24 minutes'`;
      expect(await signIns(2)).toEqual(["ok", "over_limit"]);
    });

    it("is full again three days later, and never holds more than 30", async () => {
      await signIns(30);
      await sql`update private.review_account set sign_ins_at = sign_ins_at - interval '3 days'`;
      expect(await signIns(31)).toEqual([...Array(30).fill("ok"), "over_limit"]);
    });

    it("is refilled by the owner in one step", async () => {
      await signIns(30);
      expect(await signIns(1)).toEqual(["over_limit"]);
      await refill();
      expect(await signIns(1)).toEqual(["ok"]);
    });

    it("uses nothing on a refusal: another address, a stopped account, the minute or an empty store", async () => {
      const full = await store();
      expect((await ask(otherEmail)).outcome).toBe("not_review");
      await sql`select * from private.stop_account(${review.email})`;
      try {
        expect((await ask(review.email)).outcome).toBe("stopped");
      } finally {
        await sql`select private.restart_account(${review.email})`;
      }
      expect(await store()).toEqual(full);
      await signIns(30);
      const empty = await store();
      expect(await signIns(3)).toEqual(["over_limit", "over_limit", "over_limit"]);
      expect(await store()).toEqual(empty);
    });

    // count_request counts refused calls in its day too. A day limit there
    // that could be reached would lock the reviewer out until midnight UTC,
    // which the store is there to prevent (the architect's ruling, b479a10a).
    describe("never lets refused calls lock the day", () => {
      it("answers ok in a later minute of the same UTC day after 50 calls the minute refused", async () => {
        expect((await ask(review.email)).outcome).toBe("ok");
        expect((await ask(review.email)).outcome).toBe("ok");
        for (let call = 0; call < 50; call += 1) expect((await ask(review.email)).outcome).toBe("over_limit");
        // Every refused call is in the day's count.
        expect(await reviewCounts(review.id)).toEqual([{ minute: 52, day: 52 }]);
        expect(Number((await store()).used)).toBeCloseTo(2, 3);
        expect(await signIns(1)).toEqual(["ok"]);
      });

      it("answers ok 2 hours 24 minutes later after 50 calls an empty store refused", async () => {
        await sql`update private.review_account set sign_ins = 30, sign_ins_at = pg_catalog.now()`;
        const empty = await store();
        expect(await signIns(50)).toEqual(Array(50).fill("over_limit"));
        expect(await reviewCounts(review.id)).toEqual([{ minute: 1, day: 50 }]);
        expect(await store()).toEqual(empty);
        await sql`update private.review_account set sign_ins_at = sign_ins_at - interval '2 hours 24 minutes'`;
        expect(await signIns(1)).toEqual(["ok"]);
      });
    });
  });

  it("is the only way to count a review sign-in: a session can't, for itself or for the review account", async () => {
    const reviewer = await reviewSession(review.email);
    const before = await reviewCounts(review.id);
    for (const client of [reviewer, other.client]) {
      const { data, error } = await client.rpc("take_request", { p_kind: "review", p_per_minute: 1, p_per_day: 1 });
      expect(error?.code).toBe("22023");
      expect(data).toBeNull();
    }
    expect(await reviewCounts(review.id)).toEqual(before);
    expect(await reviewCounts(other.id)).toEqual([]);
    // Positive case: the same call counts a kind of its own.
    expect((await other.client.rpc("take_request", { p_kind: "search", p_per_minute: 9999999, p_per_day: 9999999 })).error).toBeNull();
  });
});

describe("the one-time sign-in", () => {
  it("signs in to the marked account through a recovery link, sends no email, and counts as a code sent", async () => {
    await minutePassed(review.id);
    const before = await codeRows(review.id);
    const reviewer = await reviewSession(review.email);
    const { data } = await reviewer.auth.getUser();
    expect(data.user?.id).toBe(review.id);
    const session = (await reviewer.auth.getSession()).data.session!;
    const claims = claimsOf(session.access_token);
    expectShortToken(session.access_token);
    expect(claims.sub).toBe(review.id);
    expect(claims.aal).toBe("aal1");
    // How the sign-in service records a recovery link's sign-in (plan risk 1).
    // Only the delete page reads the method, and the review account can't delete itself.
    expect((claims.amr as { method: string }[]).map((entry) => entry.method)).toEqual(["otp"]);
    // The sign-in service's own record of a code: one row, as for an emailed code.
    expect(await codeRows(review.id)).toBe(before + 1);
    // The link is used up.
    const [user] = await sql`select coalesce(recovery_token, '') as token from auth.users where id = ${review.id}`;
    expect(user.token).toBe("");
    expect(await mailAfter(review.email, 1500)).toEqual([]);
  });

  it("can be used once", async () => {
    const link = await reviewSignIn(review.email, admin);
    if (!link.ok) throw new Error(link.outcome);
    expect((await visitor().auth.verifyOtp({ token_hash: link.tokenHash, type: "recovery" })).error).toBeNull();
    const again = await visitor().auth.verifyOtp({ token_hash: link.tokenHash, type: "recovery" });
    expect(again.error).not.toBeNull();
    expect(again.data.session).toBeNull();
  });

  // The module asks for a link only after review_sign_in answered ok for a
  // marked account; this is what the sign-in service would do for an address
  // with no account.
  it("never makes an account: the sign-in service answers 404 for an address with none", async () => {
    const nobody = address("nobody");
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email: nobody });
    expect(error?.status).toBe(404);
    expect(data.user).toBeNull();
    expect(Number((await sql`select count(*)::int as n from auth.users where lower(email) = ${nobody}`)[0].n)).toBe(0);
  });

  it("works within a minute of Send code, and the emailed code then no longer does", async () => {
    await minutePassed(review.id);
    const sent = await visitor().auth.signInWithOtp({ email: review.email, options: { shouldCreateUser: false } });
    expect(sent.error).toBeNull();
    const mail = await waitForMail(review.email);
    expect(mail).toHaveLength(1);
    const emailed = codeIn(mail[0]);

    // The reviewer types the review code a few seconds later.
    const reviewer = await reviewSession(review.email);
    expect((await reviewer.auth.getUser()).data.user?.id).toBe(review.id);

    // The review sign-in's link took the place of the emailed code.
    const late = await visitor().auth.verifyOtp({ email: review.email, token: emailed, type: "email" });
    expect(late.error).not.toBeNull();
    expect(late.data.session).toBeNull();
  });

  it("works again right after another review sign-in: the minute between codes doesn't apply to it", async () => {
    await reviewSession(review.email);
    // Send code within the minute is turned away, as for any account (the page shows the code step anyway).
    const sent = await visitor().auth.signInWithOtp({ email: review.email, options: { shouldCreateUser: false } });
    expect(sent.error?.code).toBe("over_email_send_rate_limit");
    await reviewSession(review.email);
  });

  it("leaves the review account's emailed codes working as for anyone", async () => {
    await minutePassed(review.id);
    const seen = (await mailAfter(review.email, 0)).map(codeIn);
    expect((await visitor().auth.signInWithOtp({ email: review.email, options: { shouldCreateUser: false } })).error).toBeNull();
    const fresh = (await waitForMail(review.email, seen.length + 1)).map(codeIn).filter((code) => !seen.includes(code));
    expect(fresh).toHaveLength(1);
    const { data, error } = await visitor().auth.verifyOtp({ email: review.email, token: fresh[0], type: "email" });
    expect(error).toBeNull();
    expect(data.user?.id).toBe(review.id);
  });

  it("opens nothing for an account that isn't marked, even with the review code's address", async () => {
    await unmark();
    try {
      expect(await reviewSignIn(review.email, admin)).toEqual({ ok: false, outcome: "not_review" });
    } finally {
      await markReviewAgain();
    }
    expect(await reviewSignIn(otherEmail, admin)).toEqual({ ok: false, outcome: "not_review" });
  });
});

describe("the review account, isolated like any account", () => {
  let reviewer: SupabaseClient;

  beforeAll(async () => {
    reviewer = await reviewSession(review.email);
  });

  it("reads its own sample items, and nothing of the other account's", async () => {
    // Positive case: its own item is there.
    expect(((await reviewer.from("items").select("id")).data ?? []).map((row) => row.id)).toEqual([sampleId]);
    expect((await reviewer.from("items").select("id").eq("id", other.itemId)).data).toEqual([]);
    expect((await reviewer.from("item_content").select("item_id").eq("item_id", other.itemId)).data).toEqual([]);
    expect((await reviewer.from("capture_tokens").select("id")).data).toEqual([]);
    expect((await reviewer.storage.from("items").download(other.filePath)).error).not.toBeNull();
  });

  it("changes and deletes nothing of the other account's", async () => {
    const updated = await reviewer.from("items").update({ kind: "link" }).eq("id", other.itemId).select("id");
    expect(updated.data ?? []).toEqual([]);
    const deleted = await reviewer.rpc("delete_item", { p_item_id: other.itemId });
    expect(deleted.data === true).toBe(false);
    expect((await admin.from("items").select("id").eq("id", other.itemId)).data).toHaveLength(1);
  });

  it("is out of the other account's reach the other way round", async () => {
    // Positive case: the other account reads its own items.
    expect(((await other.client.from("items").select("id")).data ?? []).length).toBeGreaterThan(0);
    expect((await other.client.from("items").select("id").eq("id", sampleId)).data).toEqual([]);
    const updated = await other.client.from("items").update({ kind: "link" }).eq("id", sampleId).select("id");
    expect(updated.data ?? []).toEqual([]);
    expect((await admin.from("items").select("id").eq("id", sampleId)).data).toHaveLength(1);
  });

  it("is told it is the review account, and nobody else is", async () => {
    expect(await reviewer.rpc("my_review_account")).toMatchObject({ data: true, error: null });
    expect(await other.client.rpc("my_review_account")).toMatchObject({ data: false, error: null });
    expect((await anon.rpc("my_review_account")).error).not.toBeNull();
    // The service key has no account, so it is told nothing.
    expect((await admin.rpc("my_review_account")).error).not.toBeNull();
    await unmark();
    try {
      expect(await reviewer.rpc("my_review_account")).toMatchObject({ data: false, error: null });
    } finally {
      await markReviewAgain();
    }
  });
});

describe("what the review account can't do", () => {
  let reviewer: SupabaseClient;

  beforeAll(async () => {
    reviewer = await reviewSession(review.email);
  });

  it("can't add an authenticator app: the sign-in service refuses, and stores nothing", async () => {
    const enrolled = await reviewer.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    expect(enrolled.error?.status).toBe(500);
    expect(Number((await sql`select count(*)::int as n from auth.mfa_factors where user_id = ${review.id}`)[0].n)).toBe(0);
    // Positive case: another account can.
    const otherEnrolled = await other.client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    expect(otherEnrolled.error).toBeNull();
    await sql`delete from auth.mfa_factors where user_id = ${other.id}`;
  });

  // An unfinished setup made at the moment the account was marked.
  it("can't finish one begun before the mark", async () => {
    await unmark();
    const client = await signInWithCode(review.email);
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (enrolled.error) throw enrolled.error;
    // Marked past mark_review_account's own check, as a race would leave it.
    await sql`insert into private.review_account (user_id) values (${review.id})`;
    try {
      const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
      expect(verified.error?.status).toBe(500);
      const [factor] = await sql`select status::text as status from auth.mfa_factors where user_id = ${review.id}`;
      expect(factor.status).toBe("unverified");
    } finally {
      await sql`delete from auth.mfa_factors where user_id = ${review.id}`;
    }
    expect(await marked()).toEqual([review.id]);
  });

  it("can't have a capture token, however one is added", async () => {
    // The app answers this code with review_account (src/lib/tokens/manage.ts), so it is pinned.
    const created = await admin.rpc("create_capture_token", { p_user_id: review.id, p_token_hash: hash(), p_label: "phone" });
    expect(created.error?.code).toBe("TA002");
    const inserted = await admin.from("capture_tokens").insert({ user_id: review.id, token_hash: hash(), label: "phone" });
    expect(inserted.error?.code).toBe("TA002");
    await expect(sql`insert into public.capture_tokens (user_id, token_hash, label) values (${review.id}, ${hash()}, 'phone')`).rejects.toMatchObject({ code: "TA002" });
    expect(Number((await sql`select count(*)::int as n from public.capture_tokens where user_id = ${review.id}`)[0].n)).toBe(0);
    // Positive case: another account gets one the same way.
    const theirs = await admin.rpc("create_capture_token", { p_user_id: other.id, p_token_hash: hash(), p_label: "tablet" });
    expect(theirs.error).toBeNull();
    expect(typeof theirs.data).toBe("string");
  });

  it("can't delete itself, with a session under a minute old or an older one, and keeps everything", async () => {
    const fresh = await reviewSession(review.email);
    expect(await fresh.rpc("delete_own_account")).toMatchObject({ data: "review_account", error: null });
    // The same session, made older than the deletion's minute.
    await older(fresh);
    expect(await fresh.rpc("delete_own_account")).toMatchObject({ data: "review_account", error: null });
    expect(Number((await sql`select count(*)::int as n from auth.users where id = ${review.id}`)[0].n)).toBe(1);
    expect((await admin.from("items").select("id").eq("id", sampleId)).data).toHaveLength(1);
    expect(await marked()).toEqual([review.id]);
    // Positive case: made older the same way, another account's session is too old to delete with.
    const someone = await account("older");
    const theirs = await signInWithCode(someone.email);
    await older(theirs);
    expect(await theirs.rpc("delete_own_account")).toMatchObject({ data: "too_old", error: null });
  });

  it("has its sessions ended by the owner in one step, and no one else's", async () => {
    const second = await reviewSession(review.email);
    expect(await sessionsOf(review.id)).toBeGreaterThanOrEqual(2);
    const othersBefore = await sessionsOf(other.id);
    expect(othersBefore).toBeGreaterThan(0);

    const [{ ended }] = await sql`select private.end_review_sessions() as ended`;
    expect(ended).toBeGreaterThanOrEqual(2);
    expect(await sessionsOf(review.id)).toBe(0);
    expect(await sessionsOf(other.id)).toBe(othersBefore);
    expect((await second.auth.refreshSession()).error).not.toBeNull();

    await unmark();
    try {
      await expect(sql`select private.end_review_sessions()`).rejects.toMatchObject({ code: "P0002" });
    } finally {
      await markReviewAgain();
    }
  });

  // Last: the change of address emails both addresses.
  it("can't change its address or set a password, as for any account", async () => {
    const fresh = await reviewSession(review.email);
    const thief = address("thief");
    await fresh.auth.updateUser({ email: thief });
    const [stored] = await sql`select email, coalesce(encrypted_password, '') as password from auth.users where id = ${review.id}`;
    expect(stored.email).toBe(review.email);
    expect(Number((await sql`select count(*)::int as n from auth.users where lower(email) = ${thief}`)[0].n)).toBe(0);

    const refused = await fresh.auth.updateUser({ password: randomUUID() });
    expect(refused.error).not.toBeNull();
    const [after] = await sql`select coalesce(encrypted_password, '') as password from auth.users where id = ${review.id}`;
    expect(after.password).toBe("");
  });
});

// Kept apart so the accounts above are made once.
describe("deleting an account", () => {
  it("leaves the mark alone for any account but the marked one", async () => {
    const passerby = await createUserWithData("review-passerby");
    await deleteUser(passerby);
    expect(await marked()).toEqual([review.id]);
  });

  // review_sign_in takes the account's count, then the mark's row; a
  // deletion takes the counts first and the mark's row with the account.
  it("of the marked account, with two review sign-ins at the same moment, 10 times: always deleted, and never a deadlock", async () => {
    const seen = new Set<string>();
    try {
      for (let round = 0; round < 10; round += 1) {
        const marking = await account("review-race");
        await unmark();
        expect(await mark(marking.email)).toBe(marking.id);
        const signIn = () =>
          admin.rpc("review_sign_in", { p_email: marking.email }).then(({ data, error }) => (error ? `error:${error.code}` : (Array.isArray(data) ? data[0] : data).outcome));
        const [deleted, ...answers] = await Promise.all([
          sql.begin(async (tx) => {
            await tx`set local lock_timeout = '20s'`;
            return (await tx`select private.delete_account_now(${marking.id}::uuid) as answer`)[0].answer as string;
          }),
          signIn(),
          signIn(),
        ]);
        expect(deleted).toBe("deleted");
        for (const answer of answers) seen.add(answer);
        expect(await marked()).toEqual([]);
      }
    } finally {
      await markReviewAgain();
    }
    // A sign-in that came after the deletion finds no mark, or fails its count's foreign key; none deadlocks.
    expect([...seen].filter((answer) => !/^(ok|not_review|error:23503)$/.test(answer))).toEqual([]);
  }, 60_000);
});

// USE-228 (threat 262, decision 204): a confirmation of an app code takes the
// account's auth.users row at its challenge, without waiting, and
// mark_review_account takes it `for update` before it looks for a factor.
// So a factor and a mark made at the same moment never both stand: whichever
// comes second is refused. Held by QA's method (USE-168 comment acd3afcb), H
// on `holder` and T, the sign-in service's statements as postgres, on
// `writer`; the pool's `sql` asks pg_blocking_pids.
describe("a mark and an authenticator app at the same moment (USE-228)", () => {
  const holder = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  const writer = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
  const HAS_APP = "That account has an authenticator app. The review account can't have one: remove it first.";

  afterAll(async () => {
    await Promise.all([holder.end(), writer.end()]);
  });

  type Step = (tx: postgres.TransactionSql) => Promise<string>;
  type App = { factorId: string; key: string; challengeId: string };

  /** A call's answer, or its error's code and message: the mark's refusals are known by their words. */
  const answerOf = (run: Promise<string>) => run.catch((error: { code?: string; message?: string }) => `error:${error.code ?? "unknown"}:${error.message ?? ""}`);

  /** The answer, or "no answer in N s": a call that answers in time never waited for a lock timeout (20 s), so any time below that can't pass wrongly. */
  const within = (ms: number, answer: Promise<string>) =>
    Promise.race([answer, new Promise<string>((resolve) => setTimeout(() => resolve(`no answer in ${ms / 1000} s`), ms))]);

  /** `first` in a transaction on `conn`, kept open; `finish` runs `second` and commits. Resolves once `first` has run, with the transaction's process id. */
  async function held(conn: postgres.Sql, first: Step, second: Step) {
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    let ready!: (pid: number) => void;
    const opened = new Promise<number>((resolve) => (ready = resolve));
    const done = answerOf(
      conn.begin(async (tx) => {
        await tx`set local lock_timeout = '20s'`;
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        await first(tx);
        ready(pid as number);
        await gate;
        return second(tx);
      }),
    );
    const pid = await Promise.race([opened, done]);
    if (typeof pid === "string") throw new Error(`the held call ended before it was held: ${pid}`);
    return { pid, finish: () => (go(), done) };
  }

  /** `run` in a transaction of its own on `conn`. Resolves with its process id just before `run` is sent; `answer` is its answer. */
  async function started(conn: postgres.Sql, run: Step) {
    let ready!: (pid: number) => void;
    const opened = new Promise<number>((resolve) => (ready = resolve));
    const answer = answerOf(
      conn.begin(async (tx) => {
        await tx`set local lock_timeout = '20s'`;
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        ready(pid as number);
        return run(tx);
      }),
    );
    const pid = await Promise.race([opened, answer]);
    if (typeof pid === "string") throw new Error(`the call ended before it was sent: ${pid}`);
    return { pid, answer };
  }

  const markIn = (email: string): Step => async (tx) => (await tx`select private.mark_review_account(${email}) as id`)[0].id as string;
  const factorsOf = async (id: string) => (await sql`select status::text as status from auth.mfa_factors where user_id = ${id}`).map((row) => row.status as string);

  /** A new app enrolled and challenged through the real sign-in service. */
  async function enrolled(client: SupabaseClient): Promise<App> {
    const app = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
    if (app.error) throw new Error(`enroll: ${app.error.code}`);
    const challenged = await client.auth.mfa.challenge({ factorId: app.data.id });
    if (challenged.error) throw new Error(`challenge: ${challenged.error.code}`);
    return { factorId: app.data.id, key: app.data.totp.secret, challengeId: challenged.data.id };
  }

  /** What the sign-in service answered a code's confirmation: "verified", or its error's status and code. */
  const verified = (client: SupabaseClient, app: App) =>
    client.auth.mfa.verify({ factorId: app.factorId, challengeId: app.challengeId, code: totp(app.key) }).then(
      ({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "verified"),
      (error: Error) => `threw:${error.name}`,
    );

  it("M1. a factor added through the real service while a mark is open waits for the mark, then is refused: the account has no factor, and it is marked", async () => {
    const a = await account("review-m1");
    const client = await signInWithCode(a.email);
    await unmark();
    try {
      const h = await held(holder, markIn(a.email), async () => "committed");
      try {
        const enrolling = client.auth.mfa
          .enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" })
          .then(({ error }) => (error ? `error:${error.status ?? "none"}:${error.code ?? "none"}` : "enrolled"));
        // review_account_no_factor's key share on the row the mark holds `for update`.
        await waiterOf(sql, h.pid, enrolling);
        expect(await h.finish()).toBe("committed");
        expect(await enrolling).toMatch(/^error:500:/);
      } finally {
        await h.finish();
      }
      expect(await factorsOf(a.id)).toEqual([]);
      expect(await marked()).toEqual([a.id]);
    } finally {
      await markReviewAgain();
    }
  }, 60_000);

  it("M2. a mark while a factor is being added (T): the mark waits for the factor, then is refused in its own words", async () => {
    const a = await account("review-m2");
    await unmark();
    try {
      // The service's insert (models/factor.go), with review_account_no_factor's key share on auth.users.
      const t = await held(
        writer,
        async (tx) =>
          (await tx`insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
                    values (${randomUUID()}, ${a.id}, 'Authenticator app', 'totp', 'unverified', now(), now(), 'made-up') returning 'added' as answer`)[0].answer as string,
        async () => "committed",
      );
      try {
        const marking = await started(holder, markIn(a.email));
        await blockedBy(sql, marking.pid, t.pid, marking.answer, { what: "the mark" });
        expect(await t.finish()).toBe("committed");
        expect(await marking.answer).toBe(`error:P0001:${HAS_APP}`);
      } finally {
        await t.finish();
      }
      expect(await factorsOf(a.id)).toEqual(["unverified"]);
      expect(await marked()).toEqual([]);
    } finally {
      await markReviewAgain();
    }
  }, 60_000);

  it("M3. a mark while a factor is being confirmed (T, its challenge and its factor): the mark waits for the confirmation, then is refused in its own words, and the factor is confirmed", async () => {
    const a = await account("review-m3");
    const app = await enrolled(await signInWithCode(a.email));
    await unmark();
    try {
      const t = await held(
        writer,
        async (tx) => {
          await tx`update auth.mfa_challenges set verified_at = now() where id = ${app.challengeId}`;
          await tx`update auth.mfa_factors set status = 'verified', updated_at = now() where id = ${app.factorId}`;
          return "confirming";
        },
        async () => "committed",
      );
      try {
        const marking = await started(holder, markIn(a.email));
        await blockedBy(sql, marking.pid, t.pid, marking.answer, { what: "the mark" });
        expect(await t.finish()).toBe("committed");
        expect(await marking.answer).toBe(`error:P0001:${HAS_APP}`);
      } finally {
        await t.finish();
      }
      expect(await factorsOf(a.id)).toEqual(["verified"]);
      expect(await marked()).toEqual([]);
    } finally {
      await markReviewAgain();
    }
  }, 60_000);

  it("M4. a confirmation through the real service while a mark holds the account fails at once; the mark is refused, as the factor exists; once it lets go, a new confirmation succeeds and nothing is marked", async () => {
    const a = await account("review-m4");
    const client = await signInWithCode(a.email);
    const app = await enrolled(client);
    await unmark();
    try {
      // As mark_review_account starts: the account's row `for update`; then the mark itself.
      const h = await held(holder, async (tx) => (await tx`select 'held' as answer from auth.users where id = ${a.id} for update`)[0].answer as string, markIn(a.email));
      try {
        // Answered while H still holds the row, well inside the 20 s lock timeout: it never waited.
        expect(await within(10_000, verified(client, app))).toMatch(/^error:500:/);
        expect(await h.finish()).toBe(`error:P0001:${HAS_APP}`);
      } finally {
        await h.finish();
      }
      expect(await marked()).toEqual([]);
      expect(await factorsOf(a.id)).toEqual(["unverified"]);
      // Positive case: once H has rolled back, a new challenge's code is confirmed.
      const challenged = await client.auth.mfa.challenge({ factorId: app.factorId });
      if (challenged.error) throw new Error(`challenge: ${challenged.error.code}`);
      expect(await verified(client, { ...app, challengeId: challenged.data.id })).toBe("verified");
      expect(await factorsOf(a.id)).toEqual(["verified"]);
      expect(await marked()).toEqual([]);
    } finally {
      await markReviewAgain();
    }
  }, 60_000);
});
