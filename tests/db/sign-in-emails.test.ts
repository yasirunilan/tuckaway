import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { makeSignUpAccount } from "@/lib/auth/sign-up";
import type { SignUpSettings } from "@/lib/auth/sign-up-settings";
import { createQueue } from "@/lib/worker/queue";

import { NO_EMAIL_SHARE, readEmailShare, setEmailShare, type EmailShare } from "./email-share";
import { admin, anon, createAccount, deleteAccount } from "./helpers";
import { codeIn, mailAfter, waitForMail } from "./mail";

// New sign-ups can't use up the day's sign-in emails (USE-104, decision 138,
// threat 231). The count is kept by a trigger on the sign-in service's own
// writes, so these tests ask the real local sign-in service for codes and
// read them from the local mailbox, as a person would.
//
// This file counts every sign-in email on the stack, deletes them all
// between tests, changes the share and the cap on accounts, and breaks the
// count's table on purpose, so it runs alone (tests/db/stack-alone.json).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 3, onnotice: () => {} });

process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { askSignUpState, runSignUp } = await import("@/lib/auth/sign-up-flow");
const { checkBotToken } = await import("@/lib/auth/bot-check");
const { requestCode } = await import("@/lib/auth/request-code");

/**
 * The real security check, switched off as off-host (BOT_CHECK=off): it asks
 * nobody. The check itself is tested in src/lib/auth/bot-check.test.ts and
 * through the built app in tests/built/sign-up.test.ts.
 */
const offHostBotCheck = (token: string | undefined, hostname: string) =>
  checkBotToken(token, hostname, {
    env: { BOT_CHECK: "off" },
    fetcher: async () => {
      throw new Error("The bot check must not reach Cloudflare here.");
    },
    log: () => {},
  });

const VERSION = "2026-12-01";
const OPEN: SignUpSettings = { open: true, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: VERSION };
const SAME_ORIGIN = new Headers({ origin: "http://app.example.test", host: "app.example.test", "x-forwarded-proto": "http", "sec-fetch-site": "same-origin" });

const made: string[] = [];
let share: EmailShare;
let limits: { items_max: number; items_per_day: number; files_bytes_max: string; accounts_max: number };

const address = (name: string) => `${name}-${randomUUID()}@example.com`;

type Row = { kind: string; new_account: boolean };
const rowsOf = async (id: string): Promise<Row[]> =>
  (await sql`select kind, new_account from private.sign_in_emails where user_id = ${id} order by sent_at`).map((row) => ({ kind: row.kind, new_account: row.new_account }));
const allRows = async () => Number((await sql`select count(*)::int as n from private.sign_in_emails`)[0].n);
const state = async () => (await sql`select public.sign_up_state() as state`)[0].state as string;

/** An account made as `pnpm owner:create` makes one, never signed in. */
async function tester(name: string): Promise<{ email: string; id: string }> {
  const email = address(name);
  const id = await createAccount(email);
  made.push(id);
  return { email, id };
}

/**
 * An account that has signed in before. Set in the database, with every
 * trigger off for this one write, so no sign-in code is spent on it and the
 * minute between codes is not started.
 */
async function signedInBefore(name: string): Promise<{ email: string; id: string }> {
  const account = await tester(name);
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update auth.users set last_sign_in_at = now() - interval '1 day' where id = ${account.id}`;
  });
  return account;
}

/** Moves the account's last code two minutes back, with every trigger off, so the sign-in service sends it another now. */
async function minutePassed(id: string) {
  await sql.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = ${id}`;
  });
}

/** The code in the one email that has arrived for `email`. */
async function codeFromMail(email: string): Promise<string> {
  const mail = await waitForMail(email);
  expect(mail).toHaveLength(1);
  return codeIn(mail[0]);
}

/** Enters `code` for `email` from a fresh browser, as verifyCode does. */
async function enter(email: string, code: string): Promise<SupabaseClient> {
  const client = createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.verifyOtp({ email, token: code, type: "email" });
  expect(error).toBeNull();
  expect(data.session).not.toBeNull();
  return client;
}

