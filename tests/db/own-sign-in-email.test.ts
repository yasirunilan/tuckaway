import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { askOnce, CHECK_ADDRESS, ownSubject, waitForOwnEmail, type CheckAccount, type Seen } from "./own-sign-in-email";

// The check the setup runs before every database, built-app and live run
// (USE-229, tests/db/global-setup.ts), run again here, on a stack that is
// warm by now: the run's setup has waited for it already. The wait's own
// rules, with a made-up service, are in tests/own-sign-in-email.test.ts.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

afterAll(async () => {
  await sql.end();
});

/** Every table of the database and the sign-in service with a user_id column. */
async function userTables(): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    select format('%I.%I', n.nspname, c.relname) as name
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
     where a.attname = 'user_id' and not a.attisdropped and c.relkind in ('r', 'p')
       and n.nspname in ('auth', 'public', 'private', 'storage')
     order by 1`;
  return rows.map((row) => row.name);
}

async function mailTo(email: string): Promise<number> {
  const reply = await fetch(`${local.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  if (!reply.ok) throw new Error(`mail inbox: ${reply.status}`);
  return ((await reply.json()) as { messages: unknown[] }).messages.length;
}

/** What the check's account has on the stack, table by table, only where it has any. */
async function traces({ id, email }: CheckAccount): Promise<Record<string, number>> {
  const left: Record<string, number> = {};
  const [user] = await sql<{ n: number }[]>`select count(*)::int as n from auth.users where id = ${id} or email = ${email}`;
  if (user.n > 0) left["auth.users"] = user.n;
  for (const table of await userTables()) {
    const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} t where t.user_id::text = $1`, [id]);
    if (row.n > 0) left[table] = row.n;
  }
  // The service's log, which names an account by its id or its address (supabase/migrations/20261216160000_delete_account.sql).
  const [audit] = await sql<{ n: number }[]>`
    select count(*)::int as n from auth.audit_log_entries a
     where a.payload ->> 'actor_id' = ${id} or a.payload -> 'traits' ->> 'user_id' = ${id}
        or lower(a.payload ->> 'actor_username') = ${email} or lower(a.payload -> 'traits' ->> 'user_email') = ${email}`;
  if (audit.n > 0) left["auth.audit_log_entries"] = audit.n;
  const mail = await mailTo(email);
  if (mail > 0) left.mail = mail;
  return left;
}

/** Runs one check, recording its accounts and what each had on the stack once its email had arrived. */
function recorded(subject: string) {
  const accounts: CheckAccount[] = [];
  const during: Record<string, number>[] = [];
  const ask = askOnce(local, sql, subject, {
    observe: async (account) => {
      accounts.push(account);
      during.push(await traces(account));
    },
  });
  return { ask, accounts, during };
}

describe("the check that the local stack sends Tuckaway's own sign-in email", () => {
  it("on a warm stack sends one code email, finds it Tuckaway's own in under 5 seconds, and leaves no account, row or email", async () => {
    const subject = ownSubject();
    const check = recorded(subject);
    const started = performance.now();
    const waited = await waitForOwnEmail(check.ask, subject);
    const ms = performance.now() - started;

    expect(waited.seen).toEqual([{ kind: "own" }]);
    expect(waited.asked).toBe(1);
    expect(ms).toBeLessThan(5_000);
    expect(check.accounts).toHaveLength(1);
    const [account] = check.accounts;
    // An address of its own, which no test's search for its own mail can match.
    expect(account.email).toMatch(new RegExp(`^${CHECK_ADDRESS}-[0-9a-f-]{36}@example\\.test$`));

    // Once the email had arrived: the account, its sign-in email record, the
    // service's log entries and the one email. So "nothing left" below is
    // what the check removed, not what was never there.
    const [atEmail] = check.during;
    expect(atEmail).toMatchObject({ "auth.users": 1, "private.sign_in_emails": 1, mail: 1 });
    expect(atEmail["auth.audit_log_entries"]).toBeGreaterThan(0);

    expect(await traces(account)).toEqual({});
  });

  it("removes as much after an email that is not Tuckaway's own, as a stack in its first seconds sends", async () => {
    // Waiting for a subject the stack never sends: every email is "another".
    const check = recorded("A subject the stack does not send");
    const seen: Seen = await check.ask();

    expect(seen).toEqual({ kind: "other", subject: ownSubject(), code: true });
    expect(check.during[0]).toMatchObject({ "auth.users": 1, "private.sign_in_emails": 1, mail: 1 });
    expect(await traces(check.accounts[0])).toEqual({});
  });

  // QA's finding on PR #202: the mail catcher takes a delete with an empty
  // list of ids as "delete every message", so a check that fails before its
  // email must send no delete at all. The email of a check whose own has
  // arrived stands in for every other test's.
  it("leaves every other email in the mail catcher when a check fails before its own email", async () => {
    const subject = ownSubject();
    let account: CheckAccount | undefined;
    let failed: Seen | undefined;
    const counts: number[] = [];
    const seen = await askOnce(local, sql, subject, {
      observe: async (first) => {
        account = first;
        counts.push(await mailTo(first.email));
        // No sign-in service at this address: no account is made and no email
        // comes, so the clean-up finds no email of its own to delete.
        failed = await askOnce({ ...local, url: "http://127.0.0.1:9" }, sql, subject)();
        counts.push(await mailTo(first.email));
      },
    })();

    expect(seen).toEqual({ kind: "own" });
    expect(failed).toEqual({ kind: "failed", reason: expect.stringMatching(/^making its account/) });
    // The first check's email was there before the failed check, and still after it.
    expect(counts).toEqual([1, 1]);
    expect(await traces(account!)).toEqual({});
  });
});