/** `n` rows `at` (an SQL time expression), inserted directly. */
async function insertRows(n: number, at: string, newAccount = true) {
  if (n <= 0) return;
  await sql.unsafe(
    `insert into private.sign_in_emails (user_id, sent_at, kind, new_account)
     select gen_random_uuid(), ${at}, 'code', $1 from generate_series(1, $2)`,
    [newAccount, n],
  );
}

/**
 * Planner settings that leave Postgres one way to plan a removal of old rows
 * chosen by `ctid in (select ... limit n for update skip locked)`: a nested
 * loop that chooses the rows again for each row of the table, keeping
 * nothing between, and each time skips the rows already removed, so the
 * limit reaches further and every old row goes. Postgres chose that plan by
 * itself in full test runs, when the table was small and its last vacuum had
 * seen one row, and kept it for the session (USE-203). These make every
 * plan that keeps to the limit cost more, so the limits are tested under
 * the plan that broke them, every time.
 */
const NESTED_LOOP = {
  enable_hashjoin: "off",
  enable_mergejoin: "off",
  enable_material: "off",
  enable_tidscan: "off",
  enable_hashagg: "off",
  enable_sort: "off",
};

/** Runs `work` in a new session with NESTED_LOOP, so every plan it uses is made there. */
async function inNestedLoopSession(work: (db: postgres.Sql) => Promise<unknown>) {
  const db = postgres(local.dbUrl, { max: 1, onnotice: () => {}, connection: NESTED_LOOP });
  try {
    await work(db);
  } finally {
    await db.end();
  }
}

const MONTH_START = "date_trunc('month', now() at time zone 'utc') at time zone 'utc'";
const DAY_START = "date_trunc('day', now() at time zone 'utc') at time zone 'utc'";

async function setAccountsMax(max: number) {
  await sql.unsafe(`create or replace function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
    returns record language sql stable set search_path = '' as $$ select ${limits.items_max}, ${limits.items_per_day}, ${limits.files_bytes_max}::bigint, ${max} $$`);
}
const counted = async () => Number((await sql`select private.counted_accounts() as n`)[0].n);

/** "Send code" on the create-account step, as the app runs it. */
function sendCode(email: string) {
  const data = new FormData();
  data.set("email", email);
  data.set("agree", "yes");
  data.set("terms", VERSION);
  return runSignUp(data, {
    headers: async () => SAME_ORIGIN,
    settings: () => OPEN,
    botCheck: offHostBotCheck,
    signUpState: askSignUpState,
    makeAccount: (typed, version) => makeSignUpAccount(typed, version, admin),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: () => {},
  });
}

beforeAll(async () => {
  share = await readEmailShare(sql);
  expect(share).toEqual({ per_hour: 10, per_day: 50, month_stop: 2400 });
  const [row] = await sql`select items_max, items_per_day, files_bytes_max::text, accounts_max from private.account_limits()`;
  limits = row as typeof limits;
  await setAccountsMax((await counted()) + 100);
});

beforeEach(async () => {
  await sql`delete from private.sign_in_emails`;
  await setEmailShare(sql, share);
});

afterAll(async () => {
  try {
    await sql`alter table private.sign_in_emails drop constraint if exists sign_in_emails_refuse_all`;
    await setEmailShare(sql, share);
    if (limits) await setAccountsMax(limits.accounts_max);
    for (const id of made) await deleteAccount(id);
  } finally {
    await sql.end();
  }
});

describe("what is counted", () => {
  it("counts a code for an account that has never signed in as a new account's, once, and not the check of the code", async () => {
    const { email, id } = await tester("count-new");
    expect(await rowsOf(id)).toEqual([]);
    expect(await requestCode(email)).toMatchObject({ step: "code" });
    const code = await codeFromMail(email);
    expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);
    await enter(email, code);
    expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);

    // Signed in now, so its next code is an existing account's.
    await minutePassed(id);
    await requestCode(email);
    await waitForMail(email, 2);
    expect(await rowsOf(id)).toEqual([
      { kind: "code", new_account: true },
      { kind: "code", new_account: false },
    ]);
  });

  it("counts nothing for a request within the minute, which sends nothing", async () => {
    const { email, id } = await tester("count-minute");
    await requestCode(email);
    await waitForMail(email);
    await requestCode(email);
    expect(await mailAfter(email, 1000)).toHaveLength(1);
    expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);
  });

  it("counts nothing for an address with no account", async () => {
    const email = address("count-nobody");
    await requestCode(email);
    expect(await mailAfter(email, 1000)).toEqual([]);
    expect(await allRows()).toBe(0);
  });

  it("counts a reset request as a code", async () => {
    const { email, id } = await signedInBefore("count-reset");
    expect((await anon.auth.resetPasswordForEmail(email)).error).toBeNull();
    await waitForMail(email);
    expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: false }]);
  });
});

// Threat 37: "Send code" itself must move nothing, for any address.
describe("Send code and making an account add nothing", () => {
  beforeEach(async () => setEmailShare(sql, NO_EMAIL_SHARE));

  it("adds no row when the sign-up module makes an account for a new address", async () => {
    const email = address("send-new");
    expect(await sendCode(email)).toEqual({ step: "code", email });
    const [row] = await sql`select id, confirmation_sent_at is not null as stamped from auth.users where email = ${email}`;
    made.push(row.id);
    // The invitation that is never sent still stamps confirmation_sent_at, which is not counted.
    expect(row.stamped).toBe(true);
    expect(await allRows()).toBe(0);
  });

  it("adds no row for an address that has an account, or one invited and never confirmed", async () => {
    const existing = await signedInBefore("send-existing");
    const invitedEmail = address("send-invited");
    const invited = await admin.auth.admin.generateLink({ type: "invite", email: invitedEmail });
    made.push(invited.data.user!.id);
    expect(await allRows()).toBe(0);
    for (const email of [existing.email, invitedEmail]) expect(await sendCode(email)).toEqual({ step: "code", email });
    expect(await allRows()).toBe(0);
  });

  it("adds no row when an account is made as pnpm owner:create makes it", async () => {
    await tester("send-owner-create");
    expect(await allRows()).toBe(0);
  });
});

describe("a count that fails", () => {
  it("never stops the code: it is sent and signs in while the table refuses every row", async () => {
    const { email, id } = await tester("count-broken");
    await sql`alter table private.sign_in_emails add constraint sign_in_emails_refuse_all check (false) not valid`;
    try {
      await requestCode(email);
      const code = await codeFromMail(email);
      await enter(email, code);
      expect(await rowsOf(id)).toEqual([]);
    } finally {
      await sql`alter table private.sign_in_emails drop constraint if exists sign_in_emails_refuse_all`;
    }
  });
});

describe("sign_up_state, from the rows", () => {
  it.each([
    [9, "open"],
    [10, "full_hour"],
    [11, "full_hour"],
  ])("answers %i new-account emails in the last hour with %s", async (n, expected) => {
    await insertRows(n, "now() - interval '1 minute'");
    expect(await state()).toBe(expected);
  });

  it("does not count a row 61 minutes old against the hour, nor an existing account's", async () => {
    await setEmailShare(sql, { ...share, per_day: 1_000 });
    await insertRows(9, "now() - interval '1 minute'");
    await insertRows(5, "now() - interval '61 minutes'");
    await insertRows(5, "now() - interval '1 minute'", false);
    expect(await state()).toBe("open");
    await insertRows(1, "now() - interval '59 minutes'");
    expect(await state()).toBe("full_hour");
  });

  it("counts the day's new-account emails from 00:00 UTC, and not yesterday's", async () => {
    await setEmailShare(sql, { ...share, per_hour: 1_000 });
    await insertRows(49, DAY_START);
    await insertRows(10, `${DAY_START} - interval '1 second'`);
    expect(await state()).toBe("open");
    await insertRows(1, DAY_START);
    expect(await state()).toBe("full_day");
  });

  it("counts every email this UTC month towards the month's stop, existing accounts' too, and not last month's", async () => {
    await setEmailShare(sql, { per_hour: 1_000, per_day: 1_000, month_stop: 5 });
    await insertRows(4, MONTH_START, false);
    await insertRows(10, `${MONTH_START} - interval '1 second'`, false);
    expect(await state()).toBe("open");
    await insertRows(1, MONTH_START, false);
    expect(await state()).toBe("full_month");
  });

  it("answers the limit that lasts longest: the month over the day and the hour, the day over the hour", async () => {
    await setEmailShare(sql, { per_hour: 2, per_day: 3, month_stop: 4 });
    await insertRows(3, "now()");
    expect(await state()).toBe("full_day");
    await insertRows(1, "now()");
    expect(await state()).toBe("full_month");
  });

  // closed and full come first, so the code step's no-room check stays right (no-room.ts).
  it("answers full when the cap is reached too, and closed at 0, whatever the emails", async () => {
    await setEmailShare(sql, { per_hour: 1, per_day: 1, month_stop: 1 });
    await insertRows(1, "now()");
    expect(await state()).toBe("full_month");
    try {
      await setAccountsMax(await counted());
      expect(await state()).toBe("full");
      await setAccountsMax(0);
      expect(await state()).toBe("closed");
    } finally {
      await setAccountsMax((await counted()) + 100);
    }
  });

  // USE-108's capacity latch comes before every email answer: 20261216180000
  // replaces 20261216170000's body, and a body without the latch's branch
  // would reopen sign-ups while it is set.
  it("answers closed while USE-108's capacity latch is set, whatever the emails and the cap, and the email answer once it is cleared", async () => {
    await setEmailShare(sql, { per_hour: 1, per_day: 1, month_stop: 1 });
    await insertRows(1, "now()");
    expect(await state()).toBe("full_month");
    try {
      await sql`update private.capacity set closed_at = now(), closed_for = 'egress'`;
      expect(await state()).toBe("closed");
      expect(await askSignUpState()).toBe("closed");
      await setAccountsMax(await counted());
      expect(await state()).toBe("closed");
      await setAccountsMax((await counted()) + 100);
      await sql`delete from private.sign_in_emails`;
      await setEmailShare(sql, NO_EMAIL_SHARE);
      expect(await state()).toBe("closed");
    } finally {
      await sql`select private.reopen_signups()`;
      await setAccountsMax((await counted()) + 100);
    }
    expect(await state()).toBe("open");
  });

  it.each([
    ["per_hour", "full_hour"],
    ["per_day", "full_day"],
    ["month_stop", "full_month"],
  ] as const)("treats a %s of 0 or null as reached, with no rows at all", async (name, expected) => {
    expect(await state()).toBe("open");
    for (const bad of [0, -1, null]) {
      await setEmailShare(sql, { ...share, [name]: bad });
      expect(await state()).toBe(expected);
    }
  });

  it("is a word, asked as a visitor, and the same object for every address at the step", async () => {
    await setEmailShare(sql, { ...share, per_day: 1 });
    await insertRows(1, "now()");
    expect(await askSignUpState()).toBe("full_day");

    const existing = await signedInBefore("step-existing");
    const invitedEmail = address("step-invited");
    const invited = await admin.auth.admin.generateLink({ type: "invite", email: invitedEmail });
    made.push(invited.data.user!.id);
    const newEmail = address("step-new");
    const replies = [];
    for (const email of [newEmail, existing.email, invitedEmail]) replies.push(await sendCode(email));
    expect(replies[0]).toMatchObject({ step: "refused", reason: "full_day" });
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[2]).toEqual(replies[0]);
    expect((await sql`select count(*)::int as n from auth.users where email = ${newEmail}`)[0].n).toBe(0);
  });
});

// The Done-when: existing users keep getting their code with every new-account limit reached.
describe("existing users, with every limit reached", () => {
  beforeEach(async () => {
    await setEmailShare(sql, { per_hour: 1, per_day: 1, month_stop: 1 });
    await insertRows(1, "now()");
    expect(await state()).toBe("full_month");
  });

  it("an account that has signed in before gets its code, and it signs in", async () => {
    const { email } = await signedInBefore("existing-signed-in");
    await requestCode(email);
    await enter(email, await codeFromMail(email));
  });

  it("a tester made by pnpm owner:create that has never signed in gets its code, and it signs in", async () => {
    const { email } = await tester("existing-tester");
    await requestCode(email);
    await enter(email, await codeFromMail(email));
  });
});

// USE-103, "Done when" 3 and threats 229 and 230 (folded in from its own
// file once USE-104 landed): a flood of direct code requests for new
// addresses, as a script holding the public key would send them, makes no
// account, sends no email and counts nothing, and the owner can still sign in
// with a code straight after. The sign-in service's own sign-ups stay off for
// good (decision 135), so no direct request can make an account, whatever it
// asks; the app's create-account step is the one way in, behind its own
// security check (src/lib/auth/bot-check.ts, tests/built/sign-up.test.ts).
//
// The local stack's CAPTCHA is off, so this is the floor that holds before
// the owner turns it on, and after. Its limit on code requests per network
// address is the service's 30 in 5 minutes (supabase/config.toml), and the
// suite sends its requests from one address, so this sends 11 in all.
describe("a flood of direct code requests for new addresses", () => {
  const FLOOD = 10;

  /** A direct POST to the service's code call, as a script would send it: the public key, no page, `create_user` asked for. */
  const direct = (email: string, createUser: boolean) =>
    fetch(`${local.url}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: local.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email, create_user: createUser }),
    });

  it("makes no account, sends no email and counts nothing, and the owner's code arrives and signs in straight after", async () => {
    const owner = await tester("flood-owner");
    const strangers = Array.from({ length: FLOOD }, () => address("flood-new"));

    const replies = await Promise.all(strangers.map((email) => direct(email, true)));
    for (const reply of replies) {
      expect(reply.ok).toBe(false);
      await reply.body?.cancel();
    }
    expect(await sql`select id from auth.users where email in ${sql(strangers)}`).toEqual([]);
    for (const email of strangers.slice(0, 3)) expect(await mailAfter(email, email === strangers[0] ? 1_000 : 0)).toEqual([]);
    expect(await allRows()).toBe(0);

    // The owner, from the same network address, straight after.
    const asked = await direct(owner.email, false);
    expect(asked.status).toBe(200);
    await asked.body?.cancel();
    const client = await enter(owner.email, await codeFromMail(owner.email));
    expect((await client.auth.getUser()).data.user?.email).toBe(owner.email);
    expect(await rowsOf(owner.id)).toEqual([{ kind: "code", new_account: true }]);
  });
});

describe("keeping 40 days", () => {
  it("removes rows older than 40 days with the next email, and keeps the rest", async () => {
    await insertRows(3, "now() - interval '41 days'");
    await insertRows(2, "now() - interval '39 days'");
    const { email } = await tester("prune");
    await requestCode(email);
    await waitForMail(email);
    const [row] = await sql`select count(*) filter (where sent_at < now() - interval '40 days')::int as old,
                                   count(*) filter (where sent_at >= now() - interval '40 days')::int as kept
                              from private.sign_in_emails`;
    expect({ ...row }).toEqual({ old: 0, kept: 3 });
  });

  it("skips an old row another transaction holds, and never waits for it", async () => {
    await insertRows(2, "now() - interval '41 days'");
    const [held] = await sql`select ctid::text as ctid from private.sign_in_emails limit 1`;
    const { email, id } = await tester("prune-locked");
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = sql.begin(async (tx) => {
      await tx.unsafe(`select 1 from private.sign_in_emails where ctid = '${held.ctid}'::tid for update`);
      locked();
      await released;
    });
    try {
      await isLocked;
      const started = Date.now();
      await requestCode(email);
      await waitForMail(email);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);
      const [row] = await sql`select count(*)::int as n from private.sign_in_emails where sent_at < now() - interval '40 days'`;
      expect(row.n).toBe(1);
    } finally {
      release();
      await holder;
    }
  });

  it("removes at most 100 with each email, also when the plan chooses its rows again for each row", async () => {
    await insertRows(101, "now() - interval '41 days'");
    const { id } = await tester("prune-nested-loop");
    // The sign-in service's own write when it sends a code, which fires the count.
    await inNestedLoopSession((db) => db`update auth.users set recovery_sent_at = now() where id = ${id}`);
    expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);
    const [row] = await sql`select count(*)::int as n from private.sign_in_emails where sent_at < now() - interval '40 days'`;
    expect(row.n).toBe(1);
  });
});

// USE-99: the policy says a record goes 40 days after its email, so every
// scheduled run removes the older ones too, in its capacity check, even when
// no email is sent. The check is called here as the run calls it, through the
// worker's own queue with the service key, with limits nothing on a local
// stack reaches, so the latch is never set.
describe("keeping 40 days, on every scheduled run", () => {
  const queue = createQueue(admin);
  const HUGE = 9_000_000_000_000_000;
  const scheduledRun = () => queue.checkCapacity({ share: 80, dbLimit: HUGE, storageLimit: HUGE, egressLimit: HUGE, otherPercent: 25 });
  const ages = async () => {
    const [row] = await sql`select count(*) filter (where sent_at < now() - interval '40 days')::int as old,
                                   count(*) filter (where sent_at >= now() - interval '40 days')::int as kept
                              from private.sign_in_emails`;
    return { ...row };
  };

  it("removes a 41-day-old row on a run with no email sent, and keeps a 39-day-old one", async () => {
    await insertRows(1, "now() - interval '41 days'");
    await insertRows(1, "now() - interval '39 days'");
    expect(await ages()).toEqual({ old: 1, kept: 1 });
    const answer = await scheduledRun();
    expect(answer.closed).toBe(false);
    expect(await ages()).toEqual({ old: 0, kept: 1 });
  });

  it("removes at most 1,000 a run, so a backlog goes over the next runs", async () => {
    await insertRows(1_001, "now() - interval '41 days'");
    await insertRows(1, "now() - interval '39 days'");
    await scheduledRun();
    expect(await ages()).toEqual({ old: 1, kept: 1 });
    await scheduledRun();
    expect(await ages()).toEqual({ old: 0, kept: 1 });
  });

  it("removes at most 1,000 a run, also when the plan chooses its rows again for each row", async () => {
    await insertRows(1_001, "now() - interval '41 days'");
    await insertRows(1, "now() - interval '39 days'");
    // Called directly, not through the queue: only a session of its own can be given NESTED_LOOP.
    await inNestedLoopSession((db) => db`select * from public.check_capacity(80, ${HUGE}::bigint, ${HUGE}::bigint, ${HUGE}::bigint, 25)`);
    expect(await ages()).toEqual({ old: 1, kept: 1 });
  });

  it("skips an old row another transaction holds, and never waits for it", async () => {
    await insertRows(2, "now() - interval '41 days'");
    const [held] = await sql`select ctid::text as ctid from private.sign_in_emails limit 1`;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = sql.begin(async (tx) => {
      await tx.unsafe(`select 1 from private.sign_in_emails where ctid = '${held.ctid}'::tid for update`);
      locked();
      await released;
    });
    try {
      await isLocked;
      const started = Date.now();
      await scheduledRun();
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await ages()).toEqual({ old: 1, kept: 0 });
    } finally {
      release();
      await holder;
    }
  });

  it("never holds up a sign-in code while a run's removal is still open", async () => {
    await insertRows(2, "now() - interval '41 days'");
    const { email, id } = await tester("sweep-open");
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let swept!: () => void;
    const isSwept = new Promise<void>((resolve) => (swept = resolve));
    // The run's call, left uncommitted: its removed rows stay locked.
    const run = sql.begin(async (tx) => {
      await tx`select * from public.check_capacity(80, ${HUGE}::bigint, ${HUGE}::bigint, ${HUGE}::bigint, 25)`;
      swept();
      await released;
    });
    try {
      await isSwept;
      const started = Date.now();
      await requestCode(email);
      await waitForMail(email);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await rowsOf(id)).toEqual([{ kind: "code", new_account: true }]);
    } finally {
      release();
      await run;
    }
    expect(await ages()).toEqual({ old: 0, kept: 1 });
  });

  it("still answers the capacity check when the removal fails, and removes nothing", async () => {
    await insertRows(1, "now() - interval '41 days'");
    await sql.unsafe(`create function private.sign_in_emails_refuse_delete() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`);
    await sql.unsafe(`create trigger sign_in_emails_refuse_delete before delete on private.sign_in_emails for each row execute function private.sign_in_emails_refuse_delete()`);
    try {
      const answer = await scheduledRun();
      expect(answer.closed).toBe(false);
      expect(await ages()).toEqual({ old: 1, kept: 0 });
    } finally {
      await sql.unsafe(`drop trigger sign_in_emails_refuse_delete on private.sign_in_emails`);
      await sql.unsafe(`drop function private.sign_in_emails_refuse_delete()`);
    }
  });
});

// Rule 1: nothing outside the database reads or writes the table, nor runs its functions.
describe("who can reach the count", () => {
  let one: SupabaseClient;
  let two: SupabaseClient;
  let oneId: string;
  let twoId: string;

  beforeAll(async () => {
    const first = await tester("reach-one");
    const second = await tester("reach-two");
    [oneId, twoId] = [first.id, second.id];
    for (const account of [first, second]) await requestCode(account.email);
    one = await enter(first.email, await codeFromMail(first.email));
    two = await enter(second.email, await codeFromMail(second.email));
  });

  // After the file's own beforeEach, which empties the table.
  beforeEach(async () => {
    await sql`insert into private.sign_in_emails (user_id, kind, new_account) values (${oneId}, 'code', false), (${twoId}, 'code', false)`;
  });

  it("holds both accounts' rows, so the refusals below are not of an empty table", async () => {
    expect(await rowsOf(oneId)).toHaveLength(1);
    expect(await rowsOf(twoId)).toHaveLength(1);
  });

  it("grants no privilege on it to any API role or the service role, and keeps row-level security on", async () => {
    const [table] = await sql`select relrowsecurity as rls, (select count(*)::int from pg_policy where polrelid = c.oid) as policies
                                from pg_class c where c.oid = 'private.sign_in_emails'::regclass`;
    expect({ ...table }).toEqual({ rls: true, policies: 0 });
    const [nullable] = await sql`select is_nullable from information_schema.columns where table_schema = 'private' and table_name = 'sign_in_emails' and column_name = 'user_id'`;
    expect(nullable.is_nullable).toBe("NO");
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [row] = await sql`select has_table_privilege(${role}, 'private.sign_in_emails', 'select, insert, update, delete, truncate, references, trigger') as can`;
      expect(row.can, role).toBe(false);
    }
    const grants = await sql`select grantee from information_schema.role_table_grants where table_schema = 'private' and table_name = 'sign_in_emails' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')`;
    expect(grants).toEqual([]);
  });

  it("is out of reach of a visitor, each signed-in account and the service key, through the Data API", async () => {
    for (const [name, client] of [["anon", anon], ["one", one], ["two", two], ["service", admin]] as const) {
      const table = client.schema("private").from("sign_in_emails");
      expect((await table.select("user_id")).data ?? [], name).toEqual([]);
      expect((await table.insert({ user_id: oneId, kind: "code", new_account: true })).error, name).not.toBeNull();
      expect((await table.update({ new_account: false }).eq("user_id", twoId)).error, name).not.toBeNull();
      expect((await table.delete().eq("user_id", twoId)).error, name).not.toBeNull();
      for (const fn of ["sign_up_email_limits", "count_sign_in_email"]) {
        expect((await client.schema("private").rpc(fn)).error, `${name} ${fn}`).not.toBeNull();
        expect((await client.rpc(fn)).error, `${name} ${fn}`).not.toBeNull();
      }
    }
    expect(await rowsOf(oneId)).toHaveLength(1);
    expect(await rowsOf(twoId)).toHaveLength(1);
  });

  it("lets no API role or the service role run its functions", async () => {
    for (const fn of ["private.sign_up_email_limits()", "private.count_sign_in_email()"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const [row] = await sql`select has_function_privilege(${role}, ${fn}, 'execute') as can`;
        expect(row.can, `${role} ${fn}`).toBe(false);
      }
      const [everyone] = await sql`select exists (select 1 from aclexplode((select coalesce(proacl, acldefault('f', proowner)) from pg_proc where oid = ${fn}::regprocedure)) acl where acl.grantee = 0) as public`;
      expect(everyone.public, fn).toBe(false);
    }
  });
});

// USE-203 replaced both functions that remove old records, to change one
// statement in each. Everything else about them is pinned here as the
// migrations before it made them (20261216170000_capacity.sql and
// 20261216180000_sign_in_emails.sql), so a copy that drifts fails: its
// arguments and answer, whose rights it runs with, its search path, its
// owner, who may run it, and the trigger that fires the count.
describe("the two functions that remove old records, as before USE-203", () => {
  const about = async (fn: string) => {
    const [row] = await sql`
      select pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as result,
             p.prosecdef as definer, p.proconfig as config, pg_get_userbyid(p.proowner) as owner,
             array(select a::text from unnest(p.proacl) a order by 1) as acl, l.lanname as language, p.provolatile as volatility,
             (select count(*)::int from pg_proc o where o.proname = p.proname and o.pronamespace = p.pronamespace) as named
        from pg_proc p join pg_language l on l.oid = p.prolang
       where p.oid = ${fn}::regprocedure`;
    return { ...row };
  };

  it("keeps check_capacity's arguments, answer, owner's rights, empty search path, owner and one grant, to the service role", async () => {
    expect(await about("public.check_capacity(integer, bigint, bigint, bigint, integer)")).toEqual({
      args: "p_share integer, p_db_limit bigint, p_storage_limit bigint, p_egress_limit bigint, p_other_percent integer",
      result: "TABLE(db_percent integer, storage_percent integer, egress_percent integer, closed boolean)",
      definer: true,
      config: ['search_path=""'],
      owner: "postgres",
      acl: ["postgres=X/postgres", "service_role=X/postgres"],
      language: "plpgsql",
      volatility: "v",
      named: 1,
    });
  });

  it("keeps count_sign_in_email's owner's rights, empty search path and owner, with no grant, fired by the same trigger", async () => {
    expect(await about("private.count_sign_in_email()")).toEqual({
      args: "",
      result: "trigger",
      definer: true,
      config: ['search_path=""'],
      owner: "postgres",
      acl: ["postgres=X/postgres"],
      language: "plpgsql",
      volatility: "v",
      named: 1,
    });
    const triggers = await sql`select t.tgenabled as enabled, pg_get_triggerdef(t.oid) as def from pg_trigger t
                                where t.tgfoid = 'private.count_sign_in_email()'::regprocedure`;
    expect(triggers.map((row) => ({ ...row }))).toEqual([
      {
        enabled: "O",
        def:
          "CREATE TRIGGER count_sign_in_email AFTER UPDATE OF recovery_sent_at, email_change_sent_at, reauthentication_sent_at ON auth.users FOR EACH ROW" +
          " WHEN ((((new.recovery_sent_at IS NOT NULL) AND (new.recovery_sent_at IS DISTINCT FROM old.recovery_sent_at))" +
          " OR ((new.email_change_sent_at IS NOT NULL) AND (new.email_change_sent_at IS DISTINCT FROM old.email_change_sent_at))" +
          " OR ((new.reauthentication_sent_at IS NOT NULL) AND (new.reauthentication_sent_at IS DISTINCT FROM old.reauthentication_sent_at))))" +
          " EXECUTE FUNCTION private.count_sign_in_email()",
      },
    ]);
  });
});
